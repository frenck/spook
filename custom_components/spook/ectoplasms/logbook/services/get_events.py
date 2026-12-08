"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.logbook import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN as SPOOK_DOMAIN
from ....llm_tools.people import person_of_user
from ....runs.timeline import (
    LEFT_OUT_BY_RECORDER,
    LEFT_OUT_MEASURED,
    TimelineError,
    async_read_logbook,
    caused_by,
    logbook_can_answer,
    logbook_leaves_out,
)
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

ATTR_START = "start_date_time"
ATTR_END = "end_date_time"
ATTR_DURATION = "duration"
ATTR_LIMIT = "limit"

# How far back to read when not told: the last day.
DEFAULT_WINDOW: Final = timedelta(days=1)

# How far at most. The logbook reads every row of the entities in the
# window before Spook can cut anything off, in one of the few threads the
# recorder reads with, the same ones the logbook and history pages use.
# A week of a few entities is quick; a month of a busy one is not.
LONGEST_WINDOW: Final = timedelta(days=7)

DEFAULT_LIMIT: Final = 100
MAX_LIMIT: Final = 1000


def _window(data: dict[str, Any]) -> tuple[datetime, datetime]:
    """Return the moments to read between.

    A duration alone is the last stretch of that long, up to now: "the last
    hour". With a start, it is from there on. Without either, the last day,
    or the day before the end.
    """
    start: datetime | None = data.get(ATTR_START)
    if start is not None:
        start = dt_util.as_utc(start)

    if (duration := data.get(ATTR_DURATION)) is not None:
        if start is None:
            end = dt_util.utcnow()
            start = end - duration
        else:
            end = start + duration
    else:
        end = dt_util.as_utc(data[ATTR_END]) if ATTR_END in data else dt_util.utcnow()
        if start is None:
            start = end - DEFAULT_WINDOW

    if end <= start:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="logbook_window_backwards",
        )

    if end - start > LONGEST_WINDOW:
        raise ServiceValidationError(
            translation_domain=SPOOK_DOMAIN,
            translation_key="logbook_window_too_long",
            translation_placeholders={"days": str(LONGEST_WINDOW.days)},
        )

    return start, end


async def _async_name_of(hass: HomeAssistant, user_id: str) -> str | None:
    """Return the person a user is, or their user name. None for one gone."""
    if (person := person_of_user(hass, user_id)) is not None:
        return person.name
    if (user := await hass.auth.async_get_user(user_id)) is not None:
        return user.name
    return None


def _entry(entry: dict[str, Any], names: dict[str, str | None]) -> JsonObjectType:
    """Return one logbook entry, every field there, empty when it does not say.

    The same fields for every entry, so a template can read any of them
    without checking first.
    """
    user_id = entry.get("context_user_id")
    return {
        "when": dt_util.as_local(dt_util.utc_from_timestamp(entry["when"])).isoformat(),
        "entity_id": entry.get(ATTR_ENTITY_ID),
        "name": entry.get("name"),
        "state": entry.get("state"),
        "message": entry.get("message"),
        "domain": entry.get("domain"),
        "context_user_id": user_id,
        "user": names.get(user_id) if user_id else None,
        # Who that is goes in `user` above, so not again in here.
        "by": caused_by(entry, {}),
    }


class SpookService(AbstractSpookService):
    """Logbook service to get its entries for entities, as a response.

    What the logbook panel shows: state changes and events, each with who
    or what caused it where the logbook knows. Read the way the panel reads
    it, through the logbook itself, not straight from the database.

    For any user, like the panel and its websocket command. Newest first,
    like the panel.
    """

    domain = DOMAIN
    service = "get_events"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Optional(ATTR_START): cv.datetime,
        vol.Exclusive(ATTR_END, "end"): cv.datetime,
        vol.Exclusive(ATTR_DURATION, "end"): vol.All(
            cv.time_period, cv.positive_timedelta
        ),
        vol.Optional(ATTR_LIMIT, default=DEFAULT_LIMIT): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=MAX_LIMIT)
        ),
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # An empty list is what a blueprint passes for an input left empty,
        # and the logbook reads that as the whole house.
        if not (entity_ids := call.data[ATTR_ENTITY_ID]):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="logbook_entities_required",
            )

        start, end = _window(call.data)

        if not logbook_can_answer(self.hass):
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="logbook_not_ready",
            )

        # The logbook panel shows nothing for these, and never will. Said,
        # rather than handed back empty, every time the automation runs.
        for entity_id in entity_ids:
            if (left_out := logbook_leaves_out(self.hass, entity_id)) is None:
                continue
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key=(
                    "logbook_left_out_measured"
                    if left_out == LEFT_OUT_MEASURED
                    else "logbook_left_out_by_recorder"
                    if left_out == LEFT_OUT_BY_RECORDER
                    else "logbook_left_out_by_logbook"
                ),
                translation_placeholders={"entity_id": entity_id},
            )

        try:
            entries = await async_read_logbook(self.hass, entity_ids, start, end)
        except TimelineError as err:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="logbook_unreadable",
                translation_placeholders={"error": str(err)},
            ) from err

        shown = entries[::-1][: call.data[ATTR_LIMIT]]
        names = {
            user_id: await _async_name_of(self.hass, user_id)
            for user_id in {entry.get("context_user_id") for entry in shown}
            if user_id
        }

        return {
            "start": dt_util.as_local(start).isoformat(),
            "end": dt_util.as_local(end).isoformat(),
            "total": len(entries),
            "entries": [_entry(entry, names) for entry in shown],
        }

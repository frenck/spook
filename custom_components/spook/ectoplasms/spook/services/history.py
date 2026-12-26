"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....recorder_database.history import async_answers_from_recorder
from ....services import AbstractSpookService
from ..history_forms import (
    CONF_STATE,
    CONF_WINDOW,
    async_readable_history_targets,
    history_response,
    window,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Spook action that answers every history question at once.

    An action can wait, so it asks the recorder directly, without a buffer.
    Each entity of the target gets its own answers, or why they are not
    known. Who may read what goes the way of Home Assistant's own history:
    an entity named outright that the caller may not read refuses the call,
    one that only comes along with an area, a device or a label is left out.
    """

    domain = DOMAIN
    service = "history"
    supports_response = SupportsResponse.ONLY
    # The entities are the target, so the state field can offer their
    # states: the action form only filters states by the target.
    schema = cv.make_entity_service_schema(
        {
            vol.Required(CONF_STATE): cv.string,
            vol.Required(CONF_WINDOW): window,
        }
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Answer the four questions about the window, for each entity."""
        entity_ids = await async_readable_history_targets(self.hass, call)

        answers, start, end = await async_answers_from_recorder(
            self.hass,
            entity_ids,
            call.data[CONF_STATE],
            call.data[CONF_WINDOW],
        )
        return {
            "window_start": start.isoformat(),
            "window_end": end.isoformat(),
            "entities": {
                entity_id: history_response(answers_or_error)
                for entity_id, answers_or_error in sorted(answers.items())
            },
        }

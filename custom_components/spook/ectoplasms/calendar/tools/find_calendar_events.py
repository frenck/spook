"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.calendar import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID, ENTITY_MATCH_ALL
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....runs.arguments import time_argument

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find calendar events, with the uid it takes to change one."""

    domain = DOMAIN
    name = "spook__find_calendar_events"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:calendar-search"
    title = "Find calendar events"
    description = (
        "Find events in the calendars, by text in their title, description "
        "or place, without minding capitals: the same as the "
        "calendar.find_events action. "
        "Use it when someone asks what is on the calendar or agenda, when "
        "an appointment, meeting, birthday or trash pickup is, or what is "
        "planned this week. "
        "Each event comes with its uid, and "
        "its recurrence_id when it is one occurrence of a repeating event. "
        "The calendar.update_event and calendar.delete_event actions take "
        "that uid to change or delete that event, inside a window that holds "
        "it. Every occurrence of a repeating event has the same uid: pass "
        "its recurrence_id too, or every occurrence in the window is changed "
        "or deleted. A calendar that gives its events no uid has null there, "
        "and its events cannot be changed by uid. Looks a week ahead from "
        "now unless told, a year at most. Leave out the search for every "
        "event in the window."
    )
    # Google Calendar and CalDAV are read over the internet.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    # What is in a calendar is about people: where they are, and when.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_id",
                description=(
                    "Only this calendar, like 'calendar.family'. Leave it out "
                    "for every calendar."
                ),
            ): str,
            probatio.Optional(
                "search",
                description="Text in the title, description or place, like 'bins'.",
            ): str,
            probatio.Optional(
                "start_time",
                description=(
                    "Where to start looking, as an ISO 8601 datetime. Local "
                    "time is used when no UTC offset is given (default: now)."
                ),
            ): probatio.All(str, time_argument),
            probatio.Optional(
                "end_time",
                description=(
                    "Where to stop looking, as an ISO 8601 datetime (default: "
                    "a week after the start, a year after it at most)."
                ),
            ): probatio.All(str, time_argument),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the events through `calendar.find_events`."""
        entity_id = ENTITY_MATCH_ALL
        if "entity_id" in args:
            entity_id = args["entity_id"].strip().lower()
            if (
                not valid_entity_id(entity_id)
                or split_entity_id(entity_id)[0] != DOMAIN
            ):
                return error(
                    f"{entity_id!r} is not a calendar. Calendars have entity "
                    "IDs that start with 'calendar.', like 'calendar.family'."
                )
            if hass.states.get(entity_id) is None:
                return error(f"There is no calendar {entity_id}.")
        elif not hass.states.async_entity_ids(DOMAIN):
            return error("There are no calendars in this home.")

        data: dict[str, Any] = {ATTR_ENTITY_ID: entity_id}
        if "search" in args:
            data["search"] = args["search"]
        if "start_time" in args:
            data["start_date_time"] = args["start_time"]
        if "end_time" in args:
            data["end_date_time"] = args["end_time"]

        try:
            response = await hass.services.async_call(
                DOMAIN,
                "find_events",
                data,
                blocking=True,
                context=llm_context.context,
                return_response=True,
            )
        except (HomeAssistantError, vol.Invalid) as err:
            return error(f"calendar.find_events was refused: {err}")

        return ToolResult(data={"calendars": dict(response or {})})

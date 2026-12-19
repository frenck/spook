"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.recorder import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....recorder_database.history import (
    PERIOD_REACH,
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    HistoryNotKnownError,
)
from ....recorder_database.value_history import (
    COMPARED_TO,
    async_values_from_recorder,
    values_response,
)
from ...spook.history_forms import async_history_targets
from ...spook.value_history_forms import only_sensors, refuse_named_not_sensors
from .history import MAX_ENTITY_IDS, tool_target, tool_window

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Answer the numbers of sensors over a window, and compared to before."""

    domain = DOMAIN
    name = "spook__value_history"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:chart-line"
    title = "Value history of a sensor"
    description = (
        "Looks back at the long-term statistics of sensors and answers, for "
        "each of them: the highest, the lowest and the average value in a "
        "window, and the usage (consumption, what a meter counted up, like "
        "energy, water, gas or rain). Optionally compared to an earlier "
        "window: a day earlier (compared to yesterday), a week earlier "
        "(compared to last week), a year earlier, or the window right "
        "before; then it gives the earlier numbers and the difference, now "
        "minus then. Use it when someone asks: how warm did it get today, "
        "what was the lowest temperature last night, what was the average "
        "humidity this week, how much energy did we use yesterday, how much "
        "rain fell this month, is it warmer or colder than yesterday, did we "
        "use more electricity than last week, how much water compared to "
        "last month. Give the sensors, an area, a floor or a label. Give a "
        "window as 'in_the_last' (like '03:00:00', or '72:00:00' for three "
        "days) or as a calendar 'period'. Statistics come in blocks of 5 "
        "minutes: the window ends at the last whole 5 minutes. Numbers are "
        "in the sensor's own unit. Highest, lowest and average are only "
        "there for sensors that measure (state class measurement), usage "
        "only for meters that count up (state class total or "
        "total_increasing); the others are null. When the statistics cannot "
        "tell, because a sensor has none or they do not reach back that "
        "far, it says so for that sensor instead of answering."
    )
    prompt_hint = (
        "Use spook__value_history for the highest, lowest, average or usage "
        "of sensors over a window, or compared to yesterday or last week."
    )
    annotations = READ_ONLY
    # Mostly temperatures and meters, but a sensor can just as well tell
    # where someone is, or how long they slept.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_ids",
                description=(
                    "The sensors, like ['sensor.outdoor_temperature'], at "
                    f"most {MAX_ENTITY_IDS}. Give these, an area, a floor or "
                    "a label."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_ENTITY_IDS)),
            probatio.Optional(
                "area",
                description="The sensors in this area, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "floor",
                description="The sensors on this floor, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "label",
                description="The sensors with this label, by ID or name.",
            ): str,
            probatio.Optional(
                WINDOW_IN_THE_LAST,
                description=(
                    "Look back this far from now, as HH:MM:SS, like "
                    "'01:00:00'. Hours go past 24: '72:00:00' is three days. "
                    "Give this or period."
                ),
            ): str,
            probatio.Optional(
                WINDOW_PERIOD,
                description=(
                    "A period on the calendar, in Home Assistant's time zone. "
                    "Weeks start on Monday. A period still running ends now. "
                    "Give this or in_the_last."
                ),
            ): probatio.In(list(PERIOD_REACH)),
            probatio.Optional(
                "compared_to",
                description=(
                    "Compare with an earlier window: 'day_before' (the same "
                    "window a day earlier, on the clock), 'week_before', "
                    "'year_before', or 'period_before' (the one right before; "
                    "for a period still running, like today, the same part of "
                    "the one before)."
                ),
            ): probatio.In(list(COMPARED_TO)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the statistics."""
        window = tool_window(args)
        if isinstance(window, str):
            return error(window)

        target = tool_target(hass, args)
        if isinstance(target, str):
            return error(target)

        try:
            refuse_named_not_sensors(target)
        except ServiceValidationError as err:
            return error(str(err))

        # Tools are for administrators, who may read every entity.
        named, picked_up = async_history_targets(hass, target)
        entity_ids = only_sensors(named | picked_up)
        if not entity_ids:
            return error(
                "Nothing to look at: no sensor with history in what was given."
            )

        try:
            values = await async_values_from_recorder(
                hass, entity_ids, window, args.get("compared_to")
            )
        except HistoryNotKnownError as err:
            return error(str(err))

        data: dict[str, Any] = {
            "entities": {
                entity_id: values_response(values_or_error)
                for entity_id, values_or_error in sorted(values.items())
            },
        }
        if compared_to := args.get("compared_to"):
            data["compared_to"] = compared_to
        return ToolResult(data=data)

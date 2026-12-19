"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.recorder import DOMAIN
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....recorder_database.history import (
    PERIOD_REACH,
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    HistoryNotKnownError,
    async_answer_from_recorder,
)
from ....runs.why import entity_id_argument

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Answer the four history questions about one entity and one state."""

    domain = DOMAIN
    name = "spook__history"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:history"
    title = "History of a state"
    description = (
        "Looks back at the recorded history of one entity, for one state, "
        "and answers four questions at once: was it in that state, how long "
        "was it in it in total, how often did it go into it, and when was it "
        "last in it. Use it when someone asks: was the back door open "
        "today, how long was the heating on this week, how many times did "
        "the front door open yesterday, when was the dishwasher last "
        "running, has the garage been closed all night. Give a window as "
        "'in_the_last' (like '03:00:00', or '72:00:00' for three days) or as a "
        "calendar 'period'. A state that was already on when the window "
        "started counts for 'was' and the time, not as going into it. "
        "Unavailable and unknown do not interrupt a state unless asked for. "
        "When the recorder cannot know, because it does not record the "
        "entity or the window is older than what it keeps, it says so "
        "instead of answering."
    )
    prompt_hint = (
        "Use spook__history for whether, how long, how often or when an "
        "entity was last in a state."
    )
    annotations = READ_ONLY
    # The history of a door or a person says who is home, and when.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The entity, like 'binary_sensor.front_door'.",
            ): probatio.All(str, entity_id_argument),
            probatio.Required(
                "state",
                description=(
                    "The state as Home Assistant stores it, like 'on', "
                    "'open', 'home' or 'heat', not as the frontend shows it."
                ),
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
                    "Weeks start on Monday. Give this or in_the_last."
                ),
            ): probatio.In(list(PERIOD_REACH)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the history."""
        if (WINDOW_IN_THE_LAST in args) == (WINDOW_PERIOD in args):
            return error("Give a window: either 'in_the_last' or 'period', not both.")

        window: dict[str, Any]
        if WINDOW_PERIOD in args:
            window = {WINDOW_PERIOD: args[WINDOW_PERIOD]}
        else:
            try:
                in_the_last = cv.positive_time_period(args[WINDOW_IN_THE_LAST])
            except vol.Invalid:
                in_the_last = None
            if not in_the_last:
                return error(
                    "'in_the_last' is not a time to look back, like '01:00:00' "
                    "or '72:00:00'."
                )
            window = {WINDOW_IN_THE_LAST: in_the_last}

        try:
            answers, start, end = await async_answer_from_recorder(
                hass, args["entity_id"], args["state"], window
            )
        except HistoryNotKnownError as err:
            return error(str(err))

        return ToolResult(
            data={
                "entity_id": args["entity_id"],
                "state": args["state"],
                "window_start": start.isoformat(),
                "window_end": end.isoformat(),
                "was": answers.was,
                "time_spent_seconds": round(answers.time_spent.total_seconds()),
                "how_often": answers.how_often,
                "last_time": answers.last_time.isoformat()
                if answers.last_time
                else None,
            }
        )

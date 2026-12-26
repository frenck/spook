"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio
import voluptuous as vol

from homeassistant.components.recorder import DOMAIN
from homeassistant.const import (
    ATTR_AREA_ID,
    ATTR_ENTITY_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
)
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....recorder_database.history import (
    PERIOD_REACH,
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    HistoryNotKnownError,
    async_answers_from_recorder,
)
from ....runs.arguments import entity_id_argument
from ....search.place_names import (
    async_find_area_id,
    async_find_floor_id,
    async_find_label,
)
from ...spook.history_forms import async_history_targets, history_response

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for every door of a house; an area or a label brings more along.
MAX_ENTITY_IDS = 25


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Answer the four history questions about entities and one state."""

    domain = DOMAIN
    name = "spook__history"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:history"
    title = "History of a state"
    description = (
        "Looks back at the recorded history of entities, for one state, and "
        "answers four questions at once for each of them: was it in that "
        "state, how long was it in it in total, how often did it go into it, "
        "and when was it last in it. Use it when someone asks: was the back "
        "door open today, how long was the heating on this week, how many "
        "times did the front door open yesterday, when was the dishwasher "
        "last running, has the garage been closed all night, was any window "
        "in the bedroom open, were all doors closed last night. Give the "
        "entities, an area, a floor or a label, or several. Each entity "
        "answers on its own, never added up. Give a window as "
        "'in_the_last' (like '03:00:00', or '72:00:00' for three days) or as a "
        "calendar 'period'. A state that was already on when the window "
        "started counts for 'was' and the time, not as going into it. "
        "Unavailable and unknown do not interrupt a state unless asked for. "
        "When the recorder cannot know, because it does not record an "
        "entity or the window is older than what it keeps, it says so "
        "instead of answering, for that entity or for all of them."
    )
    prompt_hint = (
        "Use spook__history for whether, how long, how often or when "
        "entities, or the ones in an area, were last in a state."
    )
    annotations = READ_ONLY
    # The history of a door or a person says who is home, and when.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_ids",
                description=(
                    "The entities, like ['binary_sensor.front_door'], at "
                    f"most {MAX_ENTITY_IDS}. Give these, an area, a floor or "
                    "a label."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_ENTITY_IDS)),
            probatio.Optional(
                "area",
                description="The entities in this area, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "floor",
                description="The entities on this floor, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "label",
                description="The entities with this label, by ID or name.",
            ): str,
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
        window = tool_window(args)
        if isinstance(window, str):
            return error(window)

        target = tool_target(hass, args)
        if isinstance(target, str):
            return error(target)

        # Tools are for administrators, who may read every entity.
        named, picked_up = async_history_targets(hass, target)
        if not named | picked_up:
            return error(
                "Nothing to look at: no entity with history in what was given."
            )

        try:
            answers, start, end = await async_answers_from_recorder(
                hass, named | picked_up, args["state"], window
            )
        except HistoryNotKnownError as err:
            return error(str(err))

        return ToolResult(
            data={
                "state": args["state"],
                "window_start": start.isoformat(),
                "window_end": end.isoformat(),
                "entities": {
                    entity_id: history_response(answers_or_error)
                    for entity_id, answers_or_error in sorted(answers.items())
                },
            }
        )


def tool_window(args: dict[str, Any]) -> dict[str, Any] | str:
    """Return the window the tool was given, or what is wrong with it."""
    if (WINDOW_IN_THE_LAST in args) == (WINDOW_PERIOD in args):
        return "Give a window: either 'in_the_last' or 'period', not both."

    if WINDOW_PERIOD in args:
        return {WINDOW_PERIOD: args[WINDOW_PERIOD]}

    try:
        in_the_last = cv.positive_time_period(args[WINDOW_IN_THE_LAST])
    except vol.Invalid:
        in_the_last = None
    if not in_the_last:
        return (
            "'in_the_last' is not a time to look back, like '01:00:00' or '72:00:00'."
        )
    return {WINDOW_IN_THE_LAST: in_the_last}


def tool_target(
    hass: HomeAssistant, args: dict[str, Any]
) -> dict[str, list[str]] | str:
    """Return the target the tool was given, or why it names nothing there is."""
    target: dict[str, list[str]] = {}

    if entity_ids := args.get("entity_ids"):
        try:
            target[ATTR_ENTITY_ID] = [entity_id_argument(item) for item in entity_ids]
        except probatio.Invalid as err:
            return str(err)

    if (area := args.get("area")) is not None:
        if (area_id := async_find_area_id(hass, area)) is None:
            return (
                f"There is no area {area!r}. Find it with spook__search and "
                "kind 'area'."
            )
        target[ATTR_AREA_ID] = [area_id]

    if (floor := args.get("floor")) is not None:
        if (floor_id := async_find_floor_id(hass, floor)) is None:
            return (
                f"There is no floor {floor!r}. Find it with spook__search and "
                "kind 'floor'."
            )
        target[ATTR_FLOOR_ID] = [floor_id]

    if (label := args.get("label")) is not None:
        if (found := async_find_label(hass, label)) is None:
            return (
                f"There is no label {label!r}. Find it with spook__search and "
                "kind 'label'."
            )
        target[ATTR_LABEL_ID] = [found.label_id]

    if not target:
        return "Give the entities to look at: entity_ids, an area, a floor or a label."
    return target

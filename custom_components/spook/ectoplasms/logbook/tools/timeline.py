"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.logbook import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....runs.arguments import WINDOW_ARGUMENTS, entity_id_argument
from ....runs.timeline import TimelineError, async_timeline

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what happened in a window of time."""

    domain = DOMAIN
    name = "spook__timeline"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:timeline-clock-outline"
    title = "What happened"
    description = (
        "What happened between two moments, from Home Assistant's logbook: "
        "state changes and events of one entity, of everything in one area, "
        "or of the whole house when neither is given. "
        "Use it when someone asks what happened, what changed while they "
        "were away, when a light went on, who opened the door, or for the "
        "history, activity or logbook of a room or of one entity of a "
        "device. "
        "Each entry says, where "
        "the logbook knows, what caused it under 'by': an automation and its "
        "trigger, a script, an action, another entity, or a person. The most "
        "recent entries are shown, oldest first; 'next' says how to read "
        "further back. An area or the whole house is read a day at a time. "
        "Sensors that measure all the time, like a temperature, "
        "are not in the logbook. Use spook__why for the whole chain behind "
        "one change."
    )
    prompt_hint = "Use spook__timeline for what happened in a house, and when."
    annotations = READ_ONLY
    # People come and go in it, and it names who did what.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_id",
                description="Only this entity, like 'lock.front_door'.",
            ): probatio.All(str, entity_id_argument),
            probatio.Optional(
                "area",
                description="Only this area, by its ID or name.",
            ): str,
            **WINDOW_ARGUMENTS,
            probatio.Optional(
                "limit",
                description=(
                    "How many entries to show "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT}). Entries "
                    "of one and the same moment are never split, so there "
                    "can be more; 'over_limit' then says so."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the logbook."""
        try:
            answer = await async_timeline(
                hass,
                entity_id=args.get("entity_id"),
                area=args.get("area"),
                start=args.get("start_time"),
                end=args.get("end_time"),
                limit=args["limit"],
            )
        except TimelineError as err:
            return error(str(err))
        return ToolResult(data=answer)

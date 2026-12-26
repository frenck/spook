"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.arguments import entity_id_argument, time_argument
from ....runs.investigation import MAX_DEPTH, WhyError
from ....runs.why import async_why

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Explain why an entity changed."""

    domain = DOMAIN
    name = "spook__why"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:head-question-outline"
    title = "Explain why something changed"
    description = (
        "Explain why an entity changed, like 'why did the hallway light turn "
        "on'. Use it when someone asks why something happened, turned on or "
        "off, or changed by itself, or who or what did it. "
        "Follows the change back through the automations and scripts that "
        "made it and what triggered them, up to "
        f"{MAX_DEPTH} steps, to where it started: a person, an automation's "
        "own trigger like a time or the sun, Home Assistant starting, a "
        "reload on record, an integration, the entity being set up again, its "
        "integration not being loaded, or the device itself. Explains the "
        "last change, or the "
        "one at a moment. Each step says what it rests on: the state now, the "
        "recorder, or a trace. Records that are gone are said to be gone, not "
        "guessed. Use spook__why_not for something that did not happen. "
        "trace__get_trace, with the trace_id of a step, and "
        "history__get_history give the raw data, when Home Assistant offers them."
    )
    prompt_hint = "Use spook__why for why something happened."
    annotations = READ_ONLY
    # The chain can end at a person, by name.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The entity that changed, like 'light.hallway'.",
            ): probatio.All(str, entity_id_argument),
            probatio.Optional(
                "when",
                description=(
                    "A moment as an ISO 8601 datetime: the last change at or "
                    "before it is explained. Local time is used when no UTC "
                    "offset is given (default: the last change)."
                ),
            ): probatio.All(str, time_argument),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Follow the change back."""
        try:
            answer = await async_why(hass, args["entity_id"], args.get("when"))
        except WhyError as err:
            return error(str(err))
        return ToolResult(data=answer)

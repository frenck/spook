"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.trace.const import DEFAULT_STORED_TRACES
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.arguments import WINDOW_ARGUMENTS, entity_id_argument
from ....runs.investigation import WhyError
from ....runs.why_not import async_why_not

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Deduce why an entity did not change."""

    domain = DOMAIN
    name = "spook__why_not"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:head-question-outline"
    title = "Explain why something did not happen"
    description = (
        "Deduce why an entity did not change in a time window, like 'why "
        "didn't the porch light turn on last night'. Use it when someone "
        "asks why something did not happen, why a device did not switch, or "
        "why no automation turned it on or off. For one named automation that "
        "did not run, use spook__diagnose_automation. First says whether the "
        "entity changed at all in the window. Then finds the automations "
        "whose actions reach the entity, directly or through its device, area, "
        "floor, label or a script, and says for each what the records show: it "
        "was off, it never triggered and what its trigger watched did, a "
        "condition said no and which one, it was still running, an error, "
        "another branch, or the entity was unavailable. Each automation gets "
        "a verdict, one of: did_not_trigger, condition_failed, "
        "ran_without_acting, acted, acted_while_unavailable, blocked_by_mode, "
        "error, off or cannot_tell. A deduction: each finding says what it "
        "rests on. Traces keep the last "
        f"{DEFAULT_STORED_TRACES} runs by default; the answer says when they "
        "do not reach back. Use spook__why for something that did change. "
        "trace__list_traces and trace__get_trace give the raw runs, when "
        "Home Assistant offers them."
    )
    prompt_hint = "Use spook__why_not for why something did not happen."
    annotations = READ_ONLY
    # A condition or a trigger can be about where people are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description=("The entity that did not change, like 'light.porch'."),
            ): probatio.All(str, entity_id_argument),
            **WINDOW_ARGUMENTS,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Look at what could have acted on the entity."""
        try:
            answer = await async_why_not(
                hass, args["entity_id"], args.get("start_time"), args.get("end_time")
            )
        except WhyError as err:
            return error(str(err))
        return ToolResult(data=answer)

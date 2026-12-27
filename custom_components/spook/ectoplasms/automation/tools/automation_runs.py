"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.automation import DOMAIN
from homeassistant.components.trace.const import DEFAULT_STORED_TRACES
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.arguments import entity_id_argument
from ....runs.automation_run_tools import AutomationRunsError, async_automation_runs

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Twice what Home Assistant keeps by default, so that shows them all.
_DEFAULT_LIMIT: Final = 10


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the recent runs of an automation ended."""

    domain = DOMAIN
    name = "spook__automation_runs"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:timeline-text-outline"
    title = "How an automation's runs ended"
    description = (
        "How the recent runs of one automation ended, newest first, from the "
        "traces Home Assistant keeps (the last "
        f"{DEFAULT_STORED_TRACES} by default): when it started, "
        "its trigger, how long it took, and how it ended. "
        "Use it when someone asks whether an automation ran, when it last "
        "fired, or why it stopped or failed on its last runs. For a verdict "
        "on what is wrong with it, use spook__diagnose_automation instead. "
        "'ended' is one of "
        "finished, stopped (by a stop action, with its reason), error (with "
        "the message and the step), conditions_failed, still_running, "
        "skipped_still_running, skipped_max_runs, skipped_recursion, unknown, "
        "cancelled or aborted. "
        "Also how many runs Spook saw start since it started, to tell whether "
        "the traces cover them all. trace__get_trace takes the trace_id for "
        "every step, when Home Assistant offers it."
    )
    annotations = READ_ONLY
    # A trigger or an error can name where people are.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The automation, like 'automation.porch_light'.",
            ): probatio.All(str, entity_id_argument),
            probatio.Optional(
                "limit",
                description=(
                    f"Maximum number of runs (default: {_DEFAULT_LIMIT}, "
                    f"max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the traces."""
        try:
            answer = await async_automation_runs(hass, args["entity_id"], args["limit"])
        except AutomationRunsError as err:
            return error(str(err))
        return ToolResult(data=answer)

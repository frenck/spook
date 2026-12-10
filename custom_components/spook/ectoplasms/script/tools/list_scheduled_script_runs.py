"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components.script import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....runs.scheduled_runs import async_get_scheduled_runs

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the script runs scheduled for later."""

    domain = DOMAIN
    name = "spook__list_scheduled_script_runs"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:script-text-clock"
    title = "List scheduled script runs"
    description = (
        "List the script runs scheduled for later, first run first: the "
        "script, when it starts (UTC), the variables it gets, the user ID "
        "of who scheduled it (null for an automation), and whether a missed "
        "run is skipped. "
        "Use it when someone asks what is planned or scheduled to run "
        "later, which reminders or delayed scripts are pending, or when a "
        "scheduled script runs next. Only runs scheduled with script.run_in, "
        "script.run_at or spook__schedule_script_run, not an automation that "
        "starts a script. "
        "The same as the script.list_scheduled_runs action. "
        "Use spook__schedule_script_run to add one, "
        "spook__cancel_scheduled_script_run to drop one."
    )
    annotations = READ_ONLY
    # Every run in the house, with who scheduled it: the same as the
    # `script.list_scheduled_runs` action, which is for administrators. The
    # API hands its tools to administrators only, and a tool that reads
    # still answers a request with no user at all, unless it is about
    # people. This one is: it names who asked.
    about_people = True

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the runs, from the register the actions keep."""
        runs = async_get_scheduled_runs(hass).async_runs()

        return ToolResult(
            data={
                "total": len(runs),
                "scheduled_runs": [
                    {
                        "entity_id": entity_id,
                        "name": state.name
                        if (state := hass.states.get(entity_id))
                        else None,
                        "runs_at": run.at.isoformat(),
                        "variables": run.variables,
                        "user_id": run.user_id,
                        "skip_if_missed": run.skip_if_missed,
                    }
                    for entity_id, run in runs.items()
                ],
            }
        )

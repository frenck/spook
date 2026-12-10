"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.script import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Drop the scheduled run of a script."""

    domain = DOMAIN
    name = "spook__cancel_scheduled_script_run"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:script-text-stop"
    title = "Cancel a scheduled script run"
    description = (
        "Drop the run scheduled for one script, with "
        "spook__schedule_script_run or the script.run_in and script.run_at "
        "actions. "
        "Use it when someone wants to cancel, stop or call off a delayed or "
        "planned script run, like a reminder they no longer need. "
        "The same as the script.cancel_scheduled_run action. A "
        "script that has none is left alone, and the result says so. Use "
        "spook__list_scheduled_script_runs to see what is scheduled."
    )
    # A dropped run only comes back by scheduling it again.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The script, by its entity ID, like 'script.wake_up'.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Drop the run through `script.cancel_scheduled_run`."""
        entity_id = args["entity_id"].strip().lower()

        if not valid_entity_id(entity_id) or split_entity_id(entity_id)[0] != DOMAIN:
            return error(
                f"{entity_id!r} is not a script. Scripts have entity IDs that "
                "start with 'script.', like 'script.wake_up'."
            )

        try:
            response = await hass.services.async_call(
                DOMAIN,
                "cancel_scheduled_run",
                {ATTR_ENTITY_ID: entity_id},
                blocking=True,
                context=llm_context.context,
                return_response=True,
            )
        except HomeAssistantError as err:
            return error(f"The run of {entity_id} could not be cancelled: {err}")

        cancelled = bool((response or {}).get(entity_id, {}).get("cancelled"))

        return ToolResult(
            data={
                "entity_id": entity_id,
                "action": "cancelled" if cancelled else "nothing_scheduled",
                "changed": cancelled,
            }
        )

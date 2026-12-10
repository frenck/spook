"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.todo import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup
from .. import STATUSES
from ..tooling import (
    ENTITY_ID_PARAMETER,
    ITEMS_PARAMETER_DESCRIPTION,
    async_run_action,
    todo_list,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tick off many items of a to-do list, or open them up again."""

    domain = DOMAIN
    name = "spook__set_todo_items_status"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:clipboard-check-outline"
    title = "Set the status of to-do items"
    description = (
        "Mark many items of one to-do list as completed, or as needs_action "
        "again, at once: the named ones, or every item. "
        "Use it when someone wants to tick off, check off, complete or "
        "uncheck items on a shopping list or to-do list, or reset a whole "
        "checklist. "
        "The same as the "
        "todo.set_items_status action. An item already at that status is "
        "left alone. An item named that is not on the list refuses the "
        "whole call, and nothing changes. Good for 'tick off the whole shopping list' or 'reset the "
        "packing list'."
    )
    # The status is all that changes, and the same call again changes nothing.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            ENTITY_ID_PARAMETER: str,
            probatio.Required(
                "status",
                description="completed, or needs_action to open them up again.",
            ): probatio.In([str(status) for status in STATUSES]),
            probatio.Optional("items", description=ITEMS_PARAMETER_DESCRIPTION): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Set the status through `todo.set_items_status`."""
        if isinstance(entity_id := todo_list(hass, args["entity_id"]), ToolResult):
            return entity_id

        data: dict[str, Any] = {"status": args["status"]}
        if "items" in args:
            data["items"] = args["items"]

        result = await async_run_action(
            hass, llm_context, "set_items_status", entity_id, data
        )
        if isinstance(result, ToolResult):
            return result

        return ToolResult(
            data={
                "entity_id": entity_id,
                "status": args["status"],
                "changed": result["items"],
            }
        )

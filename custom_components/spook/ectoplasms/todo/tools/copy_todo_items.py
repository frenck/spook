"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.todo import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup
from .. import STATUSES
from ..tooling import (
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
    """Copy items of a to-do list to another list, or move them there."""

    domain = DOMAIN
    name = "spook__copy_todo_items"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:clipboard-multiple-outline"
    title = "Copy or move to-do items to another list"
    description = (
        "Copy items of one to-do list to another, or with move true move "
        "them there: the same as the todo.copy_items and todo.move_items "
        "actions. "
        "Use it when someone wants to copy, move or transfer items between "
        "shopping lists, to-do lists or checklists, like from a template "
        "list. "
        "The items keep their title, description and due, as far "
        "as the other list can keep them, and arrive not completed. A move "
        "removes the items only once every copy is made. Good for 'put the "
        "weekly groceries on the shopping list' or 'move what is left of "
        "today to tomorrow'."
    )
    # A move takes the items off the list they were on.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description=(
                    "The to-do list the items come from, by its entity ID, "
                    "like 'todo.weekly_groceries'."
                ),
            ): str,
            probatio.Required(
                "to",
                description=(
                    "The to-do list the items go to, by its entity ID, like "
                    "'todo.shopping_list'."
                ),
            ): str,
            probatio.Optional("items", description=ITEMS_PARAMETER_DESCRIPTION): [str],
            probatio.Optional(
                "status",
                description=(
                    "Only take the items with this status: needs_action or "
                    "completed. Leave this out for all of them."
                ),
            ): probatio.In([str(status) for status in STATUSES]),
            probatio.Optional(
                "skip_existing",
                description=(
                    "Leave out an item the other list already has, not "
                    "completed, compared without capitals and surrounding "
                    "spaces (default: false). A move still takes it off the list it "
                    "came from: it is on the other list already."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "move",
                description=(
                    "Remove the items from the list they come from, once "
                    "copied (default: false)."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Copy or move through `todo.copy_items` or `todo.move_items`."""
        if isinstance(entity_id := todo_list(hass, args["entity_id"]), ToolResult):
            return entity_id
        if isinstance(to := todo_list(hass, args["to"]), ToolResult):
            return to

        data: dict[str, Any] = {"to": to, "skip_existing": args["skip_existing"]}
        for field in ("items", "status"):
            if field in args:
                data[field] = args[field]

        service = "move_items" if args["move"] else "copy_items"
        result = await async_run_action(hass, llm_context, service, entity_id, data)
        if isinstance(result, ToolResult):
            return result

        return ToolResult(
            data={
                "entity_id": entity_id,
                "to": to,
                "action": "moved" if args["move"] else "copied",
                # The uids are the ones the items have on the other list.
                "items": result["items"],
            }
        )

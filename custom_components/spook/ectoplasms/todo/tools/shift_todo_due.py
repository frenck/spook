"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.todo import DOMAIN, TodoItemStatus
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..tooling import (
    ENTITY_ID_PARAMETER,
    ITEMS_PARAMETER_DESCRIPTION,
    async_run_action,
    todo_list,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_UNITS = ("days", "hours", "minutes")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Move when items of a to-do list are due, later or earlier."""

    domain = DOMAIN
    name = "spook__shift_todo_due"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:clipboard-text-clock-outline"
    title = "Shift when to-do items are due"
    description = (
        "Move when items of one to-do list are due, later or earlier by the "
        "same amount: the named ones, or every item with a due. "
        "Use it when someone wants to postpone, reschedule, delay or bring "
        "forward tasks or chores on a to-do list, or push their due dates "
        "out. "
        "The same as "
        "the todo.shift_due action. Completed items keep their due, unless "
        "include_completed is true. An item due on a date without a time "
        "only moves by whole days, so hours or minutes are refused when one "
        "of those is among them. Good for 'push every chore a week out, I "
        "am away'."
    )
    # Every call moves the due again.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            ENTITY_ID_PARAMETER: str,
            probatio.Optional(
                "days",
                description="Days later, or earlier when negative, like 7.",
            ): int,
            probatio.Optional(
                "hours",
                description="Hours later, or earlier when negative.",
            ): int,
            probatio.Optional(
                "minutes",
                description="Minutes later, or earlier when negative.",
            ): int,
            probatio.Optional("items", description=ITEMS_PARAMETER_DESCRIPTION): [str],
            probatio.Optional(
                "include_completed",
                description="Move the due of completed items too (default: false).",
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Move the dues through `todo.shift_due`."""
        if isinstance(entity_id := todo_list(hass, args["entity_id"]), ToolResult):
            return entity_id

        if not any(args.get(unit) for unit in _UNITS):
            return error("Say how far to move them: days, hours or minutes.")

        statuses = [TodoItemStatus.NEEDS_ACTION]
        if args["include_completed"]:
            statuses.append(TodoItemStatus.COMPLETED)

        data: dict[str, Any] = {
            "duration": {unit: args[unit] for unit in _UNITS if unit in args},
            "status": statuses,
        }
        if "items" in args:
            data["items"] = args["items"]

        result = await async_run_action(hass, llm_context, "shift_due", entity_id, data)
        if isinstance(result, ToolResult):
            return result

        return ToolResult(data={"entity_id": entity_id, "changed": result["items"]})

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.todo import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup
from ..tooling import ENTITY_ID_PARAMETER, async_run_action, todo_list

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Handed on to the action as they are, when given.
_PASSED_ON = ("due_date", "due_datetime", "description")


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Add many items to a to-do list at once."""

    domain = DOMAIN
    name = "spook__add_todo_items"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:clipboard-list-outline"
    title = "Add items to a to-do list"
    description = (
        "Add many items to one to-do list at once, in the order given, the "
        "same as the todo.add_items action. "
        "Use it when someone wants to add things to a shopping list, "
        "grocery list, to-do list or checklist, several at once. "
        "With skip_existing, an item the "
        "list already has and is not completed is left out, compared without "
        "capitals and surrounding spaces. Good for 'put the ingredients of "
        "this recipe on the shopping list'. A due or a description goes "
        "with every item, and only on a list that can keep it."
    )
    # Every call adds, so twice is twice the items, unless skip_existing.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            ENTITY_ID_PARAMETER: str,
            probatio.Required(
                "items",
                description="The titles of the items to add, at least one.",
            ): [str],
            probatio.Optional(
                "due_date",
                description=(
                    "The date every item is due, like '2026-12-24'. Give "
                    "this or due_datetime, not both."
                ),
            ): str,
            probatio.Optional(
                "due_datetime",
                description=(
                    "The date and time every item is due, like '2026-12-24 "
                    "18:00:00', in the time zone of Home Assistant. Give "
                    "this or due_date, not both."
                ),
            ): str,
            probatio.Optional(
                "description",
                description="A description that goes with every item.",
            ): str,
            probatio.Optional(
                "skip_existing",
                description=(
                    "Leave out what the list already has, not completed "
                    "(default: false)."
                ),
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Add the items through `todo.add_items`."""
        if isinstance(entity_id := todo_list(hass, args["entity_id"]), ToolResult):
            return entity_id

        data = {
            "items": args["items"],
            "skip_existing": args["skip_existing"],
            **{field: args[field] for field in _PASSED_ON if field in args},
        }
        result = await async_run_action(hass, llm_context, "add_items", entity_id, data)
        if isinstance(result, ToolResult):
            return result

        return ToolResult(data={"entity_id": entity_id, "added": result["items"]})

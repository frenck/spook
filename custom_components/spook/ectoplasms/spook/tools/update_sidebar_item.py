"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....frontend.sidebar_items import (
    FIELDS,
    SidebarItemError,
    async_update_sidebar_item,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# What to do next, for a change an item cannot take.
_HINTS = {
    "not_found": "spook__list_sidebar lists the items there are.",
    "fixed": "Only the items spook__list_sidebar lists can be changed.",
    "shortcut": "Change it with spook__update_sidebar_shortcut instead.",
    "fixed_name": "Its icon, and the rest, can still change.",
    "invalid_icon": "Leave the icon out to keep the one it has.",
}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Change one of Home Assistant's sidebar items, for everybody."""

    domain = DOMAIN
    name = "spook__update_sidebar_item"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:dock-left"
    title = "Update a sidebar item"
    description = (
        "Change one item of Home Assistant's sidebar, like History, Energy, a "
        "dashboard or the page of an integration: its name, its icon, whether "
        "it shows in the sidebar, and whether it is for administrators only. "
        "Use it when someone wants a sidebar or menu item renamed, given "
        "another icon, hidden, shown again or kept for administrators. For "
        "everybody who uses this Home Assistant, like Sidebar under Settings in "
        "Spook's panel. Only what is given changes. An empty title or "
        "icon, or reset, puts back what the item came with. A name of its own "
        "is the same in every language. A hidden item's page still opens by "
        "its address. Not for Spook's sidebar shortcuts: those change with "
        "spook__update_sidebar_shortcut."
    )
    # Only what is given changes, and the same change twice is the same item.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "url_path",
                description=(
                    "The item, by its url_path from spook__list_sidebar, "
                    "like 'history' or 'dashboard-garden'."
                ),
            ): str,
            probatio.Optional(
                "title",
                description=(
                    "The name it shows. Empty for the one Home Assistant gives it."
                ),
            ): str,
            probatio.Optional(
                "icon",
                description=(
                    "A Material Design icon, like 'mdi:chart-line'. Empty for "
                    "the one Home Assistant gives it."
                ),
            ): str,
            probatio.Optional(
                "show_in_sidebar",
                description=(
                    "False to take it out of everybody's sidebar. Whoever has "
                    "it as their default dashboard keeps it: Home Assistant "
                    "always shows that one."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "require_admin",
                description="True to keep it for administrators only.",
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "reset",
                description=(
                    "True to put all of it back to what the item came with, "
                    "before anything else given is changed."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change the item, and tell what it is now."""
        changes: dict[str, Any] = dict.fromkeys(FIELDS) if args["reset"] else {}
        changes.update({field: args[field] for field in FIELDS if field in args})
        if not changes:
            return error(
                f"Nothing to change: give at least one of {', '.join(FIELDS)}, "
                "or reset."
            )

        try:
            item = async_update_sidebar_item(hass, args["url_path"], changes)
        except SidebarItemError as err:
            return error(f"{err}. Nothing changed. {_HINTS[err.code]}")

        return ToolResult(data={"action": "updated", "item": item})

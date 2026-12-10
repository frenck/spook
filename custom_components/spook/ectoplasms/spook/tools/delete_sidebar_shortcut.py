"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....frontend.sidebar_shortcuts import (
    SidebarShortcutError,
    async_get_sidebar_shortcuts,
)
from ....frontend.sidebar_tools import SHORTCUT_ID_DESCRIPTION, SHORTCUT_PROBLEM_HINTS
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Remove one of Spook's sidebar shortcuts."""

    domain = DOMAIN
    name = "spook__delete_sidebar_shortcut"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:bookmark-outline"
    title = "Delete a sidebar shortcut"
    description = (
        "Remove one of Spook's sidebar shortcuts, from everybody's sidebar. "
        "Use it when someone wants a shortcut or link that was added to the "
        "sidebar gone. The page it opened stays where it is. Only Spook's own "
        "shortcuts: to take another item out of the sidebar, hide it with "
        "spook__update_sidebar_item."
    )
    # The shortcut is gone, and only comes back by adding it again. Asked
    # twice, the second time there is nothing left to remove.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("shortcut_id", description=SHORTCUT_ID_DESCRIPTION): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Remove the shortcut."""
        try:
            async_get_sidebar_shortcuts(hass).async_delete(args["shortcut_id"])
        except SidebarShortcutError as err:
            return error(f"{err}. {SHORTCUT_PROBLEM_HINTS[err.code]}")

        return ToolResult(
            data={"action": "deleted", "shortcut_id": args["shortcut_id"]}
        )

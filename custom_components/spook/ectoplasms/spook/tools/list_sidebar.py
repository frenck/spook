"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.helpers.llm import ToolResult

from ....const import DOMAIN
from ....frontend.sidebar_items import async_describe_sidebar_items
from ....frontend.sidebar_shortcuts import async_describe_sidebar_shortcuts
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List Home Assistant's sidebar items, and Spook's sidebar shortcuts."""

    domain = DOMAIN
    name = "spook__list_sidebar"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:dock-left"
    title = "List the sidebar"
    description = (
        "List what is in Home Assistant's sidebar, for everybody. Use it when "
        "someone asks what is in their sidebar or menu, which items are "
        "hidden, or before renaming, hiding or changing the icon of one. "
        "items: every item that can be changed, by its url_path, with its "
        "title, icon, whether it shows in the sidebar (show_in_sidebar) and is "
        "for administrators only (require_admin), which of those were changed, "
        "and what it came with (own). A title in lowercase like 'history' is a "
        "name Home Assistant translates by itself. An item without a title is "
        "not in the sidebar. shortcuts: Spook's sidebar shortcuts, items that "
        "open a page inside Home Assistant, like 'config/tools'. registered is "
        "false for one that is not in the sidebar, because something else has "
        "a page at its path. Each person can still hide and move items for "
        "themselves; that is theirs, not listed here."
    )
    annotations = READ_ONLY

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the items, and the shortcuts."""
        return ToolResult(
            data={
                "items": async_describe_sidebar_items(hass),
                **async_describe_sidebar_shortcuts(hass),
            }
        )

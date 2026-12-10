"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    BROWSER_TAB_TITLE_LONGEST,
    async_get_settings,
    check_browser_tab_title,
)
from ....const import DOMAIN
from ....frontend.browser_tab import async_describe_browser_tab
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Set the title a browser tab shows, or clear it or the icon."""

    domain = DOMAIN
    name = "spook__set_browser_tab"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:tab"
    title = "Set the browser tab"
    description = (
        "Set the title a browser tab shows for this Home Assistant, in place "
        "of 'Home Assistant', like 'Beach house'. Use it when someone wants "
        "Home Assistant renamed in the browser tab or as an installed app, or "
        "its own favicon or icon removed. Handy with several Home Assistants "
        "in as many tabs, or a tablet on the wall. It is the name of Home "
        "Assistant installed as an app too. An empty title puts Home "
        "Assistant's own back. Can also clear the icon, which deletes the "
        "image that was uploaded for it. A new icon is uploaded by the person, "
        "on the Settings page of Spook's panel: this tool cannot."
    )
    # Clearing the icon deletes the uploaded image. Asked twice, the second
    # time there is nothing left to delete.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "title",
                description=(
                    f"The title, {BROWSER_TAB_TITLE_LONGEST} characters at "
                    "most. Empty for Home Assistant's own."
                ),
            ): str,
            probatio.Optional(
                "clear_icon",
                description=(
                    "True to clear the icon, and delete the image uploaded for it."
                ),
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change the settings, and tell what they are now."""
        changes: dict[str, str | None] = {}
        if "title" in args:
            try:
                changes[BROWSER_TAB_TITLE] = check_browser_tab_title(args["title"])
            except ValueError as err:
                return error(f"{err}. Nothing changed.")

        if args.get("clear_icon"):
            changes[BROWSER_TAB_ICON] = None

        if not changes:
            return error("Nothing to change: give a title, or clear_icon.")

        async_get_settings(hass).async_set_texts(changes)
        return ToolResult(data=async_describe_browser_tab(hass))

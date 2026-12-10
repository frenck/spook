"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.helpers.llm import ToolResult

from ....const import DOMAIN
from ....frontend.browser_tab import async_describe_browser_tab
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell the title and icon a browser tab shows for this Home Assistant."""

    domain = DOMAIN
    name = "spook__get_browser_tab"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:tab"
    title = "Get the browser tab"
    description = (
        "Tell the title and icon set for this Home Assistant in a browser: the "
        "name a tab shows in place of 'Home Assistant', and the name of Home "
        "Assistant installed as an app. Use it when someone asks what the "
        "browser tab title, page title, favicon or app name of their Home "
        "Assistant is set to. Set on the Settings page of Spook's panel. A "
        "title or icon that is null is not set, and Home Assistant's own "
        "shows. The icon comes with the address it is served at."
    )
    annotations = READ_ONLY

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the settings."""
        return ToolResult(data=async_describe_browser_tab(hass))

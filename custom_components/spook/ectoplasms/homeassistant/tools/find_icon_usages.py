"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....icons.usage import async_icons_in_use, drawn_as
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Say where icons are used in the home."""

    domain = DOMAIN
    name = "spook__find_icon_usages"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:image-search-outline"
    title = "Find where icons are used"
    description = (
        "Find where icons are used in the home: dashboard views, entity "
        "settings, helpers, zones, areas, floors, labels, categories, "
        "automations, scripts, customize and the sidebar. Use it when someone "
        "asks where an icon is used, before renaming or deleting one of their "
        "own 'my:' icons, or wants every place that shows a certain icon. An "
        "old name of a 'my:' icon still draws it, so a place using one counts "
        "for the icon, with the old name under `as`. Each place has its kind, "
        "name and a link to edit it. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "icons",
                description=(
                    "One to twenty full icon names, prefix and all, like "
                    "['mdi:lamp', 'my:boat']."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=20)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Look the icons up in where every icon is used."""
        asked = [drawn_as(icon) for icon in args["icons"]]
        if None in asked:
            return error(
                "Give each icon by its full name, prefix and all, like "
                "'mdi:lamp' or 'my:boat'. Find one with spook__search_icons."
            )

        in_use = await async_icons_in_use(hass)
        icons: JsonObjectType = {
            icon: in_use["icons"].get(icon, []) for icon in dict.fromkeys(asked)
        }
        data: JsonObjectType = {"icons": icons}
        if in_use["not_read"]:
            data["dashboards_not_read"] = in_use["not_read"]
            data["hint"] = (
                "These dashboards could not be read, so an icon may be used there too."
            )
        return ToolResult(data=data)

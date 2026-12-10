"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.frontend import DEFAULT_THEME, DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....base.core_compat import async_get_default_themes, async_get_themes
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....themes import DATA_SPOOK_THEMES

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Where a theme keeps its light and dark variables, when it has both.
_MODES: Final = "modes"
_LIGHT: Final = "light"
_DARK: Final = "dark"


def _modes(theme: Any) -> list[str]:
    """Return the modes a theme has, the way the frontend reads them.

    A theme without modes is one set of colours, which the frontend uses
    as a light theme. One with modes has the ones it lists.
    """
    if not isinstance(theme, dict) or not isinstance(modes := theme.get(_MODES), dict):
        return [_LIGHT]
    return [mode for mode in (_LIGHT, _DARK) if mode in modes]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the themes Home Assistant has, and which are the default."""

    domain = DOMAIN
    name = "spook__list_themes"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:palette-swatch-outline"
    title = "List themes"
    description = (
        "List the themes Home Assistant has loaded: the ones in the theme "
        "picker of a profile and a dashboard. Use it when someone asks which "
        "themes they have, which theme is the default, whether there is a "
        "dark theme, or wants a new look, colours or dark mode. Each theme "
        "with its name, whether it has a light mode, a dark mode or both, "
        "and whether it is one of Spook's own themes (their names end in a "
        "ghost) or one of the person's, from their configuration or the "
        "Marketplace. Also the default theme and the default dark theme of "
        "the house: 'default' is Home Assistant's own look, and no dark "
        "default means the default is used in dark mode too. A person can "
        "pick their own theme in their profile, which wins over the default "
        "in their browser. To set the default, call the frontend.set_theme "
        "action with name, and mode light or dark. For more themes, search "
        "the Marketplace with spook__marketplace_search. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the themes, the defaults, and which are Spook's."""
        themes = async_get_themes(hass) or {}
        spook_themes = hass.data.get(DATA_SPOOK_THEMES, {})
        light, dark = async_get_default_themes(hass)

        rows: list[JsonObjectType] = [
            {
                "name": name,
                "modes": _modes(theme),
                # A theme of somebody's own by the same name won over Spook's,
                # and is theirs.
                "spook": spook_themes.get(name) is theme,
            }
            for name, theme in sorted(
                themes.items(), key=lambda item: item[0].casefold()
            )
        ]

        return ToolResult(
            data={
                "default_theme": light,
                "default_theme_is_home_assistants_own": light == DEFAULT_THEME,
                "default_dark_theme": dark,
                "count": len(rows),
                "spook_themes": sum(1 for row in rows if row["spook"]),
                "themes": rows,
            }
        )

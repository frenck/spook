"""Spook - Your homie. Spook's own API for assistants.

Spook registers an API of its own, "Spook", next to Assist and Home
Assistant's administrator API. A conversation agent or the MCP server hands
Spook's tools to a model once somebody selects it there.

Each tool lives in `ectoplasms/*/tools/`, and what they share in
`llm_tools/base.py`. Spook loads on Home Assistant versions older than the parts
the tools are built from: `ToolResult` and `ToolAnnotations` came with
2026.10, and an API only administrators can use with 2026.11. Importing
them anywhere older would fail, and fill the log with it, so they are only
imported where they exist. This is the one place that decides that.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import llm

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

# An API for administrators only came with the administrator API itself.
if hasattr(llm, "ToolResult") and hasattr(llm, "LLM_API_HOME_ASSISTANT"):
    from .base import async_setup_spook_api
else:
    async_setup_spook_api = None  # pylint: disable=invalid-name


# Whether this Home Assistant can hold Spook's tools. For what asks about them
# from outside, like the panel, and is loaded on any Home Assistant.
TOOLS_SUPPORTED = async_setup_spook_api is not None


async def async_setup_llm_api(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Find Spook's tools, and offer them as Spook's own API.

    Only where this Home Assistant can hold them. Both go again when Spook
    unloads.
    """
    if async_setup_spook_api is None:
        return

    entry.async_on_unload(await async_setup_spook_api(hass))

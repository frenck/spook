"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....iconify import IconifyError, async_get_sets, async_search
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Search Iconify for an icon to take into the user's own `my:` icons."""

    domain = DOMAIN
    name = "spook__search_iconify"
    title = "Search Iconify"
    description = (
        "Search Iconify, some 200 open icon sets online, for an icon to add "
        "to the user's own icons with spook__add_icon. Use it when someone "
        "wants an icon that spook__search_icons does not find, or asks for "
        "one from a set like Lucide, Tabler or Phosphor. Colour and emoji "
        "sets are left out: Home Assistant draws an icon in one color. Gives "
        "names like 'lucide:heater', each with its set and licence. What is "
        "searched for goes to Iconify, on the internet. Nothing is saved: "
        "show the user a few, and add the one they pick."
    )
    # Only reads, but from the internet.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "query",
                description="What to search for, in English: 'heater', 'fan'.",
            ): str,
            probatio.Optional(
                "sets",
                description=("Only these sets, by prefix, like ['lucide', 'tabler']."),
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Search, and name each icon with its set and licence."""
        query = args["query"].strip()[:100]
        if not query:
            return error("Say what to search for.")

        try:
            sets = await async_get_sets(hass)
            found = await async_search(hass, query, prefixes=args.get("sets"))
        except IconifyError as err:
            return error(f"{err} Try again later.")

        return ToolResult(
            data={
                "icons": [
                    {
                        "icon": icon,
                        "set": found_set.name,
                        "license": found_set.license,
                    }
                    for icon in found.icons
                    if (found_set := sets.get(icon.partition(":")[0]))
                ],
                "note": (
                    "Not the user's icons yet. Add one with spook__add_icon, "
                    "its name as iconify."
                ),
            }
        )

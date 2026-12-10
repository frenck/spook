"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import DOMAIN
from ....icons.iconify import IconifyError, async_get_sets
from ....icons.iconify_words import async_search_with_words
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Search Iconify for an icon to take into the user's own `my:` icons."""

    domain = DOMAIN
    name = "spook__search_iconify"
    group = ToolGroup.DASHBOARDS
    icon = "mdi:cloud-search-outline"
    title = "Search Iconify"
    description = (
        "Search Iconify, some 200 open icon sets online, for an icon to add "
        "to the user's own icons with spook__add_icon. Use it when someone "
        "wants an icon that spook__search_icons does not find, or asks for "
        "one from a set like Lucide, Tabler or Phosphor. Colour and emoji "
        "sets are left out: Home Assistant draws an icon in one color. Logo "
        "sets of brands, like Simple Icons or Devicon, are left out too, "
        "unless include_brands is set or the set is named in sets: 'fire' "
        "would find Firefox. A query of more words that finds little, like "
        "'pellet stove', is searched word by word too, the last word first, "
        "and each icon says which word found it. Gives "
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
            probatio.Optional(
                "include_brands",
                description=(
                    "Also search the logo sets of brands, apps and "
                    "programming languages. Only when a logo is wanted."
                ),
                default=False,
            ): bool,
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
            found = await async_search_with_words(
                hass,
                query,
                prefixes=args.get("sets"),
                include_brands=args["include_brands"],
            )
        except IconifyError as err:
            return error(f"{err} Try again later.")

        icons: list[dict[str, Any]] = []
        for icon, found_by in found.found_by.items():
            if (found_set := sets.get(icon.partition(":")[0])) is None:
                continue
            row = {"icon": icon, "set": found_set.name, "license": found_set.license}
            if found_by != query:
                row["found_by"] = found_by
            icons.append(row)

        data: dict[str, Any] = {
            "icons": icons,
            "note": (
                "Not the user's icons yet. Add one with spook__add_icon, "
                "its name as iconify."
            ),
        }
        if len(found.matched) > 1:
            data["searched"] = found.matched
            data["searched_note"] = (
                f"{query!r} found little, so each word was searched too. "
                "searched says how many icons each found; an icon with "
                "found_by was found by that word alone."
            )
        return ToolResult(data=data)

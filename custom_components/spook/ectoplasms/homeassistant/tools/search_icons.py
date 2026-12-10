"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult
from homeassistant.util.hass_dict import HassKey

from ....frontend.dashboard_bundle import async_has_dashboard_bundle
from ....icons.local_icons import async_get_local_icons
from ....icons.search import IconSets, read_icon_sets, search, with_local_icons
from ....llm_tools.base import (
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
    error,
)
from ....search.word_matching import has_words

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....icons.search import Icon

# A model reads a handful, and picks one.
_DEFAULT_LIMIT = 10
_MAX_LIMIT = 50

# Read once per language, and whether Spook's own are drawn. Neither the
# frontend nor the bundle changes without a restart, and a release brings
# new keywords with a restart too.
DATA_ICON_SETS: HassKey[dict[tuple[str, bool], asyncio.Future[IconSets]]] = HassKey(
    "spook_icon_sets"
)

_USE = (
    "Set an icon with its full name, prefix and all, like 'mdi:lightbulb' or "
    "'spook:pendant-lights': the icon field of an entity, area, floor, label, "
    "category, script, helper or dashboard card takes either. "
    "Use a name exactly as found: any other name is drawn as nothing at all."
)

_PARTIAL = (
    "Nothing matched every word. These match all but a word or so: the "
    "closest there is, not the icon asked for. Try that word another way, "
    "or leave it out."
)

# Where an icon comes from when no set here has it. Both end up as one of
# the user's 'my:' icons, which only Spook's dashboard bundle draws.
_NOT_FOUND_NEXT = (
    "No icon here fits? spook__search_iconify searches some 200 more sets "
    "online, to add one with spook__add_icon, and spook__compose_icon makes "
    "one from an icon that is almost there."
)

_NO_SPOOK = (
    "Spook's own icons and the user's 'my:' icons are left out: Spook's "
    "dashboard bundle is not built in this Home Assistant, so nothing draws "
    "them."
)

_NO_MDI = (
    "The Material Design Icons are left out: the frontend of this Home "
    "Assistant has no list of them, like a frontend built for development."
)


async def _async_icon_sets(
    hass: HomeAssistant, language: str, *, with_spook: bool
) -> IconSets:
    """Return the icons to search, read once in the executor."""
    loaded = hass.data.setdefault(DATA_ICON_SETS, {})
    key = (language, with_spook)
    if (loading := loaded.get(key)) is None:
        loading = loaded[key] = hass.async_add_executor_job(
            partial(read_icon_sets, language, with_spook=with_spook)
        )

    # Shared by every search that asks while it reads: one search being
    # cancelled must not cancel the read under the others, or the next.
    try:
        return await asyncio.shield(loading)
    except Exception:
        # A read that failed is tried again next time, not remembered.
        if loaded.get(key) is loading:
            del loaded[key]
        raise


def _row(icon: Icon) -> JsonObjectType:
    """Return what a model gets to see of an icon."""
    row: JsonObjectType = {"icon": icon.icon}
    if icon.group is not None:
        row["group"] = icon.group
    row["keywords"] = list(icon.keywords)
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find the name of an icon, by what it shows."""

    domain = DOMAIN
    name = "spook__search_icons"
    group = ToolGroup.DASHBOARDS
    icon = "spook:icons"
    title = "Search icons"
    description = (
        "Find the name of an icon by what it shows, before setting one: a "
        "guessed name is drawn as nothing at all. Use it when someone wants "
        "an icon for an entity, area, button or dashboard card, or asks which "
        "icons there are (mdi, Material Design Icons). Searches the user's own "
        "'my:' icons by name, the SVG files in spook/icons/ of the "
        "configuration, Spook's own "
        "'spook:' icons, thousands that Material Design Icons misses, like "
        "positions of covers, off states and appliances of the modern home, "
        "and the 'mdi:' icons this Home Assistant draws. By name and "
        "keywords, in the user's language where Spook's icons have them, and "
        "in English. Send the same wish in a few phrasings at once, like "
        "['heat pump', 'warmtepomp']. When nothing matches every word, what "
        "matches all but a word or so comes back with `partial`. Each result "
        "has the full icon name to set, its keywords, and for Spook's icons "
        "its group."
    )
    prompt_hint = "Use spook__search_icons to find an icon name before setting an icon."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "queries",
                description=(
                    "One to five phrasings of what the icon shows, like "
                    "['ceiling fan', 'plafondventilator'] or ['shutter half "
                    "open']. An icon matches when every word of one phrasing "
                    "matches its name or keywords, or partly when nothing "
                    "matches every word."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=5)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of results to return "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Search the icons, off the event loop."""
        queries: list[str] = args["queries"]
        if not has_words(queries):
            return error(
                "The queries hold no words to search for. Send a word or two, "
                "like 'lamp' or 'garage door'."
            )

        with_spook = await async_has_dashboard_bundle(hass)
        icon_sets = await _async_icon_sets(
            hass, conversation_language(hass, llm_context), with_spook=with_spook
        )
        # The bundle draws the `my:` icons too. A folder that cannot be read
        # leaves them out, and the repair about the folder says why.
        if with_spook:
            with suppress(OSError):
                local = await async_get_local_icons(hass)
                icon_sets = with_local_icons(icon_sets, local.icons)
        if not icon_sets.icons:
            return error(
                "There are no icons to search in this Home Assistant: "
                f"{_NO_SPOOK} {_NO_MDI}"
            )

        hits, partly = await hass.async_add_executor_job(search, icon_sets, queries)

        notes = [
            note
            for note, missing in (
                (_NO_SPOOK, not icon_sets.has_spook),
                (_NO_MDI, not icon_sets.has_mdi),
            )
            if missing
        ]
        if not hits:
            nothing: JsonObjectType = {
                "total": 0,
                "results": [],
                "hint": " ".join(
                    (
                        (
                            "Nothing matched. Try other words, the English "
                            "term, or fewer words."
                        ),
                        *notes,
                    )
                ),
            }
            if with_spook:
                nothing["next"] = _NOT_FOUND_NEXT
            return ToolResult(data=nothing)

        data: JsonObjectType = {
            "total": len(hits),
            "results": [_row(icon) for icon in hits[: args["limit"]]],
            "hint": " ".join((_PARTIAL, _USE, *notes) if partly else (_USE, *notes)),
        }
        if partly:
            data["partial"] = True
        return ToolResult(data=data)

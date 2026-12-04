"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import callback
from homeassistant.helpers.llm import ToolResult

from ....catalog_search import (
    DATA_CATALOG_SEARCH,
    KINDS,
    CatalogSearch,
    short,
    target_summary,
)
from ....const import LOGGER
from ....llm_tools import READ_ONLY, AbstractSpookTool, async_on_put_away, error
from ....word_matching import has_words

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....catalog_search import CatalogItem
    from ....word_search import Hit

# A model reads a handful, and each row carries its fields.
_DEFAULT_LIMIT = 10
_MAX_LIMIT = 50

# The tool that tells all of one item, named on each row.
_DETAIL = "spook__catalog_detail"

_NEXT = (
    "Before writing one, get its fields, their choices and ranges, and an "
    "example from spook__catalog_detail. Call an action with homeassistant__call_action. A trigger or condition "
    "goes in an automation by its ID, its options next to it. A building "
    "block is a step of a script, written as its ID: 'delay: 5'. A helper "
    "is made under Settings > Devices & services > Helpers."
)

_PARTIAL = (
    "Nothing matched every word. These match all but a word or so, the why "
    "says which. Try that word another way, or leave it out."
)


@callback
def async_catalog_search(hass: HomeAssistant) -> CatalogSearch:
    """Return the search of the catalog, started at the first search.

    Not when Spook sets up: a house whose catalog is never searched gets no
    index, and nothing that keeps it up to date.
    """
    if (catalog_search := hass.data.get(DATA_CATALOG_SEARCH)) is None:
        catalog_search = hass.data[DATA_CATALOG_SEARCH] = CatalogSearch(hass)
        catalog_search.async_start()
        async_on_put_away(hass, catalog_search.async_stop)
    return catalog_search


def _row(hit: Hit[CatalogItem]) -> JsonObjectType:
    """Return what a model gets to see of a hit, short.

    An action has fields, a trigger or a condition options. Each split by
    whether it has to be given.
    """
    item = hit.thing
    row: JsonObjectType = {"kind": item.kind, "id": item.id, "name": item.name}
    if item.description:
        row["description"] = short(item.description)
    row["integration"] = item.integration
    if item.building_block:
        row["building_block"] = True

    if item.target is not None:
        # An empty target takes any entity, device, area, floor or label.
        row["target"] = target_summary(item.target)

    fields: dict[str, list[str]] = {}
    for field in item.fields:
        fields.setdefault("required" if field.required else "optional", []).append(
            field.key
        )
    if fields:
        row["fields" if item.kind == "action" else "options"] = fields

    if item.response is not None:
        row["response"] = item.response
    if hit.partial:
        row["partial"] = True

    row["why"] = ", ".join(hit.why)
    # The kind too: an ID like `state` is a trigger and a condition.
    row["next"] = {"tool": _DETAIL, "arguments": {"id": item.id, "kind": item.kind}}
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find what Home Assistant can do in this house, by what people call it."""

    domain = DOMAIN
    name = "spook__search_catalog"
    title = "Search what Home Assistant can do"
    description = (
        "Find the actions, triggers and conditions Home Assistant has in this "
        "house by what people call them, best match first. It reads their "
        "names and descriptions in the house's language and in English, the "
        "integration and the fields. It also has the classic triggers and "
        "conditions, like state, time or sun, and the building blocks of a "
        "script, like delay or repeat, and the helpers of Home Assistant and "
        "Spook, by the needs they answer. Use it over "
        "homeassistant__search_actions for triggers and conditions, and for "
        "everyday words: the words do not have to be in a name as typed. It "
        "knows plurals, small typos, words typed together or apart, and "
        "common words in English, Dutch and German, like 'dim', 'aanzetten' "
        "or 'Benachrichtigung'. Send the same wish in a few phrasings at "
        "once. Name what to do, not the thing it is done to: for things in "
        "the home, like the kitchen light, use spook__search. When nothing "
        "matches every word, what matches all but one is returned, marked "
        "partial. Each result has its ID, its target, its fields or "
        "options, why it matched, and the call to spook__catalog_detail "
        "that tells what each field takes."
    )
    prompt_hint = (
        "Use spook__search_catalog to find the action, trigger or condition for a task."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "queries",
                description=(
                    "One to five phrasings of the same wish, like "
                    "['dim the lights', 'lampen dimmen'] or "
                    "['when the sun sets', 'sunset']. Something matches when "
                    "every word of one phrasing matches it somewhere."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=5)),
            probatio.Optional(
                "kind", description="Only actions, triggers, conditions or helpers."
            ): probatio.In(KINDS),
            probatio.Optional(
                "integration",
                description=(
                    "Only what this integration has, by its domain or name, "
                    "like 'light' or 'Spook'."
                ),
            ): str,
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
        """Search the catalog.

        The index is built at the first search, and kept up to date from
        there. The search itself runs off the event loop.
        """
        queries: list[str] = args["queries"]
        if not has_words(queries):
            return error(
                "The queries hold no words to search for. Send a word or two, "
                "like 'turn on' or 'sunset'."
            )

        try:
            index = await async_catalog_search(hass).async_index()
        # Reading every description can fail in an integration's files, and
        # the model is better off told than left waiting.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            LOGGER.warning("Spook could not read what Home Assistant can do: %s", err)
            return error(
                "Home Assistant could not describe what it can do right now. "
                "Try homeassistant__search_actions instead."
            )

        integration: str | None = args.get("integration")
        if integration is not None and not index.has_integration(integration):
            return error(
                f"There is no integration {integration!r} with actions, "
                "triggers, conditions or helpers. Leave the integration out, "
                "or use "
                "its domain, like 'light'."
            )

        hits = await hass.async_add_executor_job(
            partial(
                index.search, queries, kind=args.get("kind"), integration=integration
            )
        )
        if not hits:
            return ToolResult(
                data={
                    "total": 0,
                    "results": [],
                    "hint": (
                        "Nothing matched. Try other words, the English term, "
                        "fewer words, or fewer filters."
                    ),
                }
            )

        return ToolResult(
            data={
                "total": len(hits),
                "results": [_row(hit) for hit in hits[: args["limit"]]],
                "hint": _PARTIAL if hits[0].partial else _NEXT,
            }
        )

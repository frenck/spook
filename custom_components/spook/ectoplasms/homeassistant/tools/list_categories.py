"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import category_registry as cr, entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import MAX_LIMIT, READ_ONLY, AbstractSpookTool, ToolGroup
from ..categories import SCOPES, async_on_helpers_page

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Per category, and of what has none. A model sorting a house wants the
# shape of it, not every last helper.
_DEFAULT_LIMIT: Final = 20


def _name(hass: HomeAssistant, entry: er.RegistryEntry) -> str:
    """Return the name an entity shows, or its ID when it has none."""
    if (state := hass.states.get(entry.entity_id)) is not None:
        return state.name
    return entry.name or entry.original_name or entry.entity_id


def _rows(
    hass: HomeAssistant, entries: list[er.RegistryEntry], limit: int
) -> JsonObjectType:
    """Return the entities, by name, capped, with how many more there are."""
    named = sorted(
        ((_name(hass, entry), entry) for entry in entries),
        key=lambda pair: (pair[0].casefold(), pair[1].entity_id),
    )
    rows: list[JsonObjectType] = []
    for name, entry in named[:limit]:
        row: JsonObjectType = {ATTR_ENTITY_ID: entry.entity_id, "name": name}
        if entry.disabled_by is not None:
            row["disabled"] = True
        rows.append(row)

    listed: JsonObjectType = {"total": len(entries), "entities": rows}
    if len(entries) > limit:
        listed["more"] = len(entries) - limit
    return listed


async def _async_page(
    hass: HomeAssistant, scope: str, entries: list[er.RegistryEntry]
) -> list[er.RegistryEntry]:
    """Return the entities the page of this scope lists.

    Automations, scripts and scenes without an ID are not in the registry,
    so they cannot have a category, and are not counted.
    """
    if scope == "helpers":
        on_page = await async_on_helpers_page(hass, entries)
        return [entry for entry in entries if entry.entity_id in on_page]
    return [entry for entry in entries if entry.domain == scope]


def _uncategorized(
    hass: HomeAssistant, entries: list[er.RegistryEntry], limit: int
) -> JsonObjectType:
    """Return the entities in no category, the disabled ones only counted.

    A disabled one does nothing, so it is no work to sort: like the 20
    scenes of a hub nobody uses.
    """
    enabled = [entry for entry in entries if entry.disabled_by is None]
    listed: JsonObjectType = {"uncategorized": _rows(hass, enabled, limit)}
    if disabled := len(entries) - len(enabled):
        listed["uncategorized_disabled"] = disabled
    return listed


async def _async_scope(hass: HomeAssistant, scope: str, limit: int) -> JsonObjectType:
    """Return the categories of one scope, and what sits in none of them."""
    entries = list(er.async_get(hass).entities.values())
    page = await _async_page(hass, scope, entries)

    # Every entity with a category of this scope counts for it, also one the
    # page does not list: an action can put any entity in one.
    by_category: dict[str, list[er.RegistryEntry]] = {}
    for entry in entries:
        if (category_id := entry.categories.get(scope)) is not None:
            by_category.setdefault(category_id, []).append(entry)

    categories: list[JsonObjectType] = []
    empty: list[str] = []
    for category in sorted(
        cr.async_get(hass).async_list_categories(scope=scope),
        key=lambda category: category.name.casefold(),
    ):
        members = by_category.get(category.category_id, [])
        if not members:
            empty.append(category.name)
        categories.append(
            {
                "category_id": category.category_id,
                "name": category.name,
                "icon": category.icon,
                **_rows(hass, members, limit),
            }
        )

    # A category ID the registry does not know is no category at all: the
    # page shows such an entity as having none.
    known = {category["category_id"] for category in categories}
    return {
        "scope": scope,
        "categories": categories,
        "empty_categories": empty,
        **_uncategorized(
            hass,
            [entry for entry in page if entry.categories.get(scope) not in known],
            limit,
        ),
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the categories of each table, and what sits in them."""

    domain = DOMAIN
    name = "spook__list_categories"
    group = ToolGroup.ORGANIZING
    icon = "mdi:shape-outline"
    title = "List categories"
    description = (
        "List the categories of the automations, scripts, scenes and helpers "
        "pages. Use it when someone wants to sort, organize or tidy up their "
        "automations, scripts, scenes or helpers, and to find a category's "
        "ID. To put things in one, use spook__set_category. "
        "Each page has categories of its own, so per scope: each "
        "category with its ID, name, icon and the entities in it, the "
        "categories nobody uses, and the entities of that page in no "
        "category. Disabled entities in no category are only counted, in "
        "`uncategorized_disabled`. A category only sorts its own table; it "
        "is no target for an "
        "action."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "scope",
                description="Only this page's categories.",
            ): probatio.In(SCOPES),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of entities listed per category, and of "
                    "those in none "
                    f"(default: {_DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List each scope asked for."""
        scopes = [args["scope"]] if "scope" in args else list(SCOPES)
        return ToolResult(
            data={
                "scopes": [
                    await _async_scope(hass, scope, args["limit"]) for scope in scopes
                ]
            }
        )

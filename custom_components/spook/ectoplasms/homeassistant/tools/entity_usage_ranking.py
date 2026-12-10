"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ....xray.tools import not_read_says
from ....xray.usage import KINDS, async_get_xray_usage, async_not_read

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.usage import Usages

MOST_USED: Final = "most_used"
LEAST_USED: Final = "least_used"
ENTITY_ID: Final = "entity_id"
SORTS: Final = (MOST_USED, LEAST_USED, ENTITY_ID)

_ONLY_BY_ID: Final = (
    "Counted are the places that name an entity by its entity ID, blueprint "
    "inputs included. A place that reaches it only through its device, an "
    "area, a floor or a label is not counted: spook__xray_impact shows those "
    "for one entity or device."
)
_UNUSED_IS_NOT_PROOF: Final = (
    "Used nowhere here is not unused: voice assistants, the energy "
    "dashboard, other integrations and what lives outside Home Assistant, "
    "like Node-RED or AppDaemon, can use it too, and so can the places in "
    "not_read. Never advise deleting something on this list alone: check it "
    "with spook__xray_impact first."
)


@callback
def _known_entities(hass: HomeAssistant) -> dict[str, er.RegistryEntry | None]:
    """Return every entity there is: in the registry, or only a state."""
    known: dict[str, er.RegistryEntry | None] = dict(
        er.async_get(hass).entities.items()
    )
    for state in hass.states.async_all():
        known.setdefault(state.entity_id, None)
    return known


def _counts(usages: Usages, kinds: tuple[str, ...]) -> dict[str, Counter[str]]:
    """Return, per entity ID as written, how many places of each kind name it."""
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    for entity_id, keys in usages.by_value.get("entity", {}).items():
        for key in keys:
            if (kind := usages.places[key].kind) in kinds:
                counts[entity_id][kind] += 1
    return counts


@callback
def _name(hass: HomeAssistant, entity_id: str, entry: er.RegistryEntry | None) -> str:
    """Return the name an entity shows, the way the person sees it."""
    if (state := hass.states.get(entity_id)) is not None:
        return state.name
    if entry is not None:
        return er.async_get_full_entity_name(hass, entry) or entity_id
    return entity_id


@callback
def _rows(
    hass: HomeAssistant,
    counts: dict[str, Counter[str]],
    kinds: tuple[str, ...],
    *,
    domain: str | None,
    include_unused: bool,
) -> tuple[list[JsonObjectType], int]:
    """Return a row per entity, and how many are used nowhere."""
    rows: list[JsonObjectType] = []
    unused = 0
    for entity_id, entry in _known_entities(hass).items():
        if domain is not None and split_entity_id(entity_id)[0] != domain:
            continue

        counted = counts.get(entity_id, Counter())
        if not counted:
            unused += 1
            if not include_unused:
                continue

        row: JsonObjectType = {
            "entity_id": entity_id,
            "name": _name(hass, entity_id, entry),
            "total": sum(counted.values()),
            "by_kind": {kind: counted[kind] for kind in kinds if counted[kind]},
        }
        if entry is not None and entry.disabled_by is not None:
            row["disabled"] = True
        rows.append(row)
    return rows, unused


def _sort_key(sort: str) -> Any:
    """Return how to sort the rows, ties always by entity ID."""
    if sort == MOST_USED:
        return lambda row: (-row["total"], row["entity_id"])
    if sort == LEAST_USED:
        return lambda row: (row["total"], row["entity_id"])
    return lambda row: row["entity_id"]


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Rank the entities by how many places use them."""

    domain = DOMAIN
    name = "spook__entity_usage_ranking"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:podium"
    title = "Most used entities"
    description = (
        "Count usages of every entity in one call: in how many automations, "
        "scripts, scenes, groups, helpers, template helpers and dashboards "
        "each one is used, ranked. Use it when someone asks which entities "
        "are used most, the most used or least used entities, how often "
        "something is used across the house, or which entities are unused, "
        "used nowhere or never referenced, to clean up, or wants to count "
        "usages per entity. For where one "
        "entity, action, area, floor or label is used, use "
        "spook__find_usages. "
        f"{_ONLY_BY_ID} Each row has the total, how many places of each kind, "
        "and whether the entity is disabled. With include_unused, entities "
        f"used nowhere are listed too. {_UNUSED_IS_NOT_PROOF} Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "domain",
                description="Only entities of this domain, like light or sensor.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "count_in",
                description=(
                    "The kinds of places to count, all of them when left out: "
                    f"{', '.join(KINDS)}."
                ),
            ): probatio.All([probatio.In(KINDS)], probatio.Length(min=1)),
            probatio.Optional(
                "include_unused",
                description=(
                    "Also list the entities used nowhere, for a clean-up. "
                    "Their number is always given."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "sort",
                description=(
                    f"{MOST_USED} (default) puts the most used first, "
                    f"{LEAST_USED} the least used, and {ENTITY_ID} sorts by "
                    "entity ID."
                ),
                default=MOST_USED,
            ): probatio.In(SORTS),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of entities to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Count, per entity, the places that name it, and rank them."""
        usages = await async_get_xray_usage(hass).async_usages()

        kinds = tuple(kind for kind in KINDS if kind in args.get("count_in", KINDS))
        rows, unused = _rows(
            hass,
            _counts(usages, kinds),
            kinds,
            domain=args.get("domain"),
            include_unused=args["include_unused"],
        )

        rows.sort(key=_sort_key(args["sort"]))
        limit: int = args["limit"]

        data: JsonObjectType = {
            "counted_in": list(kinds),
            "used": len(rows) - (unused if args["include_unused"] else 0),
            "unused": unused,
            "total": len(rows),
            "ranking": rows[:limit],
            "counted": _ONLY_BY_ID,
            "not_read": not_read_says(async_not_read(hass, usages).as_dict()),
        }
        if unused:
            data["unused_note"] = _UNUSED_IS_NOT_PROOF
        if (left := len(rows) - limit) > 0:
            data["next"] = (
                f"{left} more. Narrow it down with a domain, or raise the limit."
            )
        return ToolResult(data=data)

"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT
from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.llm import ToolResult

from ....home_search import DATA_HOME_SEARCH, KINDS, HomeSearch
from ....llm_tools import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    async_on_put_away,
    error,
)
from ....word_matching import has_words

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....home_search import Hit, Thing

# A state can be a whole text. A glance is enough here.
_STATE_LIMIT = 50

_NEXT = (
    "Use spook__find_usages with an ID from here to see where it is used, "
    "in automations, scripts, scenes and dashboards."
)
# Who someone is, and where: only for a signed-in user, the way
# spook__list_people has it. A satellite has no user, and keeps searching
# the rest of the home.
_PEOPLE = frozenset({"person", "device_tracker"})
_PEOPLE_LEFT_OUT = (
    "People, and the trackers that say where they are, are left out: this "
    "request has no signed-in user."
)

_PARTIAL = (
    "Nothing matched every word. These match all but a word or so, the why "
    "says which. Try that word another way, or leave it out."
)


@callback
def _async_home_search(hass: HomeAssistant) -> HomeSearch:
    """Return the search of the home, started at the first search.

    Not when Spook sets up: a home that is never searched gets no index,
    and nothing that keeps it up to date.
    """
    if (home_search := hass.data.get(DATA_HOME_SEARCH)) is None:
        home_search = hass.data[DATA_HOME_SEARCH] = HomeSearch(hass)
        home_search.async_start()
        async_on_put_away(hass, home_search.async_stop)
    return home_search


def _about_people(thing: Thing) -> bool:
    """Return whether a thing tells who someone is, or where.

    A person or a tracker, and a device with nothing else, like a phone
    that only tracks where it is.
    """
    if thing.domain is not None:
        return thing.domain in _PEOPLE
    return (
        thing.kind == "device"
        and bool(thing.device_kinds)
        and _PEOPLE.issuperset(thing.device_kinds)
    )


def _matches(value: str, *names: str) -> bool:
    """Return whether a filter value is one of the names, case aside."""
    folded = value.strip().casefold()
    return any(folded == name.casefold() for name in names)


@callback
def _async_area_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the area a filter names: by ID, name or alias."""
    for area in ar.async_get(hass).async_list_areas():
        if _matches(value, area.id, area.name, *area.aliases):
            return area.id
    return None


@callback
def _async_floor_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the floor a filter names: by ID, name or alias."""
    for floor in fr.async_get(hass).async_list_floors():
        if _matches(value, floor.floor_id, floor.name, *floor.aliases):
            return floor.floor_id
    return None


@callback
def _async_row(hass: HomeAssistant, hit: Hit) -> JsonObjectType:
    """Return what a model gets to see of a hit.

    The state of an entity as it is now: it changes all day long, the index
    does not follow it.
    """
    thing = hit.thing
    row: JsonObjectType = {"kind": thing.kind, "id": thing.id, "name": thing.name}

    if thing.domain is not None:
        row["domain"] = thing.domain
        if thing.device_class:
            row["device_class"] = thing.device_class
        if (state := hass.states.get(thing.id)) is not None:
            value = state.state
            if unit := state.attributes.get(ATTR_UNIT_OF_MEASUREMENT):
                value = f"{value} {unit}"
            row["state"] = value[:_STATE_LIMIT]

    if thing.area and thing.kind != "area":
        row["area"] = thing.area
    if thing.floor and thing.kind != "floor":
        row["floor"] = thing.floor
    if thing.hidden:
        row["hidden"] = True
    if thing.disabled:
        row["disabled"] = True
    if hit.partial:
        row["partial"] = True

    row["why"] = ", ".join(hit.why)
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find things in the home by what people call them."""

    domain = DOMAIN
    name = "spook__search"
    title = "Search the home"
    description = (
        "Find entities, devices, areas, floors, labels, automations, scripts "
        "and scenes by what people call them, best match first. Unlike "
        "search__search, the words do not have to be part of a name: it "
        "also matches through the area, the floor, labels, the device, the "
        "integration, and the kind of thing it is. So 'kitchen light' finds "
        "the lights in the kitchen, and 'upstairs temperature' the "
        "temperature sensors on the upper floor. It knows aliases, plurals, "
        "words typed together or apart, small typos, and common words for "
        "kinds of things in English, Dutch and German, like 'socket', "
        "'thermostat' or 'rolluik'. Send the same wish in a few phrasings "
        "at once: the user's own words next to the English term, or a "
        "shorter one. When nothing matches every word, what matches all but one "
        "is returned, marked partial. Each result says why it matched. Use "
        "spook__find_usages next to see where one is used."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "queries",
                description=(
                    "One to five phrasings of the same wish, like "
                    "['kitchen light', 'keuken lamp'] or ['socket', 'plug']. "
                    "A thing matches when every word of one phrasing "
                    "matches it somewhere. Name things and places, not "
                    "actions: 'bedroom temperature', not 'how warm is it'."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=5)),
            probatio.Optional(
                "kind", description="Only this kind of thing."
            ): probatio.In(KINDS),
            probatio.Optional(
                "domain",
                description="Only entities of this domain, like 'light' or 'sensor'.",
            ): str,
            probatio.Optional(
                "device_class",
                description=(
                    "Only entities of this device class, like 'temperature' "
                    "or 'motion'."
                ),
            ): str,
            probatio.Optional(
                "area",
                description=(
                    "Only what is in this area, by ID, name or alias. "
                    "Entities count by their own area, or else their device's."
                ),
            ): str,
            probatio.Optional(
                "floor",
                description="Only what is on this floor, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "include_disabled",
                description="Also find disabled entities and devices.",
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of results to return "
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
        """Search the home.

        The index is built at the first search, and kept up to date from
        there. The search itself runs off the event loop.
        """
        queries: list[str] = args["queries"]
        if not has_words(queries):
            return error(
                "The queries hold no words to search for. Send a word or two, "
                "like 'kitchen light' or 'thermostat'."
            )

        filters: dict[str, Any] = {
            "kind": args.get("kind"),
            "domain": args.get("domain"),
            "device_class": args.get("device_class"),
            "include_disabled": args["include_disabled"],
        }
        if (area := args.get("area")) is not None:
            if (area_id := _async_area_id(hass, area)) is None:
                return error(
                    f"There is no area {area!r}. Search for it with kind "
                    "'area' first, or leave the area out."
                )
            filters["area_id"] = area_id
        if (floor := args.get("floor")) is not None:
            if (floor_id := _async_floor_id(hass, floor)) is None:
                return error(
                    f"There is no floor {floor!r}. Search for it with kind "
                    "'floor' first, or leave the floor out."
                )
            filters["floor_id"] = floor_id

        index = await _async_home_search(hass).async_index()
        hits = await hass.async_add_executor_job(
            partial(index.search, queries, **filters)
        )

        note: JsonObjectType = {}
        if llm_context.context is None or llm_context.context.user_id is None:
            found = len(hits)
            hits = [hit for hit in hits if not _about_people(hit.thing)]
            if len(hits) < found:
                note["note"] = _PEOPLE_LEFT_OUT

        if not hits:
            return ToolResult(
                data={
                    "total": 0,
                    "results": [],
                    "hint": (
                        "Nothing matched. Try other words, the English term, "
                        "fewer words, or fewer filters."
                    ),
                    **note,
                }
            )

        return ToolResult(
            data={
                "total": len(hits),
                "results": [_async_row(hass, hit) for hit in hits[: args["limit"]]],
                "hint": _PARTIAL if hits[0].partial else _NEXT,
                **note,
            }
        )

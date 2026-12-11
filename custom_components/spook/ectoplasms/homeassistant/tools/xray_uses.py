"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, Literal, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....search.place_names import async_find_place
from ....xray.model import KIND_SERVICE, async_get_xray
from ....xray.tools import not_read_says
from ....xray.usage import async_get_xray_usage, async_usage_counts

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.model import Model

_ONE_OF_THE_TWO: Final = (
    "Give a floor or an area, one of the two, or neither for the whole home. "
    "A floor and an area can have the same name, so the kind is never guessed."
)

_FOUND_NOWHERE: Final = (
    "Found nowhere means I found no automation, script, scene, group, "
    "helper, template or dashboard that names it, or reaches it through its "
    "area, floor or label. It does not mean unused: people switch things by "
    "hand, by voice and from apps I do not read, and what lives outside Home "
    "Assistant, like Node-RED or AppDaemon, can use it too. I only show what "
    "I found. A hub I found nowhere can still be used through what is behind "
    "it: its `behind` says by how many places."
)

_NOT_ADDED_UP: Final = (
    "A place counted here can also use things on other floors or in other "
    "rooms, so the floors and rooms do not add up to the whole home."
)

_NEXT: Final = (
    "Use spook__xray_impact for what uses one device or entity, place by "
    "place, and spook__entity_usage_ranking for counts per entity across the "
    "home."
)


def _place_counts(
    counts: dict[str, Any], kind: str, place_id: str | None
) -> JsonObjectType:
    """Return the places that use something in the floor, the area or the home."""
    if place_id is None:
        return {"total": counts["places"], "kinds": counts["kinds"]}

    counted = counts[f"{kind}s"].get(place_id)
    if counted is None:
        return {"total": 0, "direct": 0, "through": 0, "kinds": {}}
    return {
        "total": counted["direct"] + counted["through"],
        "direct": counted["direct"],
        "through": counted["through"],
        "kinds": counted["kinds"],
    }


def _in_place(
    model: Model, kind: str, place_id: str | None, area_id: str | None
) -> bool:
    """Return whether a thing in this area is in the floor or area asked about.

    A thing in no room belongs only to the whole home.
    """
    if place_id is None:
        return True
    if area_id is None:
        return False
    if kind == "area":
        return area_id == place_id
    area = model.areas.get(area_id)
    return area is not None and area.floor_id == place_id


def _things(
    model: Model, counts: dict[str, Any], kind: str, place_id: str | None
) -> list[dict[str, Any]]:
    """Return every physical thing in it, by the device that stands for it.

    The way the overview draws them: twins as one, and no service, which
    lives nowhere. The most used first, ties by name.
    """
    rows: list[dict[str, Any]] = []
    for device in model.devices.values():
        if device.twin_of is not None or device.kind == KIND_SERVICE:
            continue
        if not _in_place(model, kind, place_id, device.area_id):
            continue

        counted = counts["things"].get(device.id)
        area = model.areas.get(device.area_id) if device.area_id else None
        row = {
            "name": device.name,
            "device_id": device.id,
            "area": area.name if area is not None else None,
            "places": counted["direct"] + counted["through"] if counted else 0,
            "kinds": counted["kinds"] if counted else {},
        }
        # Only on a hub something leans on through what is behind it.
        if leaning := counts["behind"].get(device.id):
            row["behind"] = leaning["places"]
        rows.append(row)

    return sorted(rows, key=lambda row: (-row["places"], row["name"].casefold()))


def _asked_place(
    hass: HomeAssistant, floor: str | None, area: str | None
) -> dict[str, Any] | str:
    """Return the floor, the area or the whole home asked about, or why not."""
    if floor is not None and area is not None:
        return _ONE_OF_THE_TWO
    kind: Literal["floor", "area"]
    if floor is not None:
        kind, value = "floor", floor
    elif area is not None:
        kind, value = "area", area
    else:
        return {"kind": "home", "id": None, "name": None}

    found = async_find_place(hass, kind, value)
    if isinstance(found, str):
        return found
    place_id, name = found
    return {"kind": kind, "id": place_id, "name": name}


def _listed(things: list[dict[str, Any]], limit: int) -> dict[str, Any]:
    """Return the things something uses and the ones found nowhere, each cut to the limit.

    Found nowhere by name: there is no most to put first.
    """
    used = [thing for thing in things if thing["places"]]
    nowhere = sorted(
        (thing for thing in things if not thing["places"]),
        key=lambda thing: thing["name"].casefold(),
    )
    return {
        "things_total": len(things),
        "used": len(used),
        "things": used[:limit],
        "found_nowhere": {
            "total": len(nowhere),
            # Part of the total, never beside it.
            "hubs_used_through_behind": sum("behind" in thing for thing in nowhere),
            "things": nowhere[:limit],
        },
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what uses the things of the home, one floor or one room."""

    domain = DOMAIN
    name = "spook__xray_uses"
    group = ToolGroup.XRAY
    icon = "spook:uses"
    title = "What is used where"
    description = (
        "Show what uses the things of the whole home, of one floor or of one "
        "room: per device, how many automations, scripts, scenes, groups, "
        "helpers, template helpers and dashboards use it, the most used "
        "first, and which I found nowhere. Use it when someone asks what is "
        "used most in the kitchen, which devices on the first floor are not "
        "used by anything, what is used where, or how much is used per room, "
        "per area, per floor or per level. Give floor or area, never both; "
        "neither is the whole home. Each by ID, name or alias, any case. A "
        "name that is an alias of more than one is refused, with the ones it "
        "matches. `place` says what was asked. `places` counts the places "
        "that use something in it: `direct` name something in it, `through` "
        "reach it only through an area, floor or label (naming the floor or "
        "area itself is through), `kinds` how many of each kind; for the "
        "whole home, every place there is. An entity counts in the room it is "
        "in itself, which can differ from its device's. A floor counts "
        "each place once, however many of its rooms it uses. A place "
        "counted on one floor can use things on another too, so the floors "
        "and rooms never add up to the home. Each thing is one physical "
        "device, its twins (the same device seen by another integration) "
        "with it, with its `area`, `places` (direct and through together) "
        "and `kinds`, counted over the whole home: so `places.total` is not "
        "how many places use the things listed. A hub, like a Zigbee "
        "coordinator, a bridge, or a plug with something behind it, also has "
        "`behind` when places name what connects through it or its entities "
        "(not through a room or a label): how many, so a hub that looks "
        "unused is not. Only its own network counts: what sits behind a "
        "router on the way does. A device on the way that is also in the "
        "network of another integration counts, but what connects to it "
        "in that other network does not, like the lights behind a bridge "
        "on an access point. Without such "
        "places it has no `behind`. It is counted apart and never added to "
        "`places`: one place can be in both. `things` lists the ones "
        "something uses, the most used first; `things_total` counts every "
        "thing there, `used` the ones "
        "something uses. A floor holds the things in its rooms; a thing in "
        "no room is only in the whole home. `found_nowhere` lists the rest, "
        "`hubs_used_through_behind` how many of its `total` are hubs used "
        "through what is behind them, "
        "and `found_nowhere_says` what that means: I found nothing that "
        "names it or reaches it, which is never the same as unused, since "
        "people switch things by hand, by voice and from apps I do not "
        "read. Say it that way. `not_read` says what I did not read. "
        f"{_NEXT} Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "floor",
                description=(
                    "Only this floor: its floor ID, name or alias, like "
                    "'Upstairs'. Leave out for an area or the whole home."
                ),
            ): str,
            probatio.Optional(
                "area",
                description=(
                    "Only this room: its area ID, name or alias, like "
                    "'Kitchen'. Leave out for a floor or the whole home."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of things to list, for those something "
                    "uses and for those found nowhere (default: "
                    f"{DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the floor or area, and count what uses its things."""
        # The usages first: the model read after them is the one of now, and
        # nothing else is awaited before the answer.
        usages = await async_get_xray_usage(hass).async_usages()
        model = await async_get_xray(hass).async_index()

        # Found after the reads, not before: a floor removed while they ran
        # is gone, and a renamed one has its new name.
        place = _asked_place(hass, args.get("floor"), args.get("area"))
        if isinstance(place, str):
            return error(place)

        counts = async_usage_counts(hass, model, usages)

        kind, place_id = place["kind"], place["id"]
        data: dict[str, Any] = {
            "place": place,
            "places": _place_counts(counts, kind, place_id),
        }
        if place_id is not None:
            data["places_says"] = _NOT_ADDED_UP
        data |= _listed(_things(model, counts, kind, place_id), args["limit"])
        data |= {
            "found_nowhere_says": _FOUND_NOWHERE,
            "not_read": not_read_says(counts["not_read"]),
            "hint": _NEXT,
        }
        return ToolResult(data=data)

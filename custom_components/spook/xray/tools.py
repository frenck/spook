"""Spook - Your homie. What X-ray's tools share.

A tool answer is read by a model, not drawn. So a device is its ID, its
name, its integration and its area by name, and nothing else: a model that
wants more asks for that one device.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.core import callback

from ..house.things import NothingFoundError, ThingNotFoundError, async_find_thing
from ..templates.doubt import (
    UNSURE_GOES_THROUGH_MANY,
    UNSURE_NOT_READ,
    UNSURE_WORKED_OUT,
)
from ..usage.finding import (
    UNSURE_CALLS_WORKED_OUT,
    UNSURE_DRAWN_WHEN_OPENED,
    UNSURE_NOT_LOADED,
)
from .links.link import (
    PROBLEM_BRIDGE_TOO_OLD,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_HUB_UNREACHABLE,
    PROBLEM_LINK_QUALITY_OFF,
    PROBLEM_NOT_LISTENING,
    PROBLEM_NOT_LOADED,
    PROBLEM_SERVER_TOO_OLD,
)
from .usage import OFF_DISABLED, OFF_FAILED_TO_LOAD, OFF_SWITCHED_OFF

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .energy import EnergyMap
    from .links.link import Link, Signal
    from .model import Model

# The floor and room an X-ray tool can be narrowed to.
PLACE_FILTER: Final[dict[Any, Any]] = {
    probatio.Optional(
        "floor",
        description="Only this floor: its floor ID or name.",
    ): str,
    probatio.Optional(
        "area",
        description="Only this room: its area ID or name.",
    ): str,
}

THING_DESCRIPTION = (
    "The device: its device ID, its name, or the ID of one of its entities."
)


@dataclass(frozen=True, slots=True)
class Found:
    """A device X-ray knows, found by what a model asked with."""

    device_id: str
    #: What was asked for, the way the answer says it.
    thing: JsonObjectType


def device_row(model: Model, device_id: str) -> JsonObjectType:
    """Return a device the short way."""
    device = model.devices[device_id]
    area = model.areas.get(device.area_id) if device.area_id else None
    return {
        "id": device.id,
        "name": device.name,
        "integration_name": device.integration_name,
        "area": area.name if area is not None else None,
    }


#: How a tool says a node Home Assistant has no device for, for a model.
NODE_DESCRIPTION = (
    "An end of a link with only `node` and `protocol` is a node of that "
    "network Home Assistant has no device for, by its address in the network, "
    "with its `name` when the network gives it one."
)

#: What a model needs to know about how a network knows a route.
KNOWN_DESCRIPTION = (
    "`known_from` says how the network knows: `route_table` from the "
    "device's own routing table, `child` from the parent that names it as "
    "its child, `hearing` worked out from who hears whom, `tried` a link a "
    "message was tried over and did not arrive by, never the way in use, "
    "`client_table` from a router's list of who is on which access point "
    "or switch port, as it saw them last. A "
    "route worked "
    "out from hearing is the likely one: say 'probably', like 'probably "
    "straight to the coordinator'. Bluetooth has no mesh: a device is "
    "heard by every scanner in range, and `uses` is the one Home Assistant "
    "picks to hear it, its route one hop straight to that scanner. That is "
    "how it is heard: a connection to it may go through another scanner. "
    "`strength` is in words. `none` is the lowest: say 'too weak', as the "
    "page does, like link quality 0 or a Bluetooth device under -100 dBm, "
    "which may still be heard. Only on a `tried` link is `none` where a "
    "message did not get there: say 'did not get there'. Null when nobody "
    "measured it: no reading, never weak."
)

#: What a model needs to know about how old a link is.
MEASURED_DESCRIPTION = (
    "`heard_by` says which end measured the strength: `to` heard `from`, "
    "the way a message goes. `from` means only the other way round was "
    "measured: a hint for this way, not a measurement of it. "
    "`measured` says when: `at`, and whether that is `exact`. When not "
    "exact, it was measured at that moment or before: say 'at least' that "
    "old. Under a minute old is a moment ago: say at least a moment ago "
    "when not exact, never at least now. `at` null means nobody knows "
    "when. A link that rests on more than one reading, like a route from "
    "one table and its strength from another, is as old as the oldest of "
    "them. Always tell the age with the "
    "strength: Zigbee Home Automation reads its tables every four hours "
    "unless you set it otherwise, and a device that sleeps is as old as "
    "its last word. A Zigbee2MQTT route is as old as the last network map "
    "Zigbee2MQTT gave a person who asked in X-ray: its `measured.at`, not "
    "exact, is when that answer came. A later request that failed leaves "
    "that map as it was. Spook never makes a network read sooner, and you "
    "cannot ask for one."
)

#: Why a network could not be read, the way the panel says it
#: (`config_panel.xray.links.problems`).
LINK_PROBLEMS: Final = {
    PROBLEM_NOT_LOADED: "Its integration is set up, but not loaded right now.",
    PROBLEM_COULD_NOT_READ: (
        "Its integration is loaded, but Spook could not read its links. An "
        "update of Home Assistant may have moved them. Updating Spook may help."
    ),
    PROBLEM_LINK_QUALITY_OFF: (
        "Its Zigbee2MQTT devices have their Link quality entity turned off, "
        "so how well their messages arrive is not known. Turn it on in the "
        "device's entity settings. For when, turn on last seen in "
        "Zigbee2MQTT (advanced.last_seen), then the device's Last seen "
        "entity: it is off by default too."
    ),
    PROBLEM_SERVER_TOO_OLD: (
        "Its integration is loaded, but its server is too old to know its "
        "links. Updating the server will help."
    ),
    PROBLEM_NOT_LISTENING: (
        "Its integration is loaded, but its radio cannot hear right now, like "
        "a Bluetooth proxy that is offline."
    ),
    PROBLEM_BRIDGE_TOO_OLD: (
        "Its integration is loaded, but a first Hue Bridge does not tell how "
        "its devices reach it."
    ),
    PROBLEM_HUB_UNREACHABLE: (
        "Its box cannot be reached right now, so what it said last is not now."
    ),
}


#: What a model needs to know about which networks have links at all.
NETWORKS_DESCRIPTION = (
    "Spook reads these networks. Zigbee through Zigbee Home Automation: "
    "routes. Zigbee through Zigbee2MQTT: how well each device's last "
    "message arrived, and its route through the mesh (which router it "
    "goes through) only once a person asked Zigbee2MQTT for its network "
    "map in X-ray, as old as the last map it gave. You cannot ask for it: "
    "say the person can, with the button in X-ray. Zigbee through Philips "
    "Hue: only whether a device reaches the bridge, in the bridge's word. "
    "Matter and "
    "Thread: who hears whom, an end device's parent, and a router "
    "probably straight to a border router it hears; a Wi-Fi device only "
    "how well it hears its access point. "
    "Z-Wave through Z-Wave JS: the route of the last message Home "
    "Assistant sent the device, each hop as strong as the device's answer "
    "came back over it; when that message did not get there, no route, "
    "only the way it was last tried. "
    "Bluetooth: which scanners hear a device. "
    "io-homecontrol through Overkiz, like a Somfy TaHoma: the box's word "
    "for the signal between it and each device, never a route, also not "
    "over a repeater; a TaHoma's own Zigbee devices the same way. "
    "RTS devices of such a box only listen: nothing to hear, by design. "
    "Wi-Fi and cable (`wired`) through UniFi Network: which access point "
    "a device is on and how well it hears it, or which switch `port` it "
    "is plugged in, and what each access point and switch hangs on, up "
    "to the gateway. Home Assistant is on that network itself, so no "
    "link of it goes `to_home`: a way in ends at the top of what the "
    "router says. Clients on it Home Assistant has no device for are "
    "only counted, never named. An access point or switch Home Assistant "
    "has no device for has the router's name for it. "
    "Wi-Fi through TP-Link Omada: which access point a device is on, and "
    "how well the access point hears it; it never says which devices are "
    "on a cable, nor what an access point is plugged into. "
    "Wi-Fi through Mikrotik: which devices are on the router's Wi-Fi, and "
    "how well; it never says which access point (with CAPsMAN the way "
    "ends at the router), nor which devices are on a cable. With "
    '"Force scanning using DHCP" on, a device that moved from the Wi-Fi '
    "to a cable stays on the Wi-Fi until Home Assistant restarts. "
    "Wi-Fi and cable through a FRITZ!Box mesh: which FRITZ!, the box or a "
    "repeater, a device is on, and how well over Wi-Fi; it never says "
    "what a repeater hangs on, so the way ends at that FRITZ!, named the "
    "way the mesh names it, without a device."
)


def _end_row(
    model: Model,
    device_id: str | None,
    node: str,
    protocol: str,
    name: str | None = None,
) -> JsonObjectType:
    """Return one end of a link: its device, or the node when there is none.

    A node goes by its name on the network too, when it has one.
    """
    if device_id is not None and device_id in model.devices:
        return device_row(model, device_id)
    if name is not None:
        return {"node": node, "name": name, "protocol": protocol}
    return {"node": node, "protocol": protocol}


def link_row(model: Model, link: Link) -> JsonObjectType:
    """Return a real link the short way, with its two ends named."""
    return {
        "from": _end_row(
            model, link.from_device, link.from_node, link.protocol, link.from_name
        ),
        "to": _end_row(
            model, link.to_device, link.to_node, link.protocol, link.to_name
        ),
        "protocol": link.protocol,
        "uses": link.uses,
        "known_from": link.known_from,
        "heard_by": link.heard_by,
        "strength": link.strength,
        "value": link.value,
        "unit": link.unit,
        "measured": link.measured.as_dict(),
        "to_home": link.to_home,
        "sleeps": link.sleeps,
        # Only a cable has a port.
        **({"port": link.port} if link.port is not None else {}),
    }


def signal_row(model: Model, signal: Signal) -> JsonObjectType:
    """Return how well a device's last message arrived, the short way.

    With the network's own word for it, for a network that says one.
    """
    row: JsonObjectType = {
        "device": _end_row(model, signal.device, signal.node, signal.protocol),
        "protocol": signal.protocol,
        "strength": signal.strength,
        "value": signal.value,
        "unit": signal.unit,
        "rssi": signal.rssi,
        "measured": signal.measured.as_dict(),
    }
    if signal.status is not None:
        row["status"] = signal.status
    return row


@callback
def async_find_device(hass: HomeAssistant, model: Model, reference: str) -> Found | str:
    """Return the device a reference points at, or why there is none.

    A device by its ID or its name first, then an entity by its ID, which
    stands for its device. An entity without a device hangs together with
    nothing.
    """
    reference = reference.strip()
    try:
        found = async_find_thing(hass, reference, "device")
    except NothingFoundError:
        try:
            found = async_find_thing(hass, reference, "entity")
        except ThingNotFoundError:
            return (
                f"There is no device or entity {reference!r}. Use spook__search "
                "to find one by name."
            )
    except ThingNotFoundError as err:
        return str(err)

    if found.kind == "device":
        if found.id not in model.devices:
            return f"X-ray does not know the device {reference!r} yet. Ask again."
        return Found(found.id, device_row(model, found.id))

    entity = model.entities.get(found.id)
    if entity is None or entity.device_id is None:
        return (
            f"The entity {found.id} has no device, so it hangs together with "
            "no other device."
        )
    return Found(
        entity.device_id,
        {"entity_id": entity.entity_id, "device": device_row(model, entity.device_id)},
    )


# What each reason a place is unsure about says, for a model.
_UNSURE_SAYS: Final = {
    UNSURE_NOT_READ: "A template in it could not be read.",
    UNSURE_WORKED_OUT: (
        "A template in it works out what it uses only when it runs, so it "
        "may use more than listed."
    ),
    UNSURE_GOES_THROUGH_MANY: (
        "A template in it goes through many entities at once, like every "
        "light, so it may use more than listed."
    ),
    UNSURE_NOT_LOADED: "Home Assistant could not load it, so nothing of it was read.",
    UNSURE_CALLS_WORKED_OUT: (
        "A template in it picks an action when it runs, so it may call a "
        "script not listed."
    ),
    UNSURE_DRAWN_WHEN_OPENED: (
        "A strategy makes its views when it is opened: only the options of "
        "the strategy were read."
    ),
}

# Why a place does nothing right now, for a model.
_OFF_SAYS: Final = {
    OFF_SWITCHED_OFF: "switched off",
    OFF_FAILED_TO_LOAD: "failed to load",
    OFF_DISABLED: "disabled",
}


def unsure_says(reasons: Iterable[str]) -> list[str]:
    """Return why a place is unsure, the way a model reads it."""
    return [_UNSURE_SAYS.get(reason, reason) for reason in reasons]


def place_row(kind: str, row: Mapping[str, Any]) -> JsonObjectType:
    """Return a place from an X-ray answer the short way, leaving out what is empty.

    `names` are the entities it names, and `device` when it names the device
    itself. `through` the areas, floors and labels it reaches it through,
    by name. Behind a hub: `behind` as "2 of 5", how many of the things it
    reaches that way are behind the hub, and `another_network` when all it
    touches there connects through another network. `roles` what that does
    there, see `usage/roles.py`.
    """
    short: JsonObjectType = {"kind": kind, "id": row["id"], "name": row["name"]}
    names: list[str] = list(row["entities"])
    if row["device"]:
        names.append("device")
    if names:
        short["names"] = names
    if row["through"]:
        short["through"] = [f"{way['kind']} {way['name']}" for way in row["through"]]
    if row["roles"]:
        short["roles"] = list(row["roles"])
    _add_behind(short, row)
    if row["off"] is not None:
        short["off"] = _OFF_SAYS.get(row["off"], row["off"])
    if row["blueprint"] is not None:
        short["blueprint"] = row["blueprint"]
    if row["unsure"]:
        short["unsure"] = unsure_says(row["unsure"])
    return short


def _add_behind(short: JsonObjectType, row: Mapping[str, Any]) -> None:
    """Add what a place has behind a hub, see `place_row`."""
    if row.get("devices"):
        short["devices"] = list(row["devices"])
    if "behind" in row:
        short["behind"] = f"{row['behind']} of {row['of']}"
    if row.get("another_network"):
        short["another_network"] = True


def place_rows(grouped: Mapping[str, list[dict[str, Any]]]) -> list[JsonObjectType]:
    """Return the places of an answer, by kind, the short way."""
    return [place_row(kind, row) for kind, rows in grouped.items() for row in rows]


# What is never read for what uses what, like `spook__find_usages` does not.
_ALWAYS_NOT_READ: Final = (
    "A device by its ID is only looked for in automations and scripts. "
    "Template entities from YAML are only read for the areas, floors and "
    "labels they name."
)


# Why a place is unsure, the short way, next to its name.
_UNSURE_SHORT: Final = {
    UNSURE_NOT_READ: "a template could not be read",
    UNSURE_WORKED_OUT: "works out what it uses when it runs",
    UNSURE_GOES_THROUGH_MANY: "goes through many entities at once",
    UNSURE_NOT_LOADED: "could not be loaded",
    UNSURE_CALLS_WORKED_OUT: "picks a script when it runs",
    UNSURE_DRAWN_WHEN_OPENED: "drawn when opened",
}

# How many places that may use more than they name an answer names.
_UNSURE_PLACES_NAMED: Final = 10


def not_read_says(
    not_read: Mapping[str, Any], *, unsure_places: bool = True
) -> list[str]:
    """Return what was not read, the way a model reads it, so nothing passes for unused.

    With `unsure_places`, the places that may use more than they name: an
    answer about what uses something leaves them out when they do not name it.
    """
    said = [_ALWAYS_NOT_READ]
    if unsure_places and (unsure := not_read["unsure"]):
        named = "; ".join(
            f"{place['name']} ({place['kind']}: "
            f"{', '.join(_UNSURE_SHORT.get(why, why) for why in place['unsure'])})"
            for place in unsure[:_UNSURE_PLACES_NAMED]
        )
        more = len(unsure) - _UNSURE_PLACES_NAMED
        said.append(
            "Places X-ray could not read all of, so they may use it too: "
            f"{named}" + (f"; and {more} more." if more > 0 else ".")
        )
    if not_read["dashboards_not_loaded"]:
        said.append(
            "Dashboards that would not load: "
            f"{', '.join(not_read['dashboards_not_loaded'])}."
        )
    if not_read["dashboards_drawn_by_home_assistant"]:
        said.append(
            "Dashboards Home Assistant draws by itself, with nothing stored to "
            f"read: {', '.join(not_read['dashboards_drawn_by_home_assistant'])}."
        )
    disabled = not_read["disabled"]
    if disabled.get("automation") or disabled.get("script"):
        said.append(
            "Disabled automations and scripts are not loaded, so not read: "
            f"{disabled.get('automation', 0)} automations, "
            f"{disabled.get('script', 0)} scripts."
        )
    return said


#: What a model needs to know about how X-ray adds up power and energy.
ENERGY_COUNTING_DESCRIPTION = (
    "Only what the energy settings of Home Assistant count is added up, each "
    "meter once, so the numbers agree with the energy dashboard. A meter that "
    "is part of another (like a dishwasher inside a kitchen group) counts in "
    "its own room, and only the rest stays in the room of the meter it is "
    "part of. The grid, solar panels and batteries are where the energy "
    "comes from, never part of a room. `at_least` means a meter there had "
    "no number, or a part of one did, so its rest is not known: the real "
    "value is higher, say 'at least'. A room without "
    "one meter with a number is null: not known, never 0. `parts_over` "
    "means the parts of a meter in that room measured more than the meter "
    "itself, measured a moment apart: its rest counts as 0. `home_missing` "
    "names the sources without a number, counted as 0 the way the energy "
    "dashboard counts them, like solar panels at night. Sensors the "
    "energy settings do not name are never added up: "
    "`not_on_energy_dashboard` counts them, and spook__energy_gaps lists "
    "them. `rooms_not_counted` names the rooms where something measures, "
    "but nothing the energy settings count for this answer: only such "
    "sensors, or a meter that measures energy only when the answer is about "
    "power now."
)


def energy_rooms(
    model: Model,
    energy: EnergyMap,
    rooms: Iterable[Mapping[str, Any]],
    unit: str,
) -> list[JsonObjectType]:
    """Return what each room places, by name, with how many devices measure.

    Biggest first, a room not known last. No room yet is the one with no
    name. A device counts in each room one of its sensors is in, which is
    the device's own unless a sensor has a room of its own.
    """
    measuring: dict[str | None, set[str]] = defaultdict(set)
    for sensor in energy.sensors.values():
        if sensor.device_id in model.devices:
            measuring[sensor.area_id].add(sensor.device_id)

    found: list[JsonObjectType] = []
    for room in sorted(
        rooms, key=lambda room: (room["value"] is None, -(room["value"] or 0.0))
    ):
        area_id = room["area"]
        area = model.areas.get(area_id) if area_id else None
        found.append(
            {
                "area": area.name if area is not None else None,
                unit: room["value"],
                "at_least": room["at_least"],
                "parts_over": room["parts_over"],
                "devices_measuring": len(measuring.get(area_id, ())),
            }
        )
    return found


#: What a model needs to know about the floors of an energy answer.
ENERGY_FLOORS_DESCRIPTION = (
    "`floors` gives each floor, level or storey (like upstairs or the "
    "ground floor), biggest first, with the rooms on it: its total is the "
    "sum of the totals of its rooms, never measured per floor, with the "
    "same rules as the rooms. `share` is its part of what the whole home "
    "uses, from 0 to 1, null when either is not known. The rooms on no "
    "floor, and what is in no room yet, are the last row, with a null `id` "
    "and `name`."
)


@dataclass(frozen=True, slots=True)
class FloorsOf:
    """How the rows of an energy answer read, to add them up per floor."""

    #: The key of a room's number in the answer.
    value: str
    #: What that number is called in a floor's row, like `watts`.
    unit: str
    #: The key of the flag that says a part of a room's number is missing.
    lower: str
    #: How the floor's number is rounded: the way the rooms are.
    digits: int
    #: A room of 0 with a part missing has no number: what can tell is off,
    #: the rest cannot tell yet. The panel reads Always on so.
    zero_with_a_part_missing_is_none: bool = False

    def number(self, room: Mapping[str, Any]) -> float | None:
        """Return the number of a room, None when it has none to add up."""
        said: float | None = room[self.value]
        if self.zero_with_a_part_missing_is_none and said == 0 and room[self.lower]:
            return None
        return said


#: Power now and energy today, from `power_answer` and `today_answer`.
WATTS_FLOORS: Final = FloorsOf(value="value", unit="watts", lower="at_least", digits=1)
KWH_FLOORS: Final = FloorsOf(value="value", unit="kwh", lower="at_least", digits=3)
#: What is always on, from `always_on_answer`.
ALWAYS_ON_FLOORS: Final = FloorsOf(
    value="watts",
    unit="watts",
    lower="part_missing",
    digits=1,
    zero_with_a_part_missing_is_none=True,
)


def energy_floors(
    model: Model,
    rooms: Iterable[Mapping[str, Any]],
    floors_of: FloorsOf,
    home: float | None,
) -> list[JsonObjectType]:
    """Return what each floor adds up to: the sum of its rooms, not measured.

    `rooms` are the rows of the answer, by area ID, None for no room yet. A
    floor has a part missing when one of its rooms does, or when one of its
    rooms has no number. Biggest first, a floor not known after them, and
    what is on no floor or in no room last, so the rows add up to what the
    rooms add up to. A floor without a room in `rooms` is not a row: nothing
    is counted there.
    """
    number, lower = floors_of.number, floors_of.lower

    def biggest_first(room: Mapping[str, Any]) -> tuple[bool, float]:
        return number(room) is None, -(number(room) or 0.0)

    on_floor: dict[str | None, list[Mapping[str, Any]]] = defaultdict(list)
    for room in sorted(rooms, key=biggest_first):
        area = model.areas.get(room["area"]) if room["area"] else None
        floor_id = area.floor_id if area is not None else None
        on_floor[floor_id if floor_id in model.floors else None].append(room)

    found: list[JsonObjectType] = []
    for floor_id, on_it in on_floor.items():
        known = [number(room) for room in on_it if number(room) is not None]
        total = round(sum(known), floors_of.digits) if known else None
        found.append(
            {
                "id": floor_id,
                "name": model.floors[floor_id].name if floor_id else None,
                floors_of.unit: total,
                lower: len(known) < len(on_it) or any(room[lower] for room in on_it),
                "share": (
                    round(min(total / home, 1.0), 3)
                    if total is not None and home is not None and home > 0
                    else None
                ),
                # A room removed since the answer was asked has no name now.
                "rooms": [
                    model.areas[room["area"]].name
                    if room["area"] in model.areas
                    else None
                    for room in on_it
                ],
            }
        )

    return sorted(
        found,
        key=lambda row: (
            row["id"] is None,
            row[floors_of.unit] is None,
            -(row[floors_of.unit] or 0.0),
        ),
    )


def rooms_measuring_nothing(model: Model, energy: EnergyMap) -> list[str]:
    """Return the names of the rooms where no sensor measures power or energy."""
    measured = {sensor.area_id for sensor in energy.sensors.values()}
    return [area.name for area in model.areas.values() if area.id not in measured]


def rooms_not_counted(
    model: Model, energy: EnergyMap, rooms: Iterable[Mapping[str, Any]]
) -> list[str]:
    """Return the names of the rooms that measure, where nothing is counted.

    Their sensors are not in the energy settings, or measure what `rooms`
    is not about, like energy only when it is about power now.
    """
    counted = {room["area"] for room in rooms}
    return sorted(
        area.name
        for area in model.areas.values()
        if area.id not in counted
        and any(
            sensor.area_id == area.id and not sensor.source
            for sensor in energy.sensors.values()
        )
    )


def not_on_energy_dashboard(energy: EnergyMap) -> int:
    """Return how many power and energy sensors the energy settings do not name."""
    return sum(
        not sensor.counted and not sensor.source for sensor in energy.sensors.values()
    )

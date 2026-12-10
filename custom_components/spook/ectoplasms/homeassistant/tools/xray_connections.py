"""Spook - Your homie."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....xray.connections import GoneError, answer, async_read_connections
from ....xray.tools import (
    LINK_PROBLEMS,
    MEASURED_DESCRIPTION,
    NETWORKS_DESCRIPTION,
    NODE_DESCRIPTION,
    PLACE_FILTER,
    device_row,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.model import Model

BLUETOOTH_DOMAIN: Final = "bluetooth"

_DEFAULT_LIMIT: Final = 10
_MAX_LIMIT: Final = 50
# How many devices leaning on one line are named. The rest are counted.
_NAMED_BEHIND: Final = 10

# What a floor's line leads to when it leaves the floor.
_ELSEWHERE: Final = ("above", "below", "loose")


def _scope(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[str | None, str | None] | str:
    """Return the floor and the area asked for, or why there is none."""
    if "area" in args and "floor" in args:
        return "Ask for a floor or an area, not both."

    try:
        if "floor" in args:
            return async_find_thing(hass, args["floor"], "floor").id, None
        if "area" in args:
            return None, async_find_thing(hass, args["area"], "area").id
    except ThingNotFoundError as err:
        return str(err)

    return None, None


def _device(model: Model, device_id: str | None) -> JsonObjectType | None:
    """Return a device the short way, None for none or one X-ray does not know."""
    if device_id is None or device_id not in model.devices:
        return None
    return device_row(model, device_id)


def _end(model: Model, end: dict[str, Any], nodes: dict[str, Any]) -> JsonObjectType:
    """Return where a line ends: a device, a node, or elsewhere."""
    if end["kind"] in ("device", "away"):
        return _device(model, end["id"]) or {"id": end["id"]}
    if end["kind"] == "node":
        # By its address in its network, like the other X-ray tools say a
        # node: two border routers can have one name.
        _entry, address = json.loads(end["key"])
        node = nodes.get(end["key"], {})
        return {
            "node": address,
            "name": node.get("name"),
            "protocol": node.get("protocol"),
            "home": node.get("home", False),
        }
    # A floor's line that leaves it: `above`, `below` or `loose`.
    return {"elsewhere": end["kind"]}


def _line(model: Model, line: dict[str, Any], nodes: dict[str, Any]) -> JsonObjectType:
    """Return a line, with the devices that lean on it."""
    return {
        "protocol": line["protocol"],
        "from": _end(model, line["from"], nodes),
        "to": _end(model, line["to"], nodes),
        "strength": line["strength"],
        "measured": line["measured"],
        "probably": line["probably"],
        "known_from": line["known_from"],
        "status": line["status"],
        "backbone": line["backbone"],
        "behind": [
            row
            for device_id in line["behind"][:_NAMED_BEHIND]
            if (row := _device(model, device_id)) is not None
        ],
        "behind_total": len(line["behind"]),
    }


def _device_way(model: Model, device: dict[str, Any]) -> JsonObjectType:
    """Return how a device reaches Home Assistant."""
    return {
        **(_device(model, device["id"]) or {"id": device["id"]}),
        "here": device["here"],
        "way": device["way"],
        "radio": _device(model, device["radio"]),
        "hub": _device(model, device["hub"]),
        "passes_on": device["passes_on"],
        "passes_on_over": device["passes_on_over"],
        "strength": device["strength"],
        "measured": device["measured"],
        "sleeps": device["sleeps"],
        "says": device["says"],
        "strength_source": device["strength_source"],
        "reached_over": device["reached_over"],
        "on_network": device["on_network"],
        "clients_without_device": device["clients_without_device"],
    }


def _weak(model: Model, way: dict[str, Any]) -> JsonObjectType:
    """Return a weak way in, with the names the panel shows."""
    return {
        "device": _device(model, way["device"]),
        "protocol": way["protocol"],
        "kind": way["kind"],
        "strength": way["strength"],
        "measured": way["measured"],
        "to": way["to"],
        "to_home": way["to_home"],
        "via": way["via"],
        "broke_at": way["broke_at"],
        "status": way["status"],
        "box": way["box"],
        "leaning_total": len(way["leaning"] or []),
    }


def _crossing(
    model: Model, crossing: dict[str, Any] | None, where: str
) -> JsonObjectType | None:
    """Return the lines that leave a floor one way, by where they come in."""
    if crossing is None:
        return None

    # Above and below are floors, loose are areas: two registries, whose IDs
    # can be the same.
    registry = model.areas if where == "loose" else model.floors
    places = [
        place.name
        for place_id in crossing["places"]
        if (place := registry.get(place_id)) is not None
    ]
    return {
        "places": places,
        "no_room": crossing["no_room"],
        "devices": crossing["devices"],
        "through": [
            {
                **(_device(model, entry["id"]) or {"id": entry["id"]}),
                "count": entry["count"],
            }
            for entry in crossing["through"]
        ],
    }


def _network(summary: dict[str, Any]) -> JsonObjectType:
    """Return what one network says of the devices asked for."""
    return {
        "protocol": summary["protocol"],
        "devices": summary["devices"],
        "weak": summary["weak"],
        "rated": summary["rated"],
        "measured": summary["measured"],
        "routes": summary["routes"],
        "problems": [
            {
                "title": source["title"],
                "problem": LINK_PROBLEMS.get(source["problem"], source["problem"]),
            }
            for source in summary["problems"]
        ],
    }


def _bluetooth_heard(hass: HomeAssistant) -> int | None:
    """Return how many addresses Home Assistant's Bluetooth hears, None if not known."""
    if BLUETOOTH_DOMAIN not in hass.config.components:
        return None

    # Imported here: a home without Bluetooth never loads it for Spook.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components import bluetooth  # noqa: PLC0415

    try:
        return len(
            list(bluetooth.async_discovered_service_info(hass, connectable=False))
        )
    except AttributeError, KeyError, TypeError, RuntimeError:
        return None


def _no_bluetooth_devices(network: JsonObjectType, heard: int | None) -> None:
    """Turn a Bluetooth network of no devices into not known, when it may be.

    A device counts when Home Assistant has it by its Bluetooth address.
    One whose integration keeps the address elsewhere is heard and never
    counted, so none counted while the scanners hear addresses is not
    known to be none.
    """
    if heard == 0:
        return

    network["devices"] = None
    network["weak"] = None
    network["rated"] = None
    if heard is None:
        network["devices_not_known"] = (
            "No device was matched to what the Bluetooth scanners hear, and "
            "how much they hear could not be read: whether there are none "
            "is not known."
        )
        return
    network["devices_not_known"] = (
        f"The Bluetooth scanners hear {heard} addresses right now, and none "
        "is a device Home Assistant has by its Bluetooth address. Phones and "
        "devices of the neighbours are heard too, and a device whose "
        "integration does not register its Bluetooth address is never "
        "matched: whether none of the devices use Bluetooth is not known."
    )


def _data(model: Model, found: dict[str, Any], limit: int) -> JsonObjectType:
    """Return what the tool says of an answer, each list cut to the limit."""
    nodes = {node["key"]: node for node in found["nodes"]}
    devices = sorted(
        found["devices"],
        key=lambda device: (not device["here"], not device["passes_on"]),
    )
    lines = sorted(found["lines"], key=lambda line: -len(line["behind"]))
    busiest = next(
        (line for line in found["lines"] if line["key"] == found["busiest"]), None
    )

    return {
        "networks": [_network(summary) for summary in found["networks"]],
        "devices_total": len(devices),
        "devices": [_device_way(model, device) for device in devices[:limit]],
        "lines_total": len(lines),
        "lines": [_line(model, line, nodes) for line in lines[:limit]],
        "busiest": _line(model, busiest, nodes) if busiest else None,
        "home_ends": [
            row
            for device_id in found["home_ends"]
            if (row := _device(model, device_id)) is not None
        ],
        "weak_total": len(found["weak"]),
        "weak": [_weak(model, way) for way in found["weak"][:limit]],
        "reach_only_total": len(
            {device for source in found["reach_only"] for device in source["devices"]}
        ),
        "listen_only_total": len(found["listen_only"]),
        "listen_only": [
            row
            for device_id in found["listen_only"][:limit]
            if (row := _device(model, device_id)) is not None
        ],
        "hidden": [
            {
                **(_device(model, hub["id"]) or {"id": hub["id"]}),
                "devices": hub["devices"],
            }
            for hub in found["hidden"]
        ],
        "oldest": found["oldest"],
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show how the devices of the home, a floor or a room reach Home Assistant."""

    domain = DOMAIN
    name = "spook__xray_connections"
    group = ToolGroup.XRAY
    icon = "spook:mesh-network"
    title = "How the devices connect"
    description = (
        "Show how each device reaches Home Assistant, for the whole home, "
        "one floor or one room: over which network, through which router, "
        "repeater, bridge or hub, how strong the signal is and how old that "
        "is, and which devices depend on each hop of the mesh, the way the "
        "Connections lens of X-ray in Spook's panel shows it. Use it when "
        "someone asks how a room or floor connects, which devices pass "
        "others on, what is out of range, which devices depend on a "
        "router, bridge or access point, which are on Wi-Fi or a cable, or "
        "which Home Assistant reaches through a cloud service. For what is weakest across the home, use "
        "`spook__xray_weak_links`; for the way of one device, "
        "`spook__xray_path`. `networks` counts the devices per protocol, "
        "how many are weak and how many have a strength at all; its "
        "`measured` is the oldest reading that says when, and `at` is null "
        "only when no reading of that network does, like Mikrotik's Wi-Fi "
        "strength alone. `devices` "
        "says each device's `way` (a protocol, `wired` for a cable, `hub` "
        "behind a hub, `unread` when nothing was read), its `radio` and "
        "`hub`, whether it `passes_on` others and `passes_on_over` which "
        "networks (always a list, empty when none: `wifi` for an access "
        "point, `wired` for a switch, `bluetooth` for a proxy on the Wi-Fi; "
        "`passes_on` is whether it has any, also for an access point whose "
        "only clients have no device in Home Assistant), and its `strength`, with "
        "the integration that said it in `strength_source`: of two Wi-Fi "
        "readings, the latest. Two facts apart, both can be true: "
        "`reached_over` is how Home Assistant talks to a device, by what "
        "its integration says: `cloud` through the maker's cloud service, "
        "`local` without one (a USB stick is local too), null when its "
        "integration says neither. `on_network` true means the device has "
        "an address on the home network, like a Wi-Fi or cable connection "
        "or its MAC address; null means nothing says, never that it is not. "
        "A robot vacuum controlled through its maker's cloud is often on "
        "the Wi-Fi too: say 'Home Assistant reaches it through a cloud "
        "service', never 'it is in the cloud'. `clients_without_device` counts the "
        "devices on an access point or switch Home Assistant has no device "
        "for: only a number, never who. In a room, the devices at "
        "the far end of a line come along with `here` false. `lines` are "
        "every hop a device takes in, of the whole home or touching the "
        "floor or room, most leaned on first, `behind` naming the devices "
        "whose way goes over it. `backbone` says the device a line starts "
        "at passes others on. `known_from` says how the network knows it: "
        "`route_table`, `child`, `hearing`, `client_table`, or `through_hub`: "
        "the hub Home Assistant registers this device behind; the hops in "
        "between are not known. Only the hub's own word on the device, or "
        "a weak reading on the way, rates such a line, and its `status` is "
        "the network's word on whether it reaches the device: `unreachable` "
        "for a bridge that does not reach it, or a message that was tried "
        "and did not arrive. A weak `through_hub` line means the device's "
        "own last hop reads weak; the hops between it and the hub are not "
        "known. Never say the link to the hub itself is weak, and never say "
        "a `through_hub` line is a route or direct: say the device is "
        "behind that hub. A floor's "
        "line that leaves it ends `elsewhere`: `above`, `below` or `loose` "
        "(an area on no floor). `leaves` counts the hops that leave it, "
        "never a `through_hub` line. `weak` are the weak "
        "ways in, weakest first: `kind` `link` a weak hop, `signal` a last "
        "message that arrived weakly, `tried` one that did not get there. "
        "A `signal` with `box` is a box's word on the signal between it and "
        "the device, like an Overkiz box: no last message, never a route. "
        "A bridge's word like `unreachable` or `issue` is no weak way in: "
        "it cannot tell a lamp switched off at the wall from a lost one. "
        "`probably` says a hop was worked out from who hears whom. "
        "`listen_only` are devices that only listen, like an RTS blind: their "
        "box sends to them and hears nothing back, so no signal from them is "
        "how they work, never a problem. "
        f"{NODE_DESCRIPTION} `home` says a node is where its network reaches "
        "Home Assistant, like a Thread border router. "
        "A Bluetooth network of the whole home with no device matched while "
        "the scanners hear addresses has devices null with "
        "`devices_not_known`: never say there are no Bluetooth devices then. "
        f"{MEASURED_DESCRIPTION} {NETWORKS_DESCRIPTION} A strength is a "
        "hint, never a promise: say 'may drop out', not 'broken'."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            **PLACE_FILTER,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices, lines and weak ways to show "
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
        """Read the home once, and cut out what was asked for."""
        scope = _scope(hass, args)
        if isinstance(scope, str):
            return error(scope)
        floor_id, area_id = scope

        if (connections := await async_read_connections(hass)) is None:
            return error("Spook is not loaded right now.")

        model, reading = connections
        try:
            found = answer(reading, floor=floor_id, area=area_id)
        except GoneError:
            return error("That floor or room is not there any more.")

        data = _data(model, found, args["limit"])

        # Only of the whole home: a room without a Bluetooth device is plain.
        if floor_id is None and area_id is None:
            for network in data["networks"]:
                if network["protocol"] == BLUETOOTH_DOMAIN and not network["devices"]:
                    _no_bluetooth_devices(network, _bluetooth_heard(hass))

        if floor_id is not None:
            data["leaves"] = {
                where: _crossing(model, found[where], where) for where in _ELSEWHERE
            }
        return ToolResult(data=data)

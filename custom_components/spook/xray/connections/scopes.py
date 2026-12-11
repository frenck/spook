"""Spook - Your homie. A floor or a room of the home's Connections: a cut of one reading.

The whole home is read once (`reading.read`). A floor and a room are cuts
of that reading: the devices in them, the lines with an end on one of
them, and the words beside them, of them only.

What a line's far end is differs: a floor says above, below, or on no
floor; a room says which device, in which room. The rule of the lines is
one: `read_lines`.

Ported from what the panel cut itself before it asked the backend: the
recorded cases in `tests/xray/connections/xray_connections_cases.json` hold it to that.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

from ..links.link import (
    KNOWN_THROUGH_HUB,
    STATUS_ISSUE,
    STATUS_ONE_WAY,
    STATUS_REACHED,
    STATUS_UNREACHABLE,
)
from .reading import (
    Reading,
    first_protocol,
    hub_line_key,
    is_protocol,
    is_weak,
    js_key,
    locale_key,
    merged_line,
    node_key,
    older,
    oldest_dated,
    weaker,
)

Away = Callable[[str], dict[str, Any]]


def _end_key(end: dict[str, Any]) -> str:
    # A device elsewhere is a device too: by its ID, wherever it is.
    if end["kind"] in ("device", "away"):
        return end["id"]
    if end["kind"] == "node":
        return end["key"]
    return js_key(end)


def carries_others(line: dict[str, Any]) -> bool:
    """Return whether others lean on a line, not only the device it starts at.

    A start known by its device, here or elsewhere, is that device; one
    without, like the floor above, can be anyone.
    """
    start = line["from"].get("id")
    return any(start is None or device != start for device in line["behind"])


@dataclass(slots=True)
class Lines:
    """The lines with an end on some devices."""

    lines: list[dict[str, Any]]
    nodes: list[dict[str, Any]]
    # The devices here where a network reaches Home Assistant.
    home_ends: list[str]
    # The drawn devices elsewhere at the far end of a hop.
    reached: list[str]
    # The hubs elsewhere a device here is registered behind, no hop to them.
    reached_through_hub: list[str]
    busiest: dict[str, Any] | None
    # The links Home Assistant's devices use, of the networks X-ray draws.
    links: list[dict[str, Any]]


def read_lines(  # noqa: C901, PLR0912
    reading: Reading, here: set[str], away: Away
) -> Lines:
    """Return the lines with an end on these devices.

    Every hop a route takes with an end here, once: many routes cross one
    hop, and they all lean on it. Then the lines to a hub of the whole
    home with an end here. `away` says where a drawn device that is not one
    of these is.
    """
    # pylint: disable=too-many-locals,too-many-branches
    drawn_of = reading.drawn_of

    def end_of(
        device_id: str | None, entry: str, node: str, name: str | None
    ) -> dict[str, Any] | None:
        drawn = drawn_of(device_id)
        if drawn is None:
            # A device the picture does not draw, like a service, is nowhere.
            if device_id is None:
                return {
                    "kind": "node",
                    "key": node_key(entry, node),
                    "name": name or node,
                }
            return None
        if drawn in here:
            return {"kind": "device", "id": drawn}
        return away(drawn)

    def is_away(end: dict[str, Any]) -> bool:
        return end["kind"] not in ("device", "node")

    # Rated and dated like their device: a later Wi-Fi reading wins.
    links = [
        reading.rated(link)
        for link in reading.links["links"]
        if link["uses"] and is_protocol(link["protocol"])
    ]

    lines: dict[str, dict[str, Any]] = {}
    nodes: dict[str, dict[str, Any]] = {}
    reached: dict[str, None] = {}
    for link in links:
        protocol = link["protocol"]
        source = end_of(
            link["from"], link["entry_id"], link["from_node"], link.get("from_name")
        )
        to = end_of(link["to"], link["entry_id"], link["to_node"], link.get("to_name"))
        if source is None or to is None:
            continue
        if source["kind"] != "device" and to["kind"] != "device":
            continue
        if _end_key(source) == _end_key(to):
            continue
        # A proxy here that hears a device elsewhere tells no way there.
        if protocol == "bluetooth" and (is_away(source) or is_away(to)):
            continue
        for end, device_id in ((source, link["from"]), (to, link["to"])):
            drawn = drawn_of(device_id)
            if is_away(end) and drawn:
                reached[drawn] = None
        for end in (source, to):
            if end["kind"] != "node":
                continue
            if (known_node := nodes.get(end["key"])) is not None:
                known_node["protocol"] = first_protocol(
                    known_node["protocol"], protocol
                )
                continue
            nodes[end["key"]] = {
                "key": end["key"],
                "name": end["name"],
                "protocol": protocol,
                # A scanner hears: it is no place Bluetooth reaches home.
                "home": end is to and link["to_home"] and protocol != "bluetooth",
            }

        key = js_key([protocol, _end_key(source), _end_key(to)])
        known = lines.get(key)
        leaning: dict[str, None] = known["behind"] if known else {}
        for device_id in link.get("behind") or []:
            drawn = drawn_of(device_id)
            if drawn is not None:
                leaning[drawn] = None
        lines[key] = merged_line(
            known,
            link,
            {"key": key, "protocol": protocol, "from": source, "to": to},
            leaning,
            backbone=reading.is_backbone(link),
        )

    # A hub's far end is no way out the networks name: kept apart, so where
    # the ways of a floor cross and what carries the most stay the hops'.
    through_hub: dict[str, None] = {}
    for line, far in _hub_lines_here(reading, here, away):
        through_hub.update(dict.fromkeys(far))
        known = lines.get(line["key"])
        lines[line["key"]] = _merged_hub_line(known, line) if known else line

    drawn_lines = [{**line, "behind": list(line["behind"])} for line in lines.values()]

    # Where a network reaches Home Assistant here. A Bluetooth proxy hears.
    home_ends = list(
        dict.fromkeys(
            drawn
            for link in links
            if link["to_home"] and link["protocol"] != "bluetooth"
            if (drawn := drawn_of(link["to"])) is not None and drawn in here
        )
    )

    routed = [line for line in drawn_lines if line["protocol"] != "bluetooth"]

    # A device here that carries the most: its hop on carries every one it
    # takes in, so a line coming in only wins without one going on.
    def out_of_here(line: dict[str, Any]) -> bool:
        return line["from"]["kind"] == "device"

    # The first of the busiest, in the order of the lines.
    busiest = max(
        (
            line
            for line in routed
            if carries_others(line) and line["known_from"] != KNOWN_THROUGH_HUB
        ),
        key=lambda line: (len(line["behind"]), out_of_here(line)),
        default=None,
    )

    return Lines(
        lines=drawn_lines,
        nodes=list(nodes.values()),
        home_ends=home_ends,
        reached=list(reached),
        reached_through_hub=[device for device in through_hub if device not in reached],
        busiest=busiest,
        links=links,
    )


_HUB_LINE_FIELDS = (
    "protocol",
    "strength",
    "strength_by_word",
    "measured",
    "probably",
    "known_from",
    "status",
    "unreachable_by",
    "status_last",
    "backbone",
)


# The network's word on a device, the most telling first: a line that
# carries more than one device says the worst of them.
_STATUS_ORDER = (STATUS_UNREACHABLE, STATUS_ISSUE, STATUS_ONE_WAY, STATUS_REACHED)


def _worse_status(one: str | None, other: str | None) -> str | None:
    """Return the worse of two words on a device, a word over none."""
    said = [status for status in (one, other) if status is not None]
    if not said:
        return None
    return min(
        said,
        # A word this Spook does not know yet ranks with reached.
        key=lambda status: (
            _STATUS_ORDER.index(status)
            if status in _STATUS_ORDER
            else _STATUS_ORDER.index(STATUS_REACHED)
        ),
    )


def _merged_hub_line(known: dict[str, Any], line: dict[str, Any]) -> dict[str, Any]:
    """Return two lines to a hub that a floor draws as one, as one line.

    On a floor every device upstairs is `above`: two devices there behind
    the same hub here are one line. Its devices are both's, it is as weak
    as the weaker and as old as the older, and unreachable when either is.
    The weaker is only a bridge's word when every one that rates it so is:
    a measured weak link among them is a reading. The worse word is only a
    last word, from before Home Assistant lost the bridge, when every one
    that says it so is: one said now is now. Not reached is the bridge's
    word, or a message tried, only when every one not reached says so the
    same way: mixed, nobody here can tell whose it is.
    """
    strength = weaker(known["strength"], line["strength"])
    status = _worse_status(known["status"], line["status"])
    said_by = {
        each["unreachable_by"] for each in (known, line) if each["status"] == status
    }
    return {
        **known,
        "strength": strength,
        "strength_by_word": all(
            each["strength_by_word"]
            for each in (known, line)
            if each["strength"] == strength
        ),
        "measured": older(known["measured"], line["measured"]),
        "status": status,
        "unreachable_by": (
            said_by.pop()
            if status == STATUS_UNREACHABLE and len(said_by) == 1
            else None
        ),
        "status_last": status is not None
        and all(
            each["status_last"] for each in (known, line) if each["status"] == status
        ),
        "behind": {**known["behind"], **line["behind"]},
    }


def _hub_lines_here(
    reading: Reading, here: set[str], away: Away
) -> Iterator[tuple[dict[str, Any], list[str]]]:
    """Yield the lines to a hub with an end on these devices, and their far ends.

    Cut the way a hop is: an end that is not here is where `away` says.
    """
    for hub_line in reading.hub_lines():
        ends = (hub_line["from"], hub_line["to"])
        if not any(device_id in here for device_id in ends):
            continue

        source, to = (
            {"kind": "device", "id": device_id}
            if device_id in here
            else away(device_id)
            for device_id in ends
        )
        key = hub_line_key(hub_line["protocol"], _end_key(source), _end_key(to))
        line = {
            **{field: hub_line[field] for field in _HUB_LINE_FIELDS},
            "key": key,
            "from": source,
            "to": to,
            "behind": dict.fromkeys(hub_line["behind"]),
        }
        yield line, [device_id for device_id in ends if device_id not in here]


def _cut_networks(
    reading: Reading,
    talking: list[dict[str, Any]],
    ids: set[str],
    over: set[str],
) -> list[dict[str, Any]]:
    """Return each network, counted for only these devices."""
    # A part talks over another device's radio, maybe elsewhere: its
    # readings are that device's.
    heard_as = ids | {device["radio"] for device in talking if device["radio"]}

    networks = []
    for summary in reading.networks:
        own = [device for device in talking if device["way"] == summary["protocol"]]
        if not own and summary["protocol"] not in over:
            continue
        ages = [
            age
            for age in summary["ages"]
            if any(device in heard_as for device in age["devices"])
        ]
        networks.append(
            {
                **summary,
                "measured": oldest_dated(ages),
                "devices": len(own),
                "weak": sum(1 for device in own if is_weak(device["strength"])),
                "rated": sum(1 for device in own if device["strength"] is not None),
                # Of these devices only: a number downstairs says nothing of
                # how well a bulb upstairs is heard.
                "heard": any(device["heard"] for device in own),
            }
        )

    return networks


def _cut_weak(
    reading: Reading, ids: set[str], area_of: Callable[[str], str | None]
) -> list[dict[str, Any]]:
    """Return the weak ways in of only these devices."""
    weak = []
    for way in reading.weak:
        if way["device"] in ids:
            weak.append(way)
            continue
        # A hop of a device elsewhere, or of a node without one, is everyone's
        # who leans on it: here it is the first of these that does, going over
        # the one whose hop it is.
        mine = next((device for device in way["leaning"] or [] if device in ids), None)
        if mine is not None:
            weak.append(
                {
                    **way,
                    "device": mine,
                    "name": reading.name_of(mine),
                    "area": area_of(mine),
                    "via": way["via"] if way["via"] is not None else way["name"],
                }
            )

    return weak


def cut(
    reading: Reading,
    ids: set[str],
    area_of: Callable[[str], str | None],
    over: set[str],
) -> dict[str, Any]:
    """Return the Connections of only these devices.

    The words beside a floor or room say what is in it. How old a network's
    oldest reading is: of its sources that touch these devices, here or the
    radios they talk over. None of them, no age. What could not be read
    stays the network's own.
    """
    devices = {
        device_id: device
        for device_id, device in reading.devices.items()
        if device_id in ids
    }
    talking = list(devices.values())
    networks = _cut_networks(reading, talking, ids, over)

    # Not the ones that only listen: their own card says.
    listening = set(reading.listen_only)
    behind: dict[str, int] = {}
    for device in talking:
        if device["way"] == "hub" and device["hub"] and device["id"] not in listening:
            behind[device["hub"]] = behind.get(device["hub"], 0) + 1
    hidden = [
        {**hub, "devices": behind[hub["id"]]}
        for hub in reading.hidden
        if hub["id"] in behind
    ]

    reach_only = [
        {**bridge, "devices": [device for device in bridge["devices"] if device in ids]}
        for bridge in reading.reach_only
    ]
    reach_only = [bridge for bridge in reach_only if bridge["devices"]]

    return {
        "devices": devices,
        "networks": networks,
        "hidden": hidden,
        "reach_only": reach_only,
        "listen_only": [device for device in reading.listen_only if device in ids],
        "weak": _cut_weak(reading, ids, area_of),
    }


def _node_at(link: dict[str, Any], end: str) -> str:
    return f"{link['entry_id']} {link['from_node' if end == 'from' else 'to_node']}"


def _walk(
    start: dict[str, Any],
    following: dict[str, dict[str, Any]],
    walked: set[int],
) -> Iterator[dict[str, Any]]:
    """Yield the hops of a way from where it starts, each once.

    It stops at a hop in `walked`, and adds each it yields: a loop ends it,
    and so does a way walked before.
    """
    hop: dict[str, Any] | None = start
    while hop is not None and id(hop) not in walked:
        walked.add(id(hop))
        yield hop
        hop = following.get(_node_at(hop, "to"))


def read_floor(  # noqa: C901, PLR0915
    reading: Reading, floor_id: str
) -> dict[str, Any] | None:
    """Return one floor through the Connections lens, None for one that is gone."""
    # pylint: disable=too-many-locals
    home = reading.home
    floors = [floor for floor, _areas in home.floors]
    if floor_id not in floors:
        return None
    level = floors.index(floor_id)
    areas = dict(home.floors)[floor_id]

    here = {device for area in areas for device in home.area_devices[area]}
    area_id = {device: area for area in areas for device in home.area_devices[area]}

    # The floors go top down: one before this one is above it.
    on_other_floor: dict[str, str] = {}
    place_of: dict[str, str] = {}
    for index, (other, other_areas) in enumerate(home.floors):
        if other == floor_id:
            continue
        for area in other_areas:
            for device in home.area_devices[area]:
                on_other_floor[device] = other
                place_of[device] = "above" if index < level else "below"

    def elsewhere(device: str) -> str:
        return place_of.get(device, "loose")

    loose_area = {
        device: area for area in home.loose for device in home.area_devices[area]
    }

    found = read_lines(reading, here, lambda device: {"kind": elsewhere(device)})
    drawn_of = reading.drawn_of

    # The devices elsewhere whose way crosses this floor, each by where it
    # comes in: the first device here on its way home. Not for Bluetooth: a
    # proxy hears, it tells no way.
    hops_of: dict[str, list[dict[str, Any]]] = {}
    for link in found.links:
        if link["protocol"] == "bluetooth":
            continue
        for device_id in link.get("behind") or []:
            drawn = drawn_of(device_id)
            if drawn is None or drawn in here:
                continue
            hops_of.setdefault(drawn, []).append(link)

    def entry_on_way(
        start: dict[str, Any],
        following: dict[str, dict[str, Any]],
        walked: set[int],
    ) -> str | None:
        for hop in _walk(start, following, walked):
            to = drawn_of(hop["to"])
            if to is not None and to in here:
                return to
        return None

    def starts_of(
        device: str,
        hops: list[dict[str, Any]],
        following: dict[str, dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Return where the ways of a device start, the first to try first.

        Hops no other of its hops leads to. A device with a twin has a way on
        each network: the first that comes in here. In a loop, every hop is
        led to by another: it still leaves from the device itself, so its own
        hops of a loop come after, own first. A twin can have both.
        """
        reached_nodes = {_node_at(hop, "to") for hop in hops}
        starts = sorted(
            (hop for hop in hops if _node_at(hop, "from") not in reached_nodes),
            key=lambda hop: locale_key(_node_at(hop, "from")),
        )

        on_a_way: set[int] = set()
        for start in starts:
            # Walking a way marks its hops.
            for _hop in _walk(start, following, on_a_way):
                pass

        in_a_loop = sorted(
            (hop for hop in hops if id(hop) not in on_a_way),
            key=lambda hop: (
                drawn_of(hop["from"]) != device,
                locale_key(_node_at(hop, "from")),
            ),
        )
        return starts + in_a_loop

    entry_of: dict[str, str] = {}
    for device, hops in hops_of.items():
        following = {_node_at(hop, "from"): hop for hop in hops}
        # A way that runs into a hop walked before comes in nowhere further:
        # that walk went on from there, and did not come in. Each hop once,
        # however many hops of a loop are tried.
        walked: set[int] = set()
        for start in starts_of(device, hops, following):
            if (entry := entry_on_way(start, following, walked)) is not None:
                entry_of[device] = entry
                break

    def crossing_of(place: str) -> dict[str, Any] | None:
        crossing = [device for device in entry_of if elsewhere(device) == place]
        # A line to a hub leads there too, a Hue Bridge downstairs for the
        # lamps upstairs: the place is drawn for it to end at, and it counts
        # as no way in, its hops are not known.
        there = set(crossing) | {
            device
            for device in (*found.reached, *found.reached_through_hub)
            if elsewhere(device) == place
        }
        if not there:
            return None
        if place == "loose":
            places = [
                area
                for area in home.loose
                if any(device in there for device in home.area_devices[area])
            ]
        else:
            places = [
                floor
                for floor in floors
                if any(on_other_floor.get(device) == floor for device in there)
            ]
        counts: dict[str, int] = {}
        for device in crossing:
            entry = entry_of[device]
            counts[entry] = counts.get(entry, 0) + 1
        through = sorted(
            ({"id": entry, "count": count} for entry, count in counts.items()),
            key=lambda row: (-row["count"], locale_key(reading.name_of(row["id"]))),
        )
        return {
            "places": places,
            "no_room": place == "loose"
            and any(device not in loose_area for device in there),
            "devices": len(crossing),
            "through": through,
        }

    return {
        "lines": found.lines,
        "nodes": found.nodes,
        "home_ends": found.home_ends,
        "busiest": found.busiest,
        "above": crossing_of("above"),
        "below": crossing_of("below"),
        "loose": crossing_of("loose"),
        **cut(
            reading,
            here,
            area_id.get,
            {line["protocol"] for line in found.lines},
        ),
    }


def read_room(reading: Reading, area: str) -> dict[str, Any] | None:
    """Return one room through the Connections lens, None for one that is gone.

    What a line leads to, when not to a device in this room, is the device
    at its far end, with the room it is in: not next door, only where the
    line ends. Those devices come along, marked as not here.
    """
    home = reading.home
    placed = [area for _floor, areas in home.floors for area in areas] + home.loose
    if area not in placed:
        return None

    place_of = {device: each for each in placed for device in home.area_devices[each]}
    own = set(home.area_devices[area])

    found = read_lines(
        reading,
        own,
        lambda device: {"kind": "away", "id": device, "area": place_of.get(device)},
    )

    # Where a network reaches Home Assistant, of every device drawn: here,
    # or at the far end of a line, a line to a hub too.
    drawn = own | set(found.reached) | set(found.reached_through_hub)
    home_ends = list(
        dict.fromkeys(
            end
            for link in found.links
            if link["to_home"] and link["protocol"] != "bluetooth"
            if (end := reading.drawn_of(link["to"])) is not None and end in drawn
        )
    )

    words = cut(
        reading,
        own,
        lambda _device: area,
        {line["protocol"] for line in found.lines},
    )
    # The devices elsewhere in the order of the home, as the picture has them.
    order = {device: index for index, device in enumerate(home.drawn())}
    # A hub a device here is behind comes along too: the line to it names it.
    far = {
        device: reading.devices[device]
        for device in sorted(
            (*found.reached, *found.reached_through_hub),
            key=lambda device: order.get(device, -1),
        )
        if device in reading.devices
    }

    return {
        "lines": found.lines,
        "nodes": found.nodes,
        "home_ends": home_ends,
        "busiest": found.busiest,
        **words,
        "far": far,
    }

"""Spook - Your homie. The Connections of the whole home, read once.

How each device reaches Home Assistant, read from what `spook/xray/links`
answers next to what `spook/xray/overview` answers: the same two answers
the panel reads, so the panel and this read one thing.

Per device: the network it talks over, whether it passes others on, how
strong its own way in is, and whether it sleeps. Per network: how many
devices, how many weak, and how old each source's oldest reading is. The
lines: every hop a device takes in, and for a device no network names a
hop of, one to the hub Home Assistant registers it behind. The weak ways
in, the bridges that only say whether they reach a device.

Only what the networks say. A device nothing is known of is not fine, and
a way worked out from who hears whom is never one a routing table names.

Ported from what the panel read itself before it asked the backend: the
recorded cases in `tests/xray/connections/xray_connections_cases.json` hold it to that.
Plain functions of what they get.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from functools import cmp_to_key
import json
from typing import Any, Final
import unicodedata

from ..links.link import KNOWN_THROUGH_HUB, STATUS_UNREACHABLE

# The networks, the way X-ray names them, in the order it shows them. Not
# `xray_links.link.PROTOCOLS`: that is the order of the readers.
PROTOCOLS: Final = (
    "zigbee",
    "zwave",
    "thread",
    "bluetooth",
    "io_homecontrol",
    "wifi",
    "wired",
)

HUB: Final = "hub"
UNREAD: Final = "unread"

UNKNOWN_WHEN: Final[dict[str, Any]] = {"at": None, "exact": False}

# Integrations whose box says how well each of its devices comes across,
# like an Overkiz box. The box measures; who hears whom it does not say.
_BOX_SOURCES: Final = frozenset({"overkiz"})

# Integrations that are a network themselves: all their devices talk over
# it. MQTT carries more than Zigbee2MQTT, Matter talks Thread and Wi-Fi.
_ONE_NETWORK_INTEGRATIONS: Final = frozenset({"zha", "zwave_js"})
# Wi-Fi and a cable are the home's own network: a device on one is on it.
_ON_THIS_NETWORK: Final = frozenset({"wifi", "wired"})

# Weakest first. `_RANK` in the weak links tool.
_RANK: Final = {"none": 0, "weak": 1}

# Weakest first, for one strength of a hop many routes cross.
_STRENGTH_ORDER: Final = {"none": 0, "weak": 1, "medium": 2, "strong": 3}

# A way in without a reading sits under okay: no reading is never fine, and
# a weak one still says more than none at all.
_WAY_IN_ORDER: Final = {
    "none": 0,
    "weak": 1,
    "unknown": 1.5,
    "medium": 2,
    "strong": 3,
}


def is_protocol(value: object) -> bool:
    """Return whether a network is one X-ray draws."""
    return value in PROTOCOLS


def first_protocol(one: str, other: str) -> str:
    """Return the first of two networks in X-ray's order.

    A node at the end of links of two networks, like a FRITZ! with a client
    on its Wi-Fi and one on its cable, goes under one of them: always the
    same one, whichever link came first.
    """
    return min(one, other, key=PROTOCOLS.index)


def is_box(source: str) -> bool:
    """Return whether an integration is a box that measures for its devices."""
    return source in _BOX_SOURCES


def is_box_signal(signal: dict[str, Any]) -> bool:
    """Return whether a signal is a box's word on the signal to a device."""
    return signal.get("status") is None and is_box(signal["source"])


def is_weak(strength: str | None) -> bool:
    """Return whether a word means messages may not get through.

    Only the words of strength: what a bridge or box says in its own word,
    like a Hue Bridge that cannot reach a lamp, is no strength at all.
    """
    return strength in ("weak", "none")


def locale_key(text: str) -> tuple[str, str, str]:
    """Sort like the panel's `localeCompare`: letter, then accent, then case.

    An accent only decides between names of the same letters, like `É` after
    `E` and before `F`; lower case before upper case comes last.
    """
    folded = text.casefold()
    letters = "".join(
        character
        for character in unicodedata.normalize("NFKD", folded)
        if not unicodedata.combining(character)
    )
    return letters, folded, text.swapcase()


def js_key(value: Any) -> str:
    """Return a value as the panel's `JSON.stringify` writes it: a key both share."""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def node_key(entry: str, node: str) -> str:
    """Return a node by its network and address, as the panel keys it."""
    return js_key([entry, node])


def _parse(at: str) -> datetime | None:
    """Return a moment, None when it is none."""
    try:
        return datetime.fromisoformat(at)
    except ValueError:
        return None


def older(first: dict[str, Any], second: dict[str, Any]) -> dict[str, Any]:
    """Return the older of two ages: what rests on both is as old as that one.

    One nobody knows the age of makes the answer unknown too. Exact only
    when both are. The same rule as `older` in `xray_links/link.py`.
    """
    if first["at"] is None or second["at"] is None:
        return dict(UNKNOWN_WHEN)
    first_at, second_at = _parse(first["at"]), _parse(second["at"])
    if first_at is None or second_at is None:
        return dict(UNKNOWN_WHEN)
    return {
        "at": first["at"] if first_at <= second_at else second["at"],
        "exact": first["exact"] and second["exact"],
    }


def oldest_of(readings: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the oldest age of every reading, None without any."""
    oldest: dict[str, Any] | None = None
    for reading in readings:
        measured = reading["measured"]
        oldest = measured if oldest is None else older(oldest, measured)
    return oldest


def oldest_dated(readings: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the oldest age of the readings that say when, None without any.

    A reading of no known moment, like Mikrotik's Wi-Fi strength, leaves the
    age to the readings that say when. Only when none of them does is the
    age unknown.
    """
    dated = [reading for reading in readings if reading["measured"]["at"] is not None]
    return oldest_of(dated or readings)


def _older_first(one: dict[str, Any], other: dict[str, Any]) -> float:
    """Compare two ages: older first, one nobody knows the age of before all."""
    if one["at"] is None or other["at"] is None:
        return int(other["at"] is None) - int(one["at"] is None)
    one_at, other_at = _parse(one["at"]), _parse(other["at"])
    if one_at is None or other_at is None:
        return 0
    return (one_at - other_at).total_seconds()


def carries(link: dict[str, Any]) -> bool:
    """Return whether a link carries messages: a route, or one tried over."""
    return bool(link["uses"]) or link["known_from"] == "tried"


def pair_of(link: dict[str, Any]) -> str:
    """Return a hop by its network and two nodes, whosever route it is on."""
    return js_key([link["entry_id"], link["from_node"], link["to_node"], link["uses"]])


def weaker(one: str | None, other: str | None) -> str | None:
    """Return the weaker of two words: a reading beats no reading."""
    if one is None or other is None:
        return one if one is not None else other
    return (
        one if _STRENGTH_ORDER.get(one, 0) <= _STRENGTH_ORDER.get(other, 0) else other
    )


def _way_in_reading(readings: list[dict[str, Any]]) -> dict[str, Any]:
    """Return the weakest of a device's ways in."""
    # The first of the weakest.
    return min(
        readings,
        key=lambda reading: _WAY_IN_ORDER.get(reading["strength"] or "unknown", 0),
    )


def _reading_key(reading: dict[str, Any]) -> str:
    """Return a link or a signal the way the weak list keys it."""
    if "from_node" in reading:
        return pair_of(reading)
    return f"signal:{reading['entry_id']}:{reading['node']}"


def _stale_wifi(
    links: list[dict[str, Any]], signals: list[dict[str, Any]], drawn_of: Any
) -> dict[str, dict[str, Any]]:
    """Return the Wi-Fi readings another, later one of the same device replaces.

    Two integrations can say how well one device hears Wi-Fi, like Matter
    from the device and UniFi from its access point. That is one way in,
    heard at two moments: the later one is how it is now. Each stale one,
    by its key, with the reading that replaces it.
    """
    heard: dict[str, list[dict[str, Any]]] = {}
    for link in links:
        own = link.get("route_for") is None or link["route_for"] == link["from_node"]
        if link["uses"] and own and (device_id := drawn_of(link["from"])):
            heard.setdefault(device_id, []).append(link)
    for signal in signals:
        if (device_id := drawn_of(signal["device"])) is not None:
            heard.setdefault(device_id, []).append(signal)

    # Of one moment, the reading measured then wins: the other is that old
    # at least, so maybe older.
    def when(reading: dict[str, Any]) -> tuple[float, bool]:
        at = reading["measured"]["at"]
        parsed = _parse(at) if at is not None else None
        moment = parsed.timestamp() if parsed is not None else float("-inf")
        return (moment, reading["measured"]["exact"] is True)

    stale: dict[str, dict[str, Any]] = {}
    for readings in heard.values():
        wifi = [
            reading
            for reading in readings
            if reading["protocol"] == "wifi" and reading["strength"] is not None
        ]
        if len(wifi) <= 1:
            continue
        # The first of the freshest, in the order of the readings.
        freshest = max(wifi, key=when)
        stale.update(
            (_reading_key(reading), freshest)
            for reading in wifi
            if reading is not freshest
        )
    return stale


def _weak_rank(link: dict[str, Any]) -> tuple[int, int, float, str]:
    return (
        _RANK.get(link["strength"] or "weak", 1),
        # Of the same word, where a try broke first: no number to compare.
        0 if link["known_from"] == "tried" else 1,
        link["value"] if link["value"] is not None else 0,
        link["from_node"],
    )


def merged_line(
    known: dict[str, Any] | None,
    link: dict[str, Any],
    where: dict[str, Any],
    leaning: dict[str, None],
    *,
    backbone: bool,
) -> dict[str, Any]:
    """Return a line with one more reading of the same hop taken in.

    `where` says which line it is: its key, network and ends. The weaker
    reading rates it, the older says how old it is, and it is only probably
    there while every reading of it was worked out from who hears whom.
    """
    strength = (
        weaker(known["strength"], link["strength"]) if known else link["strength"]
    )
    return {
        **where,
        "strength": strength,
        # A hop is rated by what its network measures.
        "strength_by_word": False,
        "measured": (
            older(known["measured"], link["measured"]) if known else link["measured"]
        ),
        "probably": (known["probably"] if known else True)
        and link["known_from"] == "hearing",
        "behind": leaning,
        # How the network knows the hop: by the reading that rates it.
        "known_from": (
            known["known_from"]
            if known and strength == known["strength"]
            else link["known_from"]
        ),
        "status": None,
        "unreachable_by": None,
        "status_last": False,
        "backbone": (known is not None and known["backbone"]) or backbone,
    }


def hub_line_key(protocol: str, source: str, to: str) -> str:
    """Return the key of a line to a hub: never the key of a hop it is not."""
    return js_key([protocol, KNOWN_THROUGH_HUB, source, to])


def rated_like(
    link: dict[str, Any], fresher_wifi: dict[str, dict[str, Any]]
) -> dict[str, Any]:
    """Return a hop rated and dated by the Wi-Fi reading that replaces it.

    The ends stay the table's: only it says which access point. How strong
    and how old is the later reading's, the one the device row goes by.
    """
    if (fresher := fresher_wifi.get(pair_of(link))) is None:
        return link
    return {**link, "strength": fresher["strength"], "measured": fresher["measured"]}


def weakest(links: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return the weak hops, weakest first: a hop on many routes once.

    `_weakest` in the weak links tool.
    """
    found: dict[Any, dict[str, Any]] = {}
    for link in links:
        if not carries(link) or (link["strength"] or "") not in _RANK:
            continue
        # In a network that routes by source, one hop is on the routes of
        # several nodes. Elsewhere every link is its own.
        key: Any = id(link) if link.get("route_for") is None else pair_of(link)
        known = found.get(key)
        if known is None or _weak_rank(link) < _weak_rank(known):
            found[key] = link
    return sorted(found.values(), key=_weak_rank)


@dataclass(slots=True)
class Home:
    """What the picture draws of the overview: one square per physical thing."""

    # Top down, each with its areas.
    floors: list[tuple[str, list[str]]]
    # The areas on no floor, in the order of the user.
    loose: list[str]
    # Per area, its drawn devices.
    area_devices: dict[str, list[str]]
    no_room: list[str]
    names: dict[str, str]
    area_names: dict[str, str]
    floor_names: dict[str, str]

    def drawn(self) -> list[str]:
        """Return every drawn device: in an area on a floor, on none, no room."""
        return [
            *(
                device
                for _floor, areas in self.floors
                for area in areas
                for device in self.area_devices[area]
            ),
            *(device for area in self.loose for device in self.area_devices[area]),
            *self.no_room,
        ]

    def area_of(self) -> dict[str, str]:
        """Return where each drawn device is: the area it is in."""
        areas: dict[str, str] = {}
        for _floor, on_floor in self.floors:
            for area in on_floor:
                for device in self.area_devices[area]:
                    areas[device] = area
        for area in self.loose:
            for device in self.area_devices[area]:
                areas[device] = area
        return areas


def read_home(overview: dict[str, Any]) -> Home:
    """Return what the picture draws: services and a twin's other half are not.

    `readHome` in the panel, the part Connections needs.
    """
    drawn_ids = {
        device["id"]
        for device in overview["devices"]
        if device["kind"] != "service" and device["twin_of"] is None
    }
    area_devices = {
        area["id"]: [device for device in area["devices"] if device in drawn_ids]
        for area in overview["areas"]
    }
    floor_ids = {floor["id"] for floor in overview["floors"]}
    return Home(
        floors=[
            (
                floor["id"],
                [area for area in floor["areas"] if area in area_devices],
            )
            for floor in overview["floors"]
        ],
        loose=[
            area["id"]
            for area in overview["areas"]
            if area["floor"] is None or area["floor"] not in floor_ids
        ],
        area_devices=area_devices,
        no_room=[device for device in overview["no_room"] if device in drawn_ids],
        names={device["id"]: device["name"] for device in overview["devices"]},
        area_names={area["id"]: area["name"] for area in overview["areas"]},
        floor_names={floor["id"]: floor["name"] for floor in overview["floors"]},
    )


@dataclass(slots=True)
class Reading:  # pylint: disable=too-many-instance-attributes
    """The Connections of the whole home: what every view is a cut of."""

    home: Home
    # Every drawn device, by ID, in the order of the home.
    devices: dict[str, dict[str, Any]]
    # Every hop a drawn device takes in, then a line to its hub for each
    # device no network names a hop of. One per hop.
    lines: list[dict[str, Any]]
    # The nodes without a device a line ends at, like a Thread border router.
    nodes: list[dict[str, Any]]
    # The drawn devices where a network reaches Home Assistant.
    home_ends: list[str]
    # Per network with a device or a source, its `ages` per source too.
    networks: list[dict[str, Any]]
    # Hubs whose network X-ray cannot read, by name.
    hidden: list[dict[str, Any]]
    reach_only: list[dict[str, Any]]
    listen_only: list[str]
    # Weakest first.
    weak: list[dict[str, Any]]
    oldest: dict[str, Any] | None
    nothing: bool
    # The overview's rows and the links it was read from, for the cuts.
    rows: dict[str, dict[str, Any]] = field(repr=False)
    links: dict[str, Any] = field(repr=False)
    # Per network by its entry, the drawn devices that pass others on in it.
    passes_on_in: set[tuple[str, str]] = field(repr=False, default_factory=set)
    # A Wi-Fi reading a later one of the same device replaces, by its key.
    fresher_wifi: dict[str, dict[str, Any]] = field(repr=False, default_factory=dict)

    def rated(self, link: dict[str, Any]) -> dict[str, Any]:
        """Return a hop rated and dated like its device: see `rated_like`."""
        return rated_like(link, self.fresher_wifi)

    def is_backbone(self, link: dict[str, Any]) -> bool:
        """Return whether a hop is of the backbone: its start passes others on.

        By entry: an entry is one network. Bluetooth has none: a proxy hears.
        """
        source = self.drawn_of(link["from"])
        return (
            link["protocol"] != "bluetooth"
            and source is not None
            and (link["entry_id"], source) in self.passes_on_in
        )

    @property
    def backbones(self) -> list[dict[str, Any]]:
        """Return the ways in of the devices that pass others on, one per hop."""
        return [line for line in self.lines if line["backbone"]]

    def hub_lines(self) -> list[dict[str, Any]]:
        """Return the lines to a hub: of the devices no network names a hop of."""
        return [line for line in self.lines if line["known_from"] == KNOWN_THROUGH_HUB]

    def drawn_of(self, device_id: str | None) -> str | None:
        """Return the drawn device a device of an answer is: itself, or its twin."""
        if device_id is None:
            return None
        row = self.rows.get(device_id)
        drawn = (row["twin_of"] if row else None) or device_id
        return drawn if drawn in self.devices else None

    def name_of(self, device_id: str) -> str:
        """Return a device's name, its ID when the overview has no row of it."""
        row = self.rows.get(device_id)
        return row["name"] if row else device_id


def read(  # noqa: C901, PLR0912, PLR0915
    overview: dict[str, Any], answer: dict[str, Any]
) -> Reading:
    """Return what the Connections lens knows of the whole home."""
    # pylint: disable=too-many-locals,too-many-branches,too-many-statements
    home = read_home(overview)
    rows = {device["id"]: device for device in overview["devices"]}

    # The hub a thing hangs on: its own, or one of its twins'. A Matter bulb
    # that is a Hue bulb too hangs on the Hue Bridge.
    hub_of: dict[str, str] = {}
    for device in overview["devices"]:
        thing = device["twin_of"] or device["id"]
        if device.get("hub") and (thing not in hub_of or device["twin_of"] is None):
            hub_of[thing] = device["hub"]

    drawn = home.drawn()
    drawn_ids = set(drawn)
    areas = home.area_of()

    def drawn_of(device_id: str | None) -> str | None:
        if device_id is None:
            return None
        row = rows.get(device_id)
        drawn_id = (row["twin_of"] if row else None) or device_id
        return drawn_id if drawn_id in drawn_ids else None

    def thing_of(device_id: str) -> str:
        row = rows.get(device_id)
        return (row["twin_of"] if row else None) or device_id

    def hub_of_whole(device_id: str) -> str | None:
        """Return the hub of the device a part is in, all the way up."""
        seen: set[str] = set()
        whole = rows[device_id].get("part_of")
        while whole and whole not in seen:
            seen.add(whole)
            if (hub := hub_of.get(thing_of(whole))) is not None:
                return hub
            whole = rows[whole].get("part_of") if whole in rows else None
        return None

    # A part without a hub of its own hangs on the hub of the device it is
    # in, like a socket of a double socket on the hub that device talks to.
    for device in overview["devices"]:
        thing = thing_of(device["id"])
        if thing not in hub_of and (hub := hub_of_whole(device["id"])) is not None:
            hub_of[thing] = hub

    def name_of(device_id: str) -> str:
        row = rows.get(device_id)
        return row["name"] if row else device_id

    links = [link for link in answer["links"] if is_protocol(link["protocol"])]
    signals = [
        signal for signal in answer["signals"] if is_protocol(signal["protocol"])
    ]

    # Who passes others on: the nearer end of a route another node takes.
    # Per network too: a Bluetooth proxy that is a Zigbee leaf carries no
    # Zigbee backbone, and one on the Wi-Fi passes on Bluetooth, not Wi-Fi.
    passes_on_over: dict[str, set[str]] = {}
    passes_on_in: set[tuple[str, str]] = set()
    for link in links:
        to = drawn_of(link["to"])
        if link["uses"] and to is not None and to != drawn_of(link["from"]):
            passes_on_over.setdefault(to, set()).add(link["protocol"])
            # By entry, not protocol: an entry is one network, and an access
            # point passes its clients on over Wi-Fi but hangs on a cable.
            passes_on_in.add((link["entry_id"], to))

    # Per device, everything that says how it reaches Home Assistant.
    own_ways: dict[str, list[dict[str, Any]]] = {}
    # The hops other routes name from a device: its way in, for a repeater
    # with no route of its own.
    on_routes_of_others: dict[str, list[dict[str, Any]]] = {}
    tries: dict[str, list[dict[str, Any]]] = {}
    mentioned: dict[str, list[str]] = {}
    # The networks a device says something on itself: a link from it, or a
    # signal of it. A link to it is what another one says.
    speaks: dict[str, set[str]] = {}
    # Who sleeps, whatever the link says it with: a Thread child whose
    # parent has no device only has a link that hears it.
    sleepers: set[str] = set()

    def mention(device_id: str | None, protocol: str) -> None:
        if device_id is None:
            return
        protocols = mentioned.setdefault(device_id, [])
        if protocol not in protocols:
            protocols.append(protocol)

    for link in links:
        source = drawn_of(link["from"])
        mention(source, link["protocol"])
        mention(drawn_of(link["to"]), link["protocol"])
        if source is None:
            continue

        speaks.setdefault(source, set()).add(link["protocol"])
        # A hop of another node's own route says nothing of this one's way in.
        own = link.get("route_for") is None or link["route_for"] == link["from_node"]
        if link["sleeps"] and own:
            sleepers.add(source)
        if link["uses"] and own:
            own_ways.setdefault(source, []).append(link)
        elif link["uses"]:
            on_routes_of_others.setdefault(source, []).append(link)
        elif link["known_from"] == "tried" and own:
            tries.setdefault(source, []).append(link)

    # A repeater no network gives a route of its own still has a known way
    # in: the hops the routes through it name from it. The same that gives
    # it no line to a hub: a hop a network names always wins.
    for source, hops in on_routes_of_others.items():
        if source not in own_ways:
            own_ways[source] = list({pair_of(hop): hop for hop in hops}.values())

    signals_of: dict[str, list[dict[str, Any]]] = {}
    for signal in signals:
        device_id = drawn_of(signal["device"])
        mention(device_id, signal["protocol"])
        if device_id is not None:
            signals_of.setdefault(device_id, []).append(signal)
            speaks.setdefault(device_id, set()).add(signal["protocol"])

    # The network of each integration read, for a device nothing else names.
    protocol_of_integration: dict[str, str] = {}
    for source in answer["sources"]:
        if (
            is_protocol(source["protocol"])
            and source["integration"] in _ONE_NETWORK_INTEGRATIONS
        ):
            protocol_of_integration[source["integration"]] = source["protocol"]

    def protocol_of(device_id: str) -> str | None:
        ways = own_ways.get(device_id, [])
        said = [
            protocol
            for protocol in (
                *(link["protocol"] for link in ways),
                *(link["protocol"] for link in tries.get(device_id, [])),
                *mentioned.get(device_id, []),
            )
            if is_protocol(protocol)
        ]
        if said:
            # The network of its own way in first, in the order of the networks.
            if ways:
                return said[0]
            return next(protocol for protocol in PROTOCOLS if protocol in said)
        row = rows.get(device_id)
        integration = row["integration"] if row else None
        return protocol_of_integration.get(integration) if integration else None

    titles = {source["entry_id"]: source["title"] for source in answer["sources"]}

    def title_of(entry: str) -> str:
        return titles.get(entry, "")

    def says_of(readings: list[dict[str, Any]]) -> dict[str, Any] | None:
        said = next(
            (signal for signal in readings if signal.get("status") is not None),
            None,
        )
        if said is None or not said["status"]:
            return None
        return {
            "status": said["status"],
            "by": title_of(said["entry_id"]),
            # A box never says when, so that says nothing of hearing it now.
            "last": said["measured"]["at"] is None and not is_box(said["source"]),
        }

    def says_something(device_id: str) -> bool:
        return (
            device_id in own_ways
            or device_id in tries
            or device_id in signals_of
            or device_id in mentioned
        )

    def radio_of(device_id: str) -> str:
        """Return the device whose radio it talks over: itself, or for a part."""
        seen: set[str] = set()
        current = device_id
        while not says_something(current) and current not in seen:
            seen.add(current)
            row = rows.get(current)
            part_of = row.get("part_of") if row else None
            if not part_of:
                return device_id
            current = drawn_of(part_of) or part_of
        return current if says_something(current) else device_id

    stale = _stale_wifi(links, signals, drawn_of)

    # How Home Assistant reaches a device on its own, per drawn device: one
    # twin reached without a cloud service is a way without one.
    reached: dict[str, set[str]] = {}
    for device_id, how in answer.get("reached_over", {}).items():
        if (drawn_id := drawn_of(device_id)) is not None:
            reached.setdefault(drawn_id, set()).add(how)
    # Something says it has an address on this network, any twin of it.
    addressed = {
        drawn_id
        for device_id in answer.get("on_network", [])
        if (drawn_id := drawn_of(device_id)) is not None
    }

    # Clients of an access point or switch Home Assistant has no device for:
    # only a count, never who.
    # They leave no link, and their access point passes them on all the
    # same: one with only such clients passes on over its Wi-Fi too.
    without_device: dict[str, int] = {}
    for unnamed in answer.get("unnamed", []):
        if (drawn_id := drawn_of(unnamed["device"])) is not None:
            without_device[drawn_id] = (
                without_device.get(drawn_id, 0) + unnamed["count"]
            )
            if is_protocol(unnamed["protocol"]):
                passes_on_over.setdefault(drawn_id, set()).add(unnamed["protocol"])

    def reached_over(device_id: str) -> str | None:
        how = reached.get(device_id, set())
        if "local" in how:
            return "local"
        return "cloud" if "cloud" in how else None

    def on_network(device_id: str, radio: str, way: str) -> bool | None:
        # On Wi-Fi or a cable of this network is on it. A part goes the way
        # of the device it is in. Nothing said is no answer, never false.
        if (radio == device_id and way in _ON_THIS_NETWORK) or device_id in addressed:
            return True
        return None

    # Where a network ends at Home Assistant: a coordinator, a controller,
    # and which networks end there. Only there does a device behind it talk
    # over the same network. Not Bluetooth: a proxy hears, it ends nothing.
    networks_ending_at: dict[str, set[str]] = {}
    for link in links:
        if (
            link["to_home"]
            and link["protocol"] != "bluetooth"
            and (end := drawn_of(link["to"]))
        ):
            networks_ending_at.setdefault(end, set()).add(link["protocol"])

    def handed_on(hub_id: str) -> str | None:
        """Return the network a device behind this hub talks over, if known.

        A hub can be on one network and end another, like a Zigbee device
        that is a Z-Wave controller: what hangs off it is on the one that
        ends there. Two others end there, and nobody knows which.
        """
        ending = networks_ending_at.get(hub_id)
        if not ending:
            return None

        # Its own network from what it says itself, never from the networks
        # that end at it: those all name it.
        own = speaks.get(hub_id)
        if own is None:
            row = rows.get(hub_id)
            integration = row["integration"] if row else None
            by_integration = protocol_of_integration.get(integration or "")
            own = {by_integration} if by_integration else set()

        own_ending = own & ending
        if len(own_ending) == 1:
            return next(iter(own_ending))

        if not own_ending and len(ending) == 1:
            return next(iter(ending))

        return None

    # One hop is measured on every route that crosses it: the weakest of
    # those readings is how the hop is, also for the device it starts at.
    # The line of the hop is drawn at that reading too.
    weakest_of_hop: dict[str, dict[str, Any]] = {}
    for link in links:
        if not link["uses"]:
            continue
        known = weakest_of_hop.get(pair_of(link))
        if (
            known is None
            or weaker(known["strength"], link["strength"]) != known["strength"]
        ):
            weakest_of_hop[pair_of(link)] = link

    devices: dict[str, dict[str, Any]] = {}
    for device_id in drawn:
        radio = radio_of(device_id)
        protocol = protocol_of(radio)
        ways = own_ways.get(radio, [])
        # Next to its own readings, not instead: how old a way is rests on all.
        weaker_on_a_route = [
            weakest_here
            for link in ways
            if (weakest_here := weakest_of_hop[pair_of(link)]) is not link
        ]
        # A try that did not get there counts, unless the same node of the
        # same network got there after all, on a route of its own: a hop on
        # the route of another is no message of its own that arrived.
        arrived = {
            node_key(link["entry_id"], link["from_node"])
            for link in ways
            if link.get("route_for") in (None, link["from_node"])
        }
        tried = [
            link
            for link in tries.get(radio, [])
            if node_key(link["entry_id"], link["from_node"]) not in arrived
        ]
        # A signal of a node with a route says no more than the route, nor
        # does one of a twin on a network the device has a route on. Wi-Fi
        # heard twice is one way in at two moments: `_stale_wifi` says.
        routed_over = {link["protocol"] for link in ways} - {"wifi"}
        alone = [
            signal
            for signal in signals_of.get(radio, [])
            if node_key(signal["entry_id"], signal["node"]) not in arrived
            and signal["protocol"] not in routed_over
        ]
        readings = [
            reading
            for reading in (*ways, *weaker_on_a_route, *tried, *alone)
            if _reading_key(reading) not in stale
        ]

        strength: str | None = None
        strength_source: str | None = None
        strength_by_word = False
        measured: dict[str, Any] | None = None
        # A try that did not get there is none, whatever its hops say.
        if tried:
            strength = "none"
            strength_source = tried[0]["source"]
            measured = oldest_of(tried if not ways else readings)
        elif readings:
            weakest_reading = _way_in_reading(readings)
            strength = weakest_reading["strength"]
            if strength is not None:
                strength_source = weakest_reading["source"]
                # A bridge's word on the device, like a Hue Bridge's one
                # way, rates it without measuring anything: no reading.
                strength_by_word = weakest_reading.get("status") is not None
            measured = oldest_of(readings)

        way = protocol or UNREAD
        hub: str | None = None
        hub_row = hub_of.get(device_id)
        if protocol is None and hub_row:
            hub_id = drawn_of(hub_row) or hub_row
            hub_protocol = handed_on(hub_id)
            if hub_protocol:
                # Its hub is where a network read ends, which says nothing of it.
                way = hub_protocol
            elif hub_id != device_id:
                way = HUB
                hub = hub_id

        devices[device_id] = {
            "id": device_id,
            "way": way,
            "radio": None if radio == device_id else radio,
            "hub": hub,
            # One fact, two shapes: `passes_on` is whether the list has any.
            "passes_on": bool(passes_on_over.get(device_id)),
            "passes_on_over": sorted(
                passes_on_over.get(device_id, ()), key=PROTOCOLS.index
            ),
            "strength": strength,
            "strength_source": strength_source,
            "measured": measured,
            "strength_by_word": strength_by_word,
            "tried": bool(tried),
            "sleeps": radio in sleepers,
            "says": says_of(alone),
            "reached_over": reached_over(device_id),
            "on_network": on_network(device_id, radio, way),
            "clients_without_device": without_device.get(device_id, 0),
            # Only by the network it is drawn on: a Bluetooth number says
            # nothing of how well Zigbee hears it.
            "heard": any(
                reading["protocol"] == way
                and ("status" not in reading or reading["status"] is None)
                for reading in readings
            ),
        }

    # Every hop a drawn device takes in, one line per hop at the weakest
    # reading of it: its own way in, and the hops of the backbone, the ways
    # in of the devices that pass others on. Bluetooth has no backbone: only
    # the proxy Home Assistant uses for a device. A hop may end at a node
    # without a device, like a Thread border router.
    hops: dict[str, dict[str, Any]] = {}
    nodes: dict[str, dict[str, Any]] = {}
    for link in links:
        source = drawn_of(link["from"])
        to = drawn_of(link["to"])
        if not link["uses"] or source is None:
            continue
        own = link.get("route_for") is None or link["route_for"] == link["from_node"]
        backbone = (
            link["protocol"] != "bluetooth"
            and (link["entry_id"], source) in passes_on_in
        )
        if (
            source == to
            or not (own or backbone)
            # A device the picture does not draw, like a service: no end.
            or (to is None and link["to"] is not None)
        ):
            continue

        node: str | None = None
        if to is None:
            node = node_key(link["entry_id"], link["to_node"])
            known_node = nodes.get(node)
            nodes[node] = {
                "key": node,
                "protocol": (
                    first_protocol(known_node["protocol"], link["protocol"])
                    if known_node
                    else link["protocol"]
                ),
                "name": link.get("to_name") or link["to_node"],
                # A Bluetooth scanner hears: it is no place a network ends.
                "home": bool(known_node and known_node["home"])
                or (link["to_home"] and link["protocol"] != "bluetooth"),
            }

        key = js_key([link["protocol"], source, to if to is not None else node])
        known = hops.get(key)
        leaning: dict[str, None] = known["behind"] if known else {}
        for each in link.get("behind") or []:
            if (drawn_id := drawn_of(each)) is not None:
                leaning[drawn_id] = None
        hops[key] = merged_line(
            known,
            # Rated and dated like the device: a later Wi-Fi reading wins.
            rated_like(link, stale),
            {
                "key": key,
                "protocol": link["protocol"],
                "from": source,
                "to": to,
                "node": node,
            },
            leaning,
            backbone=backbone,
        )

    hub_lines = _hub_lines(devices, hub_of, own_ways, list(hops.values()), drawn_of)

    networks: list[dict[str, Any]] = []
    # The oldest reading of each network that says when. One that never
    # does, like a box's own word, is left out, not counted as the oldest.
    dated_oldest: dict[str, dict[str, Any]] = {}
    for protocol in PROTOCOLS:
        talking = [device for device in devices.values() if device["way"] == protocol]
        sources = [
            source for source in answer["sources"] if source["protocol"] == protocol
        ]
        if not talking and not sources:
            continue
        readings = [
            *(link for link in links if link["protocol"] == protocol and carries(link)),
            *(signal for signal in signals if signal["protocol"] == protocol),
        ]
        measured = oldest_dated(readings)
        if measured is not None and measured["at"] is not None:
            dated_oldest[protocol] = measured
        by_source: dict[str, list[dict[str, Any]]] = {}
        for reading in readings:
            by_source.setdefault(reading["entry_id"], []).append(reading)
        ages = [
            {
                "measured": oldest_dated(own),
                "devices": list(
                    dict.fromkeys(
                        drawn_id
                        for reading in own
                        for each in (
                            [reading["device"]]
                            if "device" in reading
                            else [reading["from"], reading["to"]]
                        )
                        if (drawn_id := drawn_of(each)) is not None
                    )
                ),
            }
            for own in by_source.values()
        ]
        networks.append(
            {
                "protocol": protocol,
                "devices": len(talking),
                "weak": sum(1 for device in talking if is_weak(device["strength"])),
                "rated": sum(1 for device in talking if device["strength"] is not None),
                "measured": measured,
                "ages": ages,
                "problems": [
                    source for source in sources if source["problem"] is not None
                ],
                # Bluetooth only says which scanner hears a device.
                "routes": protocol != "bluetooth"
                and any(
                    link["protocol"] == protocol and carries(link) for link in links
                ),
                # Only a bridge's word on a signal says nothing of how well.
                "heard": any(
                    "status" not in reading or reading["status"] is None
                    for reading in readings
                ),
            }
        )

    listen_only = list(
        dict.fromkeys(
            drawn_id
            for source in answer["sources"]
            for each in source["listen_only"]
            if (drawn_id := drawn_of(each)) is not None
        )
    )

    # An RTS blind hangs on its box too, but nothing about it is hidden: it
    # only listens, and its own card says so.
    listening = set(listen_only)
    behind: dict[str, int] = {}
    for device in devices.values():
        if device["way"] == HUB and device["hub"] and device["id"] not in listening:
            behind[device["hub"]] = behind.get(device["hub"], 0) + 1
    hidden = sorted(
        (
            {"id": hub_id, "name": name_of(hub_id), "devices": count}
            for hub_id, count in behind.items()
        ),
        key=lambda hub_row: locale_key(hub_row["name"]),
    )

    nothing = not links and not signals

    # A box that cannot reach one device still says how well for the others:
    # it is no bridge that only says whether.
    reached_by: dict[str, list[str]] = {}
    for signal in signals:
        device_id = drawn_of(signal["device"])
        if (
            signal.get("status") is not None
            and not is_box(signal["source"])
            and device_id is not None
        ):
            reached = reached_by.setdefault(signal["entry_id"], [])
            if device_id not in reached:
                reached.append(device_id)
    reach_only = sorted(
        (
            {"entry_id": entry, "title": title_of(entry), "devices": reached}
            for entry, reached in reached_by.items()
        ),
        key=lambda bridge: locale_key(bridge["title"]),
    )

    # The first of the oldest, in the order of the networks.
    oldest: dict[str, Any] | None = None
    if dated_oldest:
        protocol, measured = min(
            dated_oldest.items(),
            key=cmp_to_key(lambda one, other: _older_first(one[1], other[1])),
        )
        # At least, when any network only says at least: that one may be older.
        if any(each["exact"] is False for each in dated_oldest.values()):
            measured = {**measured, "exact": False}
        oldest = {"protocol": protocol, "measured": measured}

    return Reading(
        home=home,
        devices=devices,
        lines=[
            *({**hop, "behind": list(hop["behind"])} for hop in hops.values()),
            *hub_lines,
        ],
        # A Bluetooth proxy hears: it is no place a network ends, on a page.
        # Nor is the end of a hop only tried: no message got there.
        home_ends=list(
            dict.fromkeys(
                end
                for link in links
                if link["to_home"]
                and link["protocol"] != "bluetooth"
                and link["known_from"] != "tried"
                if (end := drawn_of(link["to"])) is not None
            )
        ),
        nodes=list(nodes.values()),
        networks=networks,
        hidden=hidden,
        reach_only=reach_only,
        listen_only=listen_only,
        weak=_weak_ways(
            links,
            signals,
            routed_over={
                (device_id, link["protocol"])
                for device_id, ways in own_ways.items()
                for link in ways
                if link["protocol"] != "wifi"
            },
            drawn_of=drawn_of,
            name_of=name_of,
            areas=areas,
            title_of=title_of,
            stale=stale,
        ),
        oldest=oldest,
        nothing=nothing,
        rows=rows,
        links=answer,
        passes_on_in=passes_on_in,
        fresher_wifi=stale,
    )


def _hub_lines(
    devices: dict[str, dict[str, Any]],
    hub_of: dict[str, str],
    own_ways: dict[str, list[dict[str, Any]]],
    hops: list[dict[str, Any]],
    drawn_of: Any,
) -> list[dict[str, Any]]:
    """Return a line to its hub for every drawn device no network names a hop of.

    The hub is the one Home Assistant registers the device behind, its own
    or a twin's. The hops in between are not known: a hop a network names
    always wins, so a twin with a way in of its own gets no line to a hub,
    nor does a repeater whose hop is only known from the routes of others.

    How strong a line to a hub is, only what says so of all of the way: a
    box's word on the device, or a weak reading on it. A strong last hop
    says nothing of the hops before it, a weak one is weak all the same.
    Whether the hub reaches it at all, the network's own word: the bridge's,
    or `unreachable` for a message that was tried and did not arrive.
    """
    starts = {hop["from"] for hop in hops}
    lines: dict[str, dict[str, Any]] = {}
    for device_id, device in devices.items():
        # A part talks over another device's radio: that one's way is its own.
        if device["radio"] is not None or device_id in own_ways or device_id in starts:
            continue
        if (hub_row := hub_of.get(device_id)) is None:
            continue
        # A hub the picture does not draw, like a service, is no end.
        hub_id = drawn_of(hub_row)
        if hub_id is None or hub_id == device_id:
            continue

        strength = device["strength"]
        if not (is_weak(strength) or is_box(device["strength_source"] or "")):
            strength = None
        status = device["says"]["status"] if device["says"] else None
        if device["tried"]:
            status = STATUS_UNREACHABLE
        way = device["way"]
        key = hub_line_key(way, device_id, hub_id)
        lines[key] = {
            "key": key,
            "protocol": way,
            "from": device_id,
            "to": hub_id,
            "node": None,
            "strength": strength,
            "strength_by_word": strength is not None and device["strength_by_word"],
            "measured": (
                device["measured"]
                if device["measured"] is not None
                and (strength is not None or status is not None)
                else dict(UNKNOWN_WHEN)
            ),
            "probably": False,
            "behind": [device_id],
            "known_from": KNOWN_THROUGH_HUB,
            "status": status,
            # Who says it is not reached: a message tried that did not get
            # there, or the bridge's own word on the device.
            "unreachable_by": (
                "tried"
                if device["tried"]
                else "bridge"
                if status == STATUS_UNREACHABLE
                else None
            ),
            # The bridge's last word, from before Home Assistant lost it:
            # never a message tried on the device's own radio.
            "status_last": (
                not device["tried"]
                and device["says"] is not None
                and device["says"]["last"]
            ),
            "backbone": False,
        }

    _carry_behind(list(lines.values()), hops)
    return list(lines.values())


def _carry_behind(lines: list[dict[str, Any]], hops: list[dict[str, Any]]) -> None:
    """Add to each line to a hub the devices that hang on its start.

    A device that is a hub itself carries the ones behind it on its own
    line to its hub: each once, however the hubs hang on each other. Behind
    it is every device with a line to it, a hop a network names as much as
    a line to a hub, and so on down.
    """
    hanging: dict[str, list[str]] = {}
    for line in (*lines, *hops):
        if line["to"] is not None:
            hanging.setdefault(line["to"], []).append(line["from"])

    for line in lines:
        seen = set(line["behind"])
        waiting = list(hanging.get(line["from"], []))
        while waiting:
            device_id = waiting.pop(0)
            if device_id in seen:
                continue
            seen.add(device_id)
            line["behind"].append(device_id)
            waiting.extend(hanging.get(device_id, []))


def _to_name(link: dict[str, Any], drawn_of: Any, name_of: Any) -> str | None:
    """Return the name of a hop's nearer end: its device, or the network's own."""
    to = drawn_of(link["to"])
    if to is not None:
        return name_of(to)
    return link.get("to_name")


def _weak_ways(  # noqa: C901, PLR0913
    links: list[dict[str, Any]],
    signals: list[dict[str, Any]],
    *,
    drawn_of: Any,
    name_of: Any,
    areas: dict[str, str],
    title_of: Any,
    stale: dict[str, dict[str, Any]],
    routed_over: set[tuple[str, str]],
) -> list[dict[str, Any]]:
    """Return the weak ways in, weakest first.

    A weak hop once, for the device whose hop it is; a try that did not get
    there for the device it was for; a signal that arrived weak, for a
    network that says no more. Never a Wi-Fi reading a later one replaces.
    """
    # pylint: disable=too-many-arguments,too-many-positional-arguments,too-many-locals
    ways: list[tuple[int, dict[str, Any]]] = []

    # The device each node starts its hops at, per network: once, not per hop.
    device_of_node: dict[str, str | None] = {}
    for link in links:
        device_of_node.setdefault(
            node_key(link["entry_id"], link["from_node"]), link["from"]
        )

    def owner_of(link: dict[str, Any]) -> str | None:
        if link.get("route_for") is None:
            return drawn_of(link["from"])
        return drawn_of(
            device_of_node.get(node_key(link["entry_id"], link["route_for"]))
        )

    # By network and node, not by device: a twin's other half that got
    # there says nothing of this one.
    def owner_node_of(link: dict[str, Any]) -> str:
        return node_key(link["entry_id"], link.get("route_for") or link["from_node"])

    arrived = {owner_node_of(link) for link in links if link["uses"]}
    tried_of: dict[str, list[dict[str, Any]]] = {}
    broke_at: dict[str, str | None] = {}
    for link in links:
        if link["known_from"] != "tried":
            continue
        owner = owner_of(link)
        if owner is None or owner_node_of(link) in arrived:
            continue
        tried_of.setdefault(owner, []).append(link)
        at = (
            (_to_name(link, drawn_of, name_of) or link["to_node"])
            if link["strength"] == "none"
            else None
        )
        known_at = broke_at.get(owner)
        broke_at[owner] = known_at if known_at is not None else at

    for link in weakest(links):
        if link["known_from"] == "tried" or pair_of(link) in stale:
            continue
        source = drawn_of(link["from"])
        via: str | None = None
        leaning = list(
            dict.fromkeys(
                drawn_id
                for each in link.get("behind") or []
                if (drawn_id := drawn_of(each)) is not None
            )
        )
        if source is None:
            # A node without a device, like a repeater Home Assistant does
            # not know: the row goes to the first device whose way crosses it.
            if not leaning:
                continue
            source = leaning[0]
            via = link.get("from_name") or link["from_node"]
        ways.append(
            (
                _RANK.get(link["strength"] or "weak", 1),
                {
                    "key": pair_of(link),
                    "protocol": link["protocol"],
                    "device": source,
                    "name": name_of(source),
                    "area": areas.get(source),
                    "to": _to_name(link, drawn_of, name_of),
                    "to_home": link["to_home"],
                    "via": via,
                    "leaning": leaning,
                    "strength": link["strength"],
                    "measured": link["measured"],
                    "kind": "link",
                    "broke_at": None,
                    "status": None,
                    "box": False,
                },
            )
        )

    for device_id, at in broke_at.items():
        tried = tried_of[device_id]
        ways.append(
            (
                -1,
                {
                    "key": f"tried:{device_id}",
                    "protocol": tried[0]["protocol"],
                    "device": device_id,
                    "name": name_of(device_id),
                    "area": areas.get(device_id),
                    "to": None,
                    "to_home": False,
                    "via": None,
                    "leaning": None,
                    "strength": "none",
                    "measured": oldest_of(tried) or dict(UNKNOWN_WHEN),
                    "kind": "tried",
                    "broke_at": at,
                    "status": None,
                    "box": False,
                },
            )
        )

    # Weakest first, by the number too, as the tool for AI agents does.
    weak_signals = sorted(
        (signal for signal in signals if is_weak(signal["strength"])),
        key=lambda signal: (
            _RANK.get(signal["strength"] or "weak", 1),
            signal["value"] if signal["value"] is not None else 0,
            locale_key(signal["node"]),
        ),
    )
    # A signal of a node with its own route says no more than the route.
    routed = {
        node_key(link["entry_id"], link["from_node"])
        for link in links
        if link["uses"]
        and (link.get("route_for") is None or link["route_for"] == link["from_node"])
    }
    for signal in weak_signals:
        device_id = drawn_of(signal["device"])
        if (
            device_id is None
            or node_key(signal["entry_id"], signal["node"]) in routed
            or (device_id, signal["protocol"]) in routed_over
            or _reading_key(signal) in stale
        ):
            continue
        status = signal.get("status")
        box = is_box_signal(signal)
        ways.append(
            (
                _RANK.get(signal["strength"] or "weak", 1),
                {
                    "key": f"signal:{signal['entry_id']}:{signal['node']}",
                    "protocol": signal["protocol"],
                    "device": device_id,
                    "name": name_of(device_id),
                    "area": areas.get(device_id),
                    # A word says who reaches it: the bridge. A box says how
                    # the signal between it and the device is: the box.
                    "to": title_of(signal["entry_id"])
                    if status is not None or box
                    else None,
                    "to_home": False,
                    "via": None,
                    "leaning": None,
                    "strength": signal["strength"],
                    "measured": signal["measured"],
                    "kind": "signal",
                    "broke_at": None,
                    "status": status,
                    "box": box,
                },
            )
        )

    # In each rank, the order they came in: a stable sort keeps it.
    return [way for _rank, way in sorted(ways, key=lambda each: each[0])]

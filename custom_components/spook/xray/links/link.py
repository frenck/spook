"""Spook - Your homie. The shape of a real link, and of a reader of them.

What every network's reader answers in, and the base they share. How to
write one is in this package's own docstring.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, ClassVar, Final

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Sequence
    from datetime import datetime

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.helpers import device_registry as dr

# The networks, the way X-ray names them.
PROTOCOL_ZIGBEE: Final = "zigbee"
PROTOCOL_ZWAVE: Final = "zwave"
PROTOCOL_THREAD: Final = "thread"
PROTOCOL_WIFI: Final = "wifi"
# A cable: a port of a switch, or what an access point hangs on.
PROTOCOL_WIRED: Final = "wired"
PROTOCOL_BLUETOOTH: Final = "bluetooth"
# Somfy's radio, of the boxes Overkiz speaks to, like a TaHoma.
PROTOCOL_IO_HOMECONTROL: Final = "io_homecontrol"
PROTOCOLS: Final = (
    PROTOCOL_ZIGBEE,
    PROTOCOL_ZWAVE,
    PROTOCOL_THREAD,
    PROTOCOL_WIFI,
    PROTOCOL_BLUETOOTH,
    PROTOCOL_IO_HOMECONTROL,
    PROTOCOL_WIRED,
)

# How strong a link is, in words. The same four Home Assistant's Matter
# integration uses.
STRONG: Final = "strong"
MEDIUM: Final = "medium"
WEAK: Final = "weak"
NONE: Final = "none"

# Why a network could not be read. Each has its sentence in the panel's
# part of `translations/en.json`, under `config_panel.xray.links.problems`.
# Its integration is set up, but not loaded right now.
PROBLEM_NOT_LOADED: Final = "not_loaded"
# It is loaded, but what it knows is not where Spook reads it. Like after
# an update that moved it.
PROBLEM_COULD_NOT_READ: Final = "could_not_read"
# It has Zigbee2MQTT devices, but none has its link quality entity turned
# on: Home Assistant does not know how any of their messages arrived.
PROBLEM_LINK_QUALITY_OFF: Final = "link_quality_off"
# The server it reads from is too old to tell, like a Matter server before
# it had the network topology.
PROBLEM_SERVER_TOO_OLD: Final = "server_too_old"
# It is loaded, but its radio is not there to hear anything right now. Like
# a Bluetooth proxy that is offline.
PROBLEM_NOT_LISTENING: Final = "not_listening"
# Its bridge speaks only the old API, like a first, round Hue Bridge: that
# one says nothing about how a device reaches it.
PROBLEM_BRIDGE_TOO_OLD: Final = "bridge_too_old"
# It is loaded, but the box its devices talk to cannot be reached. The box
# keeps the last word of every device, so that word is not now.
PROBLEM_HUB_UNREACHABLE: Final = "hub_unreachable"
PROBLEMS: Final = (
    PROBLEM_NOT_LOADED,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_LINK_QUALITY_OFF,
    PROBLEM_SERVER_TOO_OLD,
    PROBLEM_NOT_LISTENING,
    PROBLEM_BRIDGE_TOO_OLD,
    PROBLEM_HUB_UNREACHABLE,
)

# How a device reaches its network, in the network's own word, for one that
# says so and gives no number. Like a Hue Bridge, which knows whether a
# device reaches it, not how well.
# It reaches it: Hue's `connected`.
STATUS_REACHED: Final = "reached"
# It reaches it, but not as it should: Hue's `connectivity_issue`.
STATUS_ISSUE: Final = "issue"
# It talks to the network, but does not hear it back: Hue's
# `unidirectional_incoming`.
STATUS_ONE_WAY: Final = "one_way"
# It does not reach it at all: Hue's `disconnected`. Switched off at the
# wall looks the same as gone.
STATUS_UNREACHABLE: Final = "unreachable"
STATUSES: Final = (STATUS_REACHED, STATUS_ISSUE, STATUS_ONE_WAY, STATUS_UNREACHABLE)

# How a network knows a link. From its own routing table: the route `from`
# says it takes.
KNOWN_ROUTE_TABLE: Final = "route_table"
# `to` says `from` is its child: the parent a sleeping device talks through.
KNOWN_CHILD: Final = "child"
# Worked out from who hears whom: the two hear each other, and that is all
# anyone says. For a route, the likely one, not a sure one.
KNOWN_HEARING: Final = "hearing"
# A message was tried over it, and did not arrive by it. With strength
# `none`, it broke there. Never a route: one the message arrived by is.
KNOWN_TRIED: Final = "tried"
# An access point or a switch says `from` is its client right now: on it
# over Wi-Fi, or on one of its ports.
KNOWN_CLIENT_TABLE: Final = "client_table"
KNOWN: Final = (
    KNOWN_ROUTE_TABLE,
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_TRIED,
    KNOWN_CLIENT_TABLE,
)
# Not a reader's: a line of Connections from a device to the hub Home
# Assistant registers it behind. The hops in between are not known, so it
# is rated only by the hub's own word on the device, or a weak reading on
# the way. Never a route: `KNOWN` is what a network says of its hops.
KNOWN_THROUGH_HUB: Final = "through_hub"


class CouldNotReadError(Exception):
    """A reader has nothing to answer, for a reason a person can act on."""

    def __init__(self, problem: str) -> None:
        """Say which problem, one of `PROBLEMS`."""
        super().__init__(problem)
        self.problem = problem


class NothingHereError(Exception):
    """A reader's entry holds no network of its kind at all.

    Like an MQTT broker without Zigbee2MQTT on it: no network to read, so
    nothing to say about one either.
    """


def same_connection(kind: str, value: str) -> tuple[str, str]:
    """Return a device's connection the way two devices compare by it.

    A Bluetooth address in capitals, the way Bluetooth itself says it: Home
    Assistant keeps it the way an integration gives it, and some give it
    in lower case. A MAC address it formats itself, and any other kind
    compares as it is. What says two devices are one thing and what finds
    the device of an address both use this, so they cannot drift apart.
    """
    if kind == CONNECTION_BLUETOOTH:
        return kind, value.upper()
    return kind, value


def identifiers_of(identifiers: Iterable[Sequence[str]]) -> list[tuple[str, str]]:
    """Return the domain and the identifier of each of a device's identifiers.

    Home Assistant asks for two parts, but does not check what it gets: a
    HomeKit bridge writes three, and some integrations write only one, their
    domain. One part names nothing to read, so it is left out.
    """
    return [(found[0], found[1]) for found in identifiers if len(found) > 1]


@dataclass(frozen=True, slots=True)
class Measured:
    """When something was measured, the way X-ray says since when."""

    #: The moment, or None when nobody knows.
    at: datetime | None
    #: Whether it was measured at exactly this moment. Without, it was
    #: measured at this moment or before: it is at least this old.
    exact: bool

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "at": self.at.isoformat() if self.at is not None else None,
            "exact": self.exact,
        }


#: Measured, but nobody knows when.
UNKNOWN: Final = Measured(at=None, exact=False)


def older(first: Measured, second: Measured) -> Measured:
    """Return the older of two: what rests on both is as old as that one.

    One nobody knows the age of makes the answer unknown too. Exact only
    when both are: one measured at some moment or before may be older than
    the other, however late its moment.
    """
    if first.at is None or second.at is None:
        return UNKNOWN
    return Measured(min(first.at, second.at), exact=first.exact and second.exact)


@dataclass(frozen=True, slots=True)
class Strengths:
    """How one network's numbers turn into words.

    Above `strong_above` is strong, above `medium_above` medium, above
    `weak_above` weak, and the rest none: not heard.
    """

    unit: str
    strong_above: float
    medium_above: float
    weak_above: float
    #: Where the numbers come from, and why these.
    source: str

    def word(self, value: float | None) -> str | None:
        """Return the word for a value, None for no value."""
        if value is None:
            return None
        if value > self.strong_above:
            return STRONG
        if value > self.medium_above:
            return MEDIUM
        if value > self.weak_above:
            return WEAK
        return NONE


@dataclass(frozen=True, slots=True)
class Link:  # pylint: disable=too-many-instance-attributes
    """A link between two nodes of a network, the way the network knows it.

    `from_node` sends through, or is heard by, `to_node`: the end nearer to
    Home Assistant is `to`, the same way round as X-ray's `through`.
    """

    protocol: str
    #: The integration it was read from, like zha.
    source: str
    #: The config entry it was read from: one network. An address is only
    #: unique in its own network, so a node is this and its address.
    entry_id: str
    #: The node's address in its own network, like a Zigbee IEEE address.
    from_node: str
    to_node: str
    #: The device of each node, None when Home Assistant has none for it.
    from_device: str | None
    to_device: str | None
    #: The route `from` takes on its way to Home Assistant. Without, the
    #: two hear each other, and that is all.
    uses: bool
    #: How the network knows, one of `KNOWN`.
    known_from: str
    #: How strong, in words, and the number it came from.
    strength: str | None
    value: float | None
    unit: str | None
    #: Which end measured the number: "to" heard "from", or the other way.
    heard_by: str | None
    measured: Measured
    #: `to` is Home Assistant's own radio, like the Zigbee coordinator.
    to_home: bool = False
    #: `from` is a device that sleeps: what is known of it is as old as its
    #: last word, however recent the reading.
    sleeps: bool = False
    #: The name the network gives a node Home Assistant has no device for,
    #: like a Thread border router's. None with a device: the registry
    #: names those.
    from_name: str | None = None
    to_name: str | None = None
    #: The node whose route this hop is part of, in a network that routes
    #: by source, like Z-Wave: there each route is its own, and a repeater
    #: on it may go home another way itself. None when each node has one
    #: next hop for all, like in Zigbee.
    route_for: str | None = None
    #: The port of `to` that `from` is on, for a cable to a switch.
    port: int | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "from": self.from_device,
            "to": self.to_device,
            "from_node": self.from_node,
            "to_node": self.to_node,
            "protocol": self.protocol,
            "source": self.source,
            "entry_id": self.entry_id,
            "uses": self.uses,
            "known_from": self.known_from,
            "strength": self.strength,
            "value": self.value,
            "unit": self.unit,
            "heard_by": self.heard_by,
            "measured": self.measured.as_dict(),
            "to_home": self.to_home,
            "sleeps": self.sleeps,
            "from_name": self.from_name,
            "to_name": self.to_name,
            "route_for": self.route_for,
            "port": self.port,
        }


@dataclass(frozen=True, slots=True)
class Signal:  # pylint: disable=too-many-instance-attributes
    """How well a device's last message arrived at Home Assistant.

    Not a route, and no claim about who it came through: in a mesh, this is
    the last hop only.
    """

    protocol: str
    source: str
    #: The config entry it was read from, like a link's.
    entry_id: str
    node: str
    device: str | None
    strength: str | None
    value: float | None
    unit: str | None
    #: The signal in dBm as well, when the network says it next to `value`.
    rssi: float | None
    #: When the message arrived.
    measured: Measured
    #: The network's own word for how the device reaches it, one of
    #: `STATUSES`, when it says one and no number. None otherwise.
    status: str | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "device": self.device,
            "node": self.node,
            "protocol": self.protocol,
            "source": self.source,
            "entry_id": self.entry_id,
            "strength": self.strength,
            "value": self.value,
            "unit": self.unit,
            "rssi": self.rssi,
            "measured": self.measured.as_dict(),
            "status": self.status,
        }


@dataclass(frozen=True, slots=True)
class Unnamed:
    """How many clients a node has that Home Assistant has no device for.

    Only how many: what they are, their address, their name, never leaves
    the reader. Like the phones on an access point.
    """

    protocol: str
    #: The config entry it was read from, like a link's.
    entry_id: str
    #: The node they are on, and its device, None when Home Assistant has
    #: none for it either.
    node: str
    device: str | None
    count: int

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "protocol": self.protocol,
            "entry_id": self.entry_id,
            "node": self.node,
            "device": self.device,
            "count": self.count,
        }


@dataclass(frozen=True, slots=True)
class Found:
    """What one reader knows right now."""

    links: tuple[Link, ...] = ()
    signals: tuple[Signal, ...] = ()
    #: The devices that only listen: the network sends to them, and hears
    #: nothing back. Like an RTS blind. Nothing to hear, so no signal, and
    #: that is how they work, never a problem.
    listen_only: tuple[str, ...] = ()
    #: Per node, how many of its clients Home Assistant has no device for.
    unnamed: tuple[Unnamed, ...] = ()


@dataclass(frozen=True, slots=True)
class Source:
    """One network read from one config entry, or why it could not be."""

    protocol: str
    integration: str
    entry_id: str
    title: str
    #: One of `PROBLEMS`, None when it was read.
    problem: str | None
    #: The devices of it that only listen, like an RTS blind: nothing to
    #: hear of them, by how they work.
    listen_only: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "protocol": self.protocol,
            "integration": self.integration,
            "entry_id": self.entry_id,
            "title": self.title,
            "problem": self.problem,
            "listen_only": list(self.listen_only),
        }


@dataclass(frozen=True, slots=True)
class Links:
    """Every link X-ray knows of right now, and where it read them."""

    links: tuple[Link, ...]
    signals: tuple[Signal, ...]
    sources: tuple[Source, ...]
    unnamed: tuple[Unnamed, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer of X-ray carries it."""
        return {
            "links": [link.as_dict() for link in self.links],
            "signals": [signal.as_dict() for signal in self.signals],
            "sources": [source.as_dict() for source in self.sources],
            "unnamed": [unnamed.as_dict() for unnamed in self.unnamed],
        }


class LinkReader:
    """Reads the links of one network, from one loaded config entry."""

    #: The integration whose config entries it reads.
    domain: ClassVar[str]
    #: The network, one of the `PROTOCOL_` names.
    protocol: ClassVar[str]
    #: What a person calls the network, when the entry's title says
    #: something else: a broker's entry is no Zigbee network.
    title: ClassVar[str | None] = None
    #: The networks its links and signals can be of, when more than its
    #: own: Matter reads Thread links and Wi-Fi signals. Empty: its own.
    gives: ClassVar[tuple[str, ...]] = ()
    #: A router: its devices are what it sees on the network, like a
    #: client its tracker follows. That says nothing of how Home Assistant
    #: reaches the device itself.
    router: ClassVar[bool] = False

    def __init__(
        self, hass: HomeAssistant, entry: ConfigEntry, changed: Callable[[], None]
    ) -> None:
        """Get ready, without reading anything yet."""
        self.hass = hass
        self.entry = entry
        #: Call when what `async_read` answers may have changed.
        self.changed = changed

    @classmethod
    def has_network(  # pylint: disable=unused-argument
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        entry: ConfigEntry,  # noqa: ARG003
    ) -> bool:
        """Return whether an entry holds this network at all, loaded or not.

        Asked before an entry that is not loaded is said to be so. By what
        stays while it is not loaded, like the registries.
        """
        return True

    @classmethod
    def has_device(  # pylint: disable=unused-argument
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        entry: ConfigEntry,  # noqa: ARG003
        device: dr.DeviceEntry,  # noqa: ARG003
    ) -> bool:
        """Return whether a device of the entry is a device of this network.

        Most entries are one network: all of it. A broker's entry holds
        anything that talks MQTT, and only some of it is Zigbee2MQTT's. By
        the registries, so it answers while the entry is not loaded too.
        """
        return True

    @callback
    def async_start(self) -> None:
        """Start following, without asking the network anything."""

    @callback
    def async_stop(self) -> None:
        """Stop following."""

    async def async_read(self) -> Found:
        """Return what the integration knows right now."""
        raise NotImplementedError


def node_of(link: Link) -> tuple[str, str]:
    """Return the node a link goes from: its network, and its address there."""
    return (link.entry_id, link.from_node)


def next_node_of(link: Link) -> tuple[str, str]:
    """Return the node a link goes to: its network, and its address there."""
    return (link.entry_id, link.to_node)


def route_of(links: Iterable[Link], device_ids: Iterable[str]) -> list[Link]:
    """Return the route a device takes, hop by hop, as one network knows it.

    A device, then its twins, are one physical thing: of each, in that
    order, the route of every network it is in. The first that reaches
    Home Assistant wins, else the longest that does not. A route stays in
    its own network: one physical thing in two networks gets the route of
    one, never a route stitched from both. A route of its own, in a network
    that routes by source, is followed only by its own hops: never stitched
    from the routes of the repeaters on it either. No node is passed twice,
    so a loop in what a network reports ends, with the hops up to it.
    """
    # By the network and the node a route is of: None for the next hops all
    # nodes share.
    next_hops: dict[tuple[str, str | None], dict[tuple[str, str], Link]] = {}
    first_hops: dict[str, list[Link]] = {}
    for link in links:
        if not link.uses:
            continue
        next_hops.setdefault((link.entry_id, link.route_for), {}).setdefault(
            node_of(link), link
        )
        if link.from_device is not None and link.route_for in (None, link.from_node):
            first_hops.setdefault(link.from_device, []).append(link)

    routes = [
        _walk(first, next_hops[first.entry_id, first.route_for])
        for device_id in device_ids
        for first in first_hops.get(device_id, ())
    ]
    # The first route that reaches home, else the first of the longest.
    return max(
        routes,
        key=lambda route: (route_known(route), 0 if route_known(route) else len(route)),
        default=[],
    )


def tried_route_of(links: Iterable[Link], device_ids: Iterable[str]) -> list[Link]:
    """Return the way a device's last message was tried, when it did not arrive.

    Only for a network that routes by source, like Z-Wave: each hop of the
    try is a `tried` link of the device's own route. Never a route: nothing
    arrived by it, and the page and tools never say it is the way in use.
    Of a device, then its twins, the first try found. Empty for a device
    whose last message arrived: its route is the newer word.

    A network can name a failure off the hops of the try for the same
    node, like a link the stick says broke. So a node can have more than
    one next hop here: of every way through them, the one that reaches
    home, the longest. The try runs all the way to the stick; a failure
    off it is one link.
    """
    next_hops: dict[tuple[str, str | None], dict[tuple[str, str], list[Link]]] = {}
    first_hops: dict[str, list[Link]] = {}
    for link in links:
        if link.known_from != KNOWN_TRIED or link.route_for is None:
            continue
        next_hops.setdefault((link.entry_id, link.route_for), {}).setdefault(
            node_of(link), []
        ).append(link)
        if link.from_device is not None and link.from_node == link.route_for:
            first_hops.setdefault(link.from_device, []).append(link)

    for device_id in device_ids:
        if firsts := first_hops.get(device_id):
            ways = [
                way
                for first in firsts
                for way in _ways(first, next_hops[first.entry_id, first.route_for])
            ]
            return max(ways, key=lambda way: (route_known(way), len(way)))
    return []


def _ways(
    link: Link,
    next_hops: dict[tuple[str, str], list[Link]],
    seen: frozenset[tuple[str, str]] = frozenset(),
) -> list[list[Link]]:
    """Return every way from one link on, up to home or where it stops.

    No node is passed twice, so a loop ends, with the hops up to it.
    """
    seen = seen | {node_of(link)}
    onward = [
        following
        for following in next_hops.get(next_node_of(link), ())
        if not link.to_home and node_of(following) not in seen
    ]
    if not onward:
        return [[link]]
    return [
        [link, *way]
        for following in onward
        for way in _ways(following, next_hops, seen)
    ]


def _walk(first: Link, next_hop: dict[tuple[str, str], Link]) -> list[Link]:
    """Return the hops from one link on, in its own network, up to home."""
    route: list[Link] = []
    seen: set[tuple[str, str]] = set()
    link: Link | None = first
    while link is not None and node_of(link) not in seen:
        seen.add(node_of(link))
        route.append(link)
        if link.to_home:
            break
        link = next_hop.get(next_node_of(link))

    return route


def route_known(route: list[Link]) -> bool:
    """Return whether a route reaches Home Assistant, as far as anyone knows."""
    return bool(route) and route[-1].to_home


def links_of(links: Iterable[Link], device_ids: Iterable[str]) -> list[Link]:
    """Return the links with one of the devices at either end."""
    wanted = set(device_ids)
    return [
        link for link in links if link.from_device in wanted or link.to_device in wanted
    ]

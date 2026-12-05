"""Spook - Your homie. The Thread links the Matter server knows of.

Read the way Home Assistant's own `matter/network_topology` command reads
them for the Matter settings (`components/matter/api.py`): the Matter
client of this entry (`entry.runtime_data.adapter.matter_client`), asked
for its network topology with `refresh=False`. That builds the graph from
the attribute cache the server already holds (matterjs-server,
`WebSocketControllerHandler.ts`, `#handleGetNetworkTopology`, and
`NetworkTopologyService.getTopology`): nothing goes over the air. Only
`refresh=True` reads the nodes again, and X-ray never asks for that.

Asking does two things on the server, neither over the air. It starts the
server's passive browse for Thread border routers over mDNS, once. And it
signs Home Assistant's connection up for `network_topology_updated` from
then on, the whole topology again whenever it changes. The topology page
of the Matter settings does both too. X-ray listens to those, and answers
from the last one instead of asking again.

What the server knows, and what it does not:

- Who hears whom, from each node's own Thread neighbour table, and the
  routers each router has a direct link with, from its route table. Each
  way round with the server's own word for how well.
- Not which way a router sends a message home: the next hop of a route is
  not in the topology. A router that hears a border router itself
  probably sends to it. Further away, nobody says, and Spook does not
  guess a path.
- An end device's own neighbour table holds its parent only. That is its
  route. While it moves, it may name two: the one it hears best is then
  probably its parent. The flag in a router's table that says a neighbour
  is its child is not in the topology. A router eligible end device is an
  end device too, until it becomes a router.
- Border routers are only heard of, by the nodes next to them: their own
  tables are not read. Neither `thread` nor `otbr` registers a device for
  one, so a border router keeps its topology ID as its node, and the name
  it goes by on the network. A border router that is a Matter node of
  this server, like a hub that is both, is listed once, as that node.
- Not when a table was read. The server keeps no time with it. X-ray
  notes when a reading changed in a topology the server sent. Before
  that, a reading is at least as old as the moment X-ray started
  listening.
- A Wi-Fi device has no mesh route: how well it hears its access point is
  a signal, never a link.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    MEDIUM,
    NONE,
    PROBLEM_COULD_NOT_READ,
    PROBLEM_SERVER_TOO_OLD,
    PROTOCOL_THREAD,
    PROTOCOL_WIFI,
    STRONG,
    UNKNOWN,
    WEAK,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    Signal,
    Strengths,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

    from homeassistant.core import HomeAssistant

MATTER: Final = "matter"

#: Thread's link quality, 0 to 3, in words.
THREAD_LQI: Final = Strengths(
    unit="lqi",
    strong_above=2,
    medium_above=1,
    weak_above=0,
    source=(
        "The Matter server's own words, as it sends them: matterjs-server, "
        "`ws-client/src/topology/topology-utils.ts`, `getSignalLevelFromLqi`, "
        "the same the topology page of Home Assistant's Matter settings "
        "draws, so the two never disagree. Thread's link quality is 0 to 3, "
        "and 0 is not heard at all. A link from a route table is the average "
        "of both ways round."
    ),
)

#: How well a Wi-Fi device hears its access point, in dBm, in words.
WIFI_RSSI: Final = Strengths(
    unit="dBm",
    strong_above=-70,
    medium_above=-85,
    weak_above=float("-inf"),
    source=(
        "The Matter server's own words, as it sends them: matterjs-server, "
        "`NetworkTopologyService.ts`, `rssiToStrength`. It calls nothing it "
        "measured none: a device that hears nothing sends nothing."
    ),
)

#: The server schema that has the topology (`components/matter/api.py`,
#: `TOPOLOGY_SCHEMA_VERSION`).
TOPOLOGY_SCHEMA: Final = 13

# How long a read waits for the server. It answers from memory, quickly.
_ASK_TIMEOUT: Final = 10

# What the server calls these, by name: Spook does not import the Matter
# client at the top, which is only there while Home Assistant's Matter is.
_THREAD: Final = "thread"
_WIFI: Final = "wifi"
_MATTER_NODE: Final = "matter"
_BORDER_ROUTER: Final = "border_router"
_SLEEPY: Final = "sleepy_end_device"
_CHILD_ROLES: Final = frozenset(("end_device", _SLEEPY, "reed"))

# The Thread Border Router Management cluster, 0x0452.
_BORDER_ROUTER_MANAGEMENT: Final = 1106

_RANK: Final = {NONE: 0, WEAK: 1, MEDIUM: 2, STRONG: 3}

# One way round of a link: the node whose table says, and the node it heard.
type _Way = tuple[str, str]
# What was heard one way round: its word, link quality and signal.
type _Reading = tuple[str, int | None, int | None]


def _word(info: Any) -> str | None:
    """Return the server's word for one way round, None when it has none."""
    return info.strength if info.strength in _RANK else None


def _rank(info: Any) -> tuple[int, int]:
    """Return how well one way round was heard, to compare by."""
    return (_RANK.get(info.strength, -1), info.lqi or 0)


def _best[T](candidates: Iterable[tuple[T, Any]]) -> T | None:
    """Return the one heard best, None when there is none or two are as good."""
    ranked = sorted(candidates, key=lambda candidate: _rank(candidate[1]), reverse=True)
    if not ranked:
        return None
    if len(ranked) > 1 and _rank(ranked[0][1]) == _rank(ranked[1][1]):
        return None
    return ranked[0][0]


def _ways(topology: Any, network: str | None = None) -> dict[_Way, Any]:
    """Return every way round the server heard, as who heard and whom.

    `source_to_target` comes from the source's own table: the source heard
    the target. Wi-Fi too: the device heard its access point.
    """
    ways: dict[_Way, Any] = {}
    for connection in topology.connections:
        if network is not None and connection.network != network:
            continue
        if connection.source_to_target is not None:
            ways[connection.source, connection.target] = connection.source_to_target
        if connection.target_to_source is not None:
            ways[connection.target, connection.source] = connection.target_to_source
    return ways


class _Following:
    """The topologies the server sent, and when each reading in them changed."""

    def __init__(self) -> None:
        """Start knowing nothing, listening from now."""
        self.since = dt_util.utcnow()
        self.topology: Any = None
        #: The server info of the connection last asked on. Only a
        #: connection that asked gets topologies sent.
        self.asked_on: Any = None
        self._readings: dict[_Way, _Reading] | None = None
        self._changed_at: dict[_Way, datetime] = {}

    def note(self, topology: Any) -> None:
        """Keep a topology, and note when each reading in it changed.

        The first one only says what is known: of nobody knows when.
        """
        readings = {
            way: (info.strength, info.lqi, info.rssi)
            for way, info in _ways(topology).items()
        }
        if self._readings is not None:
            now = dt_util.utcnow()
            for way, reading in readings.items():
                if self._readings.get(way) != reading:
                    self._changed_at[way] = now
        self._changed_at = {
            way: moment for way, moment in self._changed_at.items() if way in readings
        }
        self._readings = readings
        self.topology = topology

    def measured(self, way: _Way) -> Measured:
        """Return when a reading was measured: at a change, or before X-ray listened.

        Never exact: the server sends a change a few seconds after it, or
        with its rebuild once a minute.
        """
        return Measured(self._changed_at.get(way, self.since), exact=False)


class _Read:
    """One topology, read once, by node."""

    def __init__(
        self, topology: Any, following: _Following | None, border_nodes: set[str]
    ) -> None:
        """Take what is in it apart.

        `border_nodes` are the Matter nodes that say they are a border router.
        """
        self.nodes = {node.id: node for node in topology.nodes}
        #: The border routers: Home Assistant is one hop past each.
        self.home = {
            node.id
            for node in topology.nodes
            if node.kind == _BORDER_ROUTER
            or (node.kind == _MATTER_NODE and node.id in border_nodes)
        }
        self.thread = _ways(topology, _THREAD)
        self._own: dict[str, list[tuple[str, Any]]] = {}
        for (by, of), info in self.thread.items():
            self._own.setdefault(by, []).append((of, info))
        self.wifi = [
            connection
            for connection in topology.connections
            if connection.network == _WIFI
        ]
        self._following = following

    def measured(self, way: _Way) -> Measured:
        """Return when one way round was measured."""
        if self._following is None:
            return UNKNOWN
        return self._following.measured(way)

    def name(self, node: str) -> str | None:
        """Return the name a border router goes by, the way Home Assistant's page does.

        Its host name, else its vendor and model. None for any other node.
        """
        found = self.nodes.get(node)
        if found is None or found.kind != _BORDER_ROUTER:
            return None
        return found.host_name or (
            " ".join(part for part in (found.vendor_name, found.model_name) if part)
            or None
        )

    def heard_by(self, node: str) -> list[tuple[str, Any]]:
        """Return the nodes a node's own tables name, with how well."""
        return self._own.get(node, [])

    def pairs(self) -> set[frozenset[str]]:
        """Return every two nodes of the mesh that hear each other."""
        return {frozenset(way) for way in self.thread}


class MatterLinks(LinkReader):
    """The Thread links of one Matter server."""

    domain = MATTER
    protocol = PROTOCOL_THREAD
    gives = (PROTOCOL_THREAD, PROTOCOL_WIFI)

    _client: Any = None
    _following: _Following | None = None
    _stop_listening: Callable[[], None] | None = None
    # The words of what was answered last, to know when a push changed them.
    _answered: dict[Any, Any] | None = None

    def _matter_client(self) -> Any:
        """Return the Matter client of this entry.

        Kept on the entry while it is loaded (`components/matter/__init__.py`,
        `MatterEntryData`).
        """
        return self.entry.runtime_data.adapter.matter_client

    @override
    @callback
    def async_start(self) -> None:
        """Listen for the topologies the server sends. Asks for none."""
        # Only there while Home Assistant's Matter is.
        from matter_server.common.models import (  # noqa: PLC0415 # pylint: disable=import-outside-toplevel
            EventType,
        )

        client = self._matter_client()
        following = _Following()
        self._stop_listening = client.subscribe_events(
            self._async_pushed, event_filter=EventType.NETWORK_TOPOLOGY_UPDATED
        )
        self._client, self._following = client, following

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        if self._stop_listening is not None:
            self._stop_listening()
            self._stop_listening = None
        self._client = self._following = None

    @callback
    def _async_pushed(self, _event: Any, topology: Any) -> None:
        """Keep a topology the server sent, and say so when a word changed.

        The server sends one on every change of a number. A number that
        wobbles is no change: a link that came or went, a route that moved,
        or a word, is.
        """
        if self._following is None:
            return

        self._following.note(topology)
        server_info = self._client.server_info
        if server_info is None:
            return

        # Only a connection that asked is sent one, even when the ask got no
        # answer: what it sends is what the server knows, no need to ask.
        self._following.asked_on = server_info

        # Built whole to compare: 0.8 ms for 60 devices, once per push.
        answered = _words(
            self._found(self._client, topology, server_info, self._following)
        )
        # Nothing answered yet, or a read that failed since: news either way.
        if answered != self._answered:
            self.changed()
        self._answered = answered

    @override
    async def async_read(self) -> Found:
        """Return the links and signals the Matter server knows right now.

        From the last topology it sent while listening, else asked for once,
        from what the server holds.
        """
        # Until this read answers, the next push is news: one that fails
        # leaves X-ray saying its problem.
        self._answered = None
        client = self._matter_client()
        if (server_info := client.server_info) is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        if server_info.schema_version < TOPOLOGY_SCHEMA:
            raise CouldNotReadError(PROBLEM_SERVER_TOO_OLD)

        # Not listening to this client, like after a failed start: what the
        # server knows is there, but nobody knows how old it is.
        following = self._following if self._client is client else None
        topology = None
        # Home Assistant's Matter reloads when its connection ends, which
        # starts this reader anew (`components/matter/__init__.py`,
        # `_client_listen`). Should a connection ever be made again without,
        # it has a new server info, and is asked again.
        if following is not None and following.asked_on is server_info:
            topology = following.topology
        if topology is None:
            kept = following.topology if following is not None else None
            try:
                async with asyncio.timeout(_ASK_TIMEOUT):
                    topology = await client.get_network_topology(refresh=False)
            # The client cancels what it waits for when its connection drops.
            # That is no answer, unless this read itself is stopped.
            except asyncio.CancelledError:
                if (task := asyncio.current_task()) is not None and task.cancelling():
                    raise
                raise CouldNotReadError(PROBLEM_COULD_NOT_READ) from None
            if following is not None:
                following.asked_on = server_info
                # One the server sent while this was asked is newer.
                if following.topology is not kept:
                    topology = following.topology
                else:
                    following.note(topology)

        found = self._found(client, topology, server_info, following)
        self._answered = _words(found)
        return found

    def _found(
        self,
        client: Any,
        topology: Any,
        server_info: Any,
        following: _Following | None,
    ) -> Found:
        """Return the links and signals in one topology."""
        read = _Read(topology, following, _border_nodes(client))
        devices = _Devices(self.hass, self.entry.entry_id, server_info, read)

        links: dict[frozenset[str], Link] = {}
        for link in self._routes(read, devices):
            links[frozenset((link.from_node, link.to_node))] = link

        # A child is its parent's: what other routers say of it is old.
        routed_children = {
            link.from_node
            for link in links.values()
            if read.nodes[link.from_node].role in _CHILD_ROLES
        }
        for pair in read.pairs() - links.keys():
            if pair & routed_children:
                continue
            from_node, to_node = self._way_round(read, pair)
            links[pair] = self._link(
                read, devices, from_node, to_node, uses=False, known_from=KNOWN_HEARING
            )

        return Found(
            links=tuple(links.values()),
            signals=tuple(self._signals(read, devices)),
        )

    def _routes(self, read: _Read, devices: _Devices) -> Iterable[Link]:
        """Return the route of every node that says which way it goes.

        An end device to the one its own table names: its parent. A router
        to the border router it hears best, probably. Two as good: nobody
        can tell, so no route. A border router is home itself.
        """
        for node in read.nodes.values():
            if (
                node.kind != _MATTER_NODE
                or node.network_type != _THREAD
                or node.id in read.home
            ):
                continue

            own = read.heard_by(node.id)
            if node.role in _CHILD_ROLES:
                parent, known_from = _parent(read, node.id, own)
                if parent is not None:
                    yield self._link(
                        read,
                        devices,
                        node.id,
                        parent,
                        uses=True,
                        known_from=known_from,
                    )
                continue

            border_router = _best(
                (other, info) for other, info in own if other in read.home
            )
            if border_router is not None:
                yield self._link(
                    read,
                    devices,
                    node.id,
                    border_router,
                    uses=True,
                    known_from=KNOWN_HEARING,
                )

    @staticmethod
    def _way_round(read: _Read, pair: frozenset[str]) -> tuple[str, str]:
        """Return two that only hear each other, as from and to.

        A border router is nearer Home Assistant. Else the one that heard
        the other best is `to`, the way Zigbee does it too.
        """
        first, second = sorted(pair)
        if first in read.home:
            return second, first
        if second in read.home:
            return first, second

        heard_by_second = read.thread.get((second, first))
        heard_by_first = read.thread.get((first, second))
        if heard_by_first is None or (
            heard_by_second is not None
            and _rank(heard_by_second) > _rank(heard_by_first)
        ):
            return first, second
        return second, first

    def _link(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        read: _Read,
        devices: _Devices,
        from_node: str,
        to_node: str,
        *,
        uses: bool,
        known_from: str,
    ) -> Link:
        """Return a link, how well by how `to` heard `from`, else the other way."""
        heard_by, way = "to", (to_node, from_node)
        if (info := read.thread.get(way)) is None:
            heard_by, way = "from", (from_node, to_node)
            info = read.thread[way]

        return Link(
            protocol=PROTOCOL_THREAD,
            source=MATTER,
            entry_id=self.entry.entry_id,
            from_node=from_node,
            to_node=to_node,
            from_device=devices.of(from_node),
            to_device=devices.of(to_node),
            uses=uses,
            known_from=known_from,
            strength=_word(info),
            value=info.lqi,
            unit=THREAD_LQI.unit if info.lqi is not None else None,
            heard_by=heard_by,
            measured=read.measured(way),
            to_home=to_node in read.home,
            # By its role, route or not: one only heard sleeps all the same.
            sleeps=getattr(read.nodes.get(from_node), "role", None) == _SLEEPY,
            from_name=read.name(from_node),
            to_name=read.name(to_node),
        )

    def _signals(self, read: _Read, devices: _Devices) -> Iterable[Signal]:
        """Return how well each Wi-Fi device hears its access point."""
        for connection in read.wifi:
            info = connection.source_to_target
            if info is None or info.rssi is None:
                continue

            yield Signal(
                protocol=PROTOCOL_WIFI,
                source=MATTER,
                entry_id=self.entry.entry_id,
                node=connection.source,
                device=devices.of(connection.source),
                strength=_word(info),
                value=info.rssi,
                unit=WIFI_RSSI.unit,
                rssi=info.rssi,
                measured=read.measured((connection.source, connection.target)),
            )


class _Devices:  # pylint: disable=too-few-public-methods
    """The device Home Assistant's Matter registered for each node."""

    def __init__(
        self, hass: HomeAssistant, entry_id: str, server_info: Any, read: _Read
    ) -> None:
        """Get ready to look them up."""
        self._registry = dr.async_get(hass)
        self._entry_id = entry_id
        self._fabric = f"{server_info.compressed_fabric_id:016X}"
        self._read = read
        self._known: dict[str, str | None] = {}

    def of(self, node: str) -> str | None:
        """Return the device of a node, None for one Home Assistant has none for.

        A Matter node by the identifier Home Assistant gives its node level
        device (`components/matter/helpers.py`, `get_node_device_identifier`).
        Border routers and devices of other networks have none.
        """
        if node in self._known:
            return self._known[node]

        device_id = None
        found = self._read.nodes.get(node)
        if (
            found is not None
            and found.kind == _MATTER_NODE
            and isinstance(found.node_id, int)
        ):
            device = self._registry.async_get_device_by_identifier(
                (
                    MATTER,
                    f"deviceid_{self._fabric}-{found.node_id:016X}-MatterNodeDevice",
                ),
                self._entry_id,
            )
            device_id = device.id if device is not None else None

        self._known[node] = device_id
        return device_id


def _words(found: Found) -> dict[Any, Any]:
    """Return what a change is judged by, the same words X-ray judges a tick by.

    Of every link whether it is a route, how it is known, which end
    measured it, how strong it is, whether `from` sleeps and the names of
    its ends, with its devices. Of every signal,
    how strong, with its device. Never a number: one that wobbles is no
    change (`xray_links/__init__.py`, `_judged`).
    """
    words: dict[Any, Any] = {
        ("link", link.from_node, link.to_node): (
            (
                link.uses,
                link.known_from,
                link.heard_by,
                link.strength,
                link.sleeps,
                link.from_name,
                link.to_name,
            ),
            (link.from_device, link.to_device),
        )
        for link in found.links
    }
    words.update(
        (("signal", signal.node), ((signal.strength,), (signal.device,)))
        for signal in found.signals
    )
    return words


def _parent(
    read: _Read, child: str, own: list[tuple[str, Any]]
) -> tuple[str | None, str]:
    """Return the parent of an end device, and how that is known.

    The one its own table names. When it names more, which happens while
    it moves, the one it hears best is probably it, two as good are no
    answer. When its own table is not read yet, the one router that hears
    it is probably its parent. The topology does not carry the neighbour
    table's flag that says a router's neighbour is its child.
    """
    if len(own) == 1:
        return own[0][0], KNOWN_CHILD
    if own:
        return _best(own), KNOWN_HEARING

    others = [pair for pair in read.pairs() if child in pair]
    if len(others) == 1:
        (parent,) = others[0] - {child}
        return parent, KNOWN_HEARING
    return None, KNOWN_HEARING


def _border_nodes(client: Any) -> set[str]:
    """Return the Matter nodes that say they are a border router, by topology ID.

    The server lists a border router that is a Matter node of this fabric
    once, as that node: its address is a commissioned one, so its mDNS
    record is not listed apart (matterjs-server, `findUnknownDevices`).
    Only the node itself can tell it is one, by having the Thread Border
    Router Management cluster. One without it looks like any router.
    """
    return {
        str(node.node_id)
        for node in client.get_nodes()
        if node.has_cluster(_BORDER_ROUTER_MANAGEMENT)
    }

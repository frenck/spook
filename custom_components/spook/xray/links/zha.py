"""Spook - Your homie. The Zigbee links ZHA knows of.

ZHA hands this out only through its own internals, so it is read the way
ZHA's own `zha/devices` websocket command reads it for the frontend
(`components/zha/helpers.py`, `zha_device_info`): the gateway proxy ZHA
keeps in `hass.data["zha"]` while its entry is loaded, the device proxies
on it, and the topology of zigpy's application controller.

What zigpy knows, and what it does not:

- It scans the neighbour and routing tables of every router, one by one,
  every four hours by default, and right after a restart it has the tables
  of the last scan before it. It keeps no time with them. X-ray listens for
  the scans to know when each table was read. Before the first one, a table
  is at least as old as the moment X-ray started listening.
- An end device is never scanned. Its link is in the table of its parent, as
  a child, and that is its route. One that sleeps said so: what is known of
  it is as old as its parent's table.
- A router's route home is its row for the coordinator in its routing table.
  A router without one, that hears the coordinator directly, sends to it
  directly: that is what a Zigbee router does with a neighbour.
- How well a device's last message arrived is the last hop into the
  coordinator, not the device's own link. A signal, never a route.

Nothing here sends a frame, starts a scan, or wakes a device.
"""

from __future__ import annotations

from datetime import UTC, datetime
from functools import reduce
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .link import (
    KNOWN_CHILD,
    KNOWN_HEARING,
    KNOWN_ROUTE_TABLE,
    PROBLEM_COULD_NOT_READ,
    PROTOCOL_ZIGBEE,
    UNKNOWN,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Measured,
    Signal,
    Strengths,
    older,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

ZHA: Final = "zha"

#: Zigbee's link quality, 0 to 255, in words.
ZIGBEE_LQI: Final = Strengths(
    unit="lqi",
    strong_above=200,
    medium_above=100,
    weak_above=0,
    source=(
        "Above 200 and above 100: the lines of Home Assistant's own Zigbee map "
        "(frontend, `zha-network-data.ts`, `getLQIWidth`), so the two never "
        "disagree. 0 is not heard at all. Each radio maker scales link "
        "quality its own way, so a word is a hint, not a measurement."
    ),
)

# The coordinator's network address, in every Zigbee network.
_COORDINATOR_NWK: Final = 0x0000

# What zigpy calls these, by name: Spook does not import zigpy, which is
# only there while ZHA is (`zigpy/zdo/types.py`).
_CHILD: Final = "Child"
_PREVIOUS_CHILD: Final = "PreviousChild"
_END_DEVICE: Final = "EndDevice"
_ASLEEP_WHEN_IDLE: Final = "Off"
_ACTIVE: Final = "Active"


class _Scans:
    """Hears zigpy's topology scans, to know when each table was read.

    zigpy calls these by name on every listener of its topology after it
    tried to read a router's table (`zigpy/topology.py`, `_scan`), and
    catches whatever they raise. It calls them after a read that failed
    too, with the table it had: a new table is a new list, an old one the
    same list as before. Only a new one is a new reading.
    """

    def __init__(self, topology: Any, changed: Callable[[], None]) -> None:
        """Start with the tables zigpy has now, of nobody knows when."""
        self.since = dt_util.utcnow()
        self.neighbours_at: dict[str, datetime] = {}
        self.routes_at: dict[str, datetime] = {}
        self._changed = changed
        # Iterated, never looked up by key: see `_Tables`.
        self._tables: dict[tuple[str, str], object] = {
            ("neighbours", str(router)): rows
            for router, rows in topology.neighbors.items()
        } | {("routes", str(router)): rows for router, rows in topology.routes.items()}

    def neighbors_updated(self, ieee: object, neighbors: object) -> None:
        """Note when a router's neighbour table was read."""
        self._note("neighbours", self.neighbours_at, str(ieee), neighbors)

    def routes_updated(self, ieee: object, routes: object) -> None:
        """Note when a router's routing table was read."""
        self._note("routes", self.routes_at, str(ieee), routes)

    def _note(
        self, kind: str, read_at: dict[str, datetime], router: str, table: object
    ) -> None:
        """Note the moment, unless zigpy kept the table it had."""
        if self._tables.get((kind, router)) is table:
            return

        self._tables[kind, router] = table
        read_at[router] = dt_util.utcnow()
        self._changed()

    def measured(self, at: Mapping[str, datetime], ieee: str) -> Measured:
        """Return when a table was read: exactly, or at least before X-ray listened."""
        if (moment := at.get(ieee)) is not None:
            return Measured(moment, exact=True)
        return Measured(self.since, exact=False)


def _node(nwk: int) -> str:
    """Return a node by its network address, for one nobody knows the IEEE of."""
    return f"0x{nwk:04x}"


class _Tables:
    """What zigpy's topology says at one moment, read once, by IEEE address."""

    def __init__(
        self, topology: Any, devices: list[Any], coordinator: str, scans: _Scans | None
    ) -> None:
        """Read the tables, from memory.

        Iterated, never looked up by key: both are defaultdicts, and a lookup
        adds an empty table for a node zigpy never scanned. ZHA's own
        `zha/devices` does exactly that, for every device.
        """
        self.coordinator = coordinator
        self._scans = scans
        #: Who each router hears, and how well.
        self.heard: dict[str, dict[str, Any]] = {
            str(router): {str(row.ieee): row for row in rows}
            for router, rows in topology.neighbors.items()
        }
        self.routes: dict[str, list[Any]] = {
            str(router): list(rows) for router, rows in topology.routes.items()
        }
        # Not a Green Power device: zigpy makes its address up from its own,
        # and it may be one a router has too.
        self._ieee_of = {
            int(device.nwk): str(device.ieee)
            for device in devices
            if hasattr(device, "is_router")
        }
        for rows in self.heard.values():
            for node, row in rows.items():
                self._ieee_of.setdefault(int(row.nwk), node)
        self._ieee_of[_COORDINATOR_NWK] = coordinator

    def heard_at(self, router: str) -> Measured:
        """Return when a router's neighbour table was read."""
        if self._scans is None:
            return UNKNOWN
        return self._scans.measured(self._scans.neighbours_at, router)

    def routed_at(self, router: str) -> Measured:
        """Return when a router's routing table was read."""
        if self._scans is None:
            return UNKNOWN
        return self._scans.measured(self._scans.routes_at, router)

    def row(self, router: str, node: str) -> Any:
        """Return how a router hears a node, None when it does not.

        Not a former child: that one left, and its row is an old one.
        """
        row = self.heard.get(router, {}).get(node)
        if row is None or row.relationship.name == _PREVIOUS_CHILD:
            return None
        return row

    def end_devices(self) -> set[str]:
        """Return the nodes some router hears as an end device."""
        return {
            node
            for rows in self.heard.values()
            for node, row in rows.items()
            if row.device_type.name == _END_DEVICE
        }

    def parents(self) -> dict[str, tuple[str, Any]]:
        """Return the parent of each end device, with the row it is a child in.

        An end device that moved to another parent can still be a child in
        the table of its old one, until that is read again. The table read
        last wins, then the one that hears it better.
        """
        parents: dict[str, tuple[str, Any]] = {}

        def rank(router: str, row: Any) -> tuple[bool, datetime, int]:
            when = self.heard_at(router)
            lowest = datetime.min.replace(tzinfo=UTC)
            return (when.exact, when.at or lowest, int(row.lqi))

        for router, rows in self.heard.items():
            for node, row in rows.items():
                if row.relationship.name != _CHILD:
                    continue
                if row.device_type.name != _END_DEVICE:
                    continue
                known = parents.get(node)
                if known is None or rank(router, row) > rank(*known):
                    parents[node] = (router, row)

        return parents

    def next_hop(self, router: str) -> tuple[str | None, bool]:
        """Return the node a router sends to on its way home, and if by its table.

        By its route to the coordinator. Without one, the coordinator itself
        when the two hear each other: a router sends to a neighbour directly.
        Not when the coordinator only remembers it as a child it had: that
        one left. None when nobody can tell.
        """
        for row in self.routes.get(router, ()):
            if int(row.DstNWK) == _COORDINATOR_NWK and row.RouteStatus.name == _ACTIVE:
                nwk = int(row.NextHop)
                return self._ieee_of.get(nwk, _node(nwk)), True

        coordinator = self.coordinator
        if (
            self.row(router, coordinator) is not None
            or self.row(coordinator, router) is not None
        ):
            return coordinator, False
        return None, False

    def hearing(self, taken: Iterable[tuple[str, str]]) -> Iterable[tuple[str, str]]:
        """Return the nodes that only hear each other, as node and who heard it.

        Once per pair, the better heard way round, the way Home Assistant's
        Matter integration does too. Not a former child: that one left. Not
        an end device that is a child: that is its route, or the old claim
        of a parent it left.
        """
        skip = {frozenset(pair) for pair in taken}
        best: dict[frozenset[str], tuple[str, str]] = {}
        for router, rows in self.heard.items():
            for node, row in rows.items():
                pair = frozenset((node, router))
                if len(pair) == 1 or pair in skip:
                    continue
                if row.relationship.name == _PREVIOUS_CHILD:
                    continue
                # A child is its parent's: a route, or an old claim.
                if row.relationship.name == _CHILD and row.device_type.name == (
                    _END_DEVICE
                ):
                    continue
                known = best.get(pair)
                if known is None or int(row.lqi) > int(
                    self.row(known[1], known[0]).lqi
                ):
                    best[pair] = (node, router)

        return best.values()


class ZhaLinks(LinkReader):
    """The Zigbee links of one ZHA network."""

    domain = ZHA
    protocol = PROTOCOL_ZIGBEE

    _scans: _Scans | None = None
    _topology: Any = None

    def _gateway_proxy(self) -> Any:
        """Return ZHA's gateway proxy of this entry.

        Kept in `hass.data["zha"]` while the entry is loaded
        (`components/zha/__init__.py`, `helpers.py` `get_zha_data`).
        """
        gateway_proxy = self.hass.data[ZHA].gateway_proxy
        if gateway_proxy is None or gateway_proxy.config_entry.entry_id != (
            self.entry.entry_id
        ):
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)
        return gateway_proxy

    @override
    @callback
    def async_start(self) -> None:
        """Listen for the scans zigpy runs by itself. Starts none."""
        topology = self._gateway_proxy().gateway.application_controller.topology
        scans = _Scans(topology, self.changed)
        topology.add_listener(scans)
        self._topology, self._scans = topology, scans

    @override
    @callback
    def async_stop(self) -> None:
        """Stop listening."""
        if self._topology is not None:
            self._topology.remove_listener(self._scans)
            self._topology = None

    @override
    async def async_read(self) -> Found:  # pylint: disable=too-many-locals
        """Return the links and signals ZHA knows right now.

        Read from memory in one go: nothing in here waits or sends.
        """
        gateway_proxy = self._gateway_proxy()
        topology = gateway_proxy.gateway.application_controller.topology
        devices = [proxy.device for proxy in gateway_proxy.device_proxies.values()]
        coordinator = next(
            (str(device.ieee) for device in devices if device.is_active_coordinator),
            None,
        )
        if coordinator is None:
            raise CouldNotReadError(PROBLEM_COULD_NOT_READ)

        # Not listening to this topology, like after a failed start: the
        # tables are there, but nobody knows how old they are.
        scans = self._scans if self._topology is topology else None
        tables = _Tables(topology, devices, coordinator, scans)

        links: dict[tuple[str, str], Link] = {}
        parents = tables.parents()
        for end_device, (parent, row) in parents.items():
            links[end_device, parent] = self._link(
                tables,
                end_device,
                parent,
                uses=True,
                known_from=KNOWN_CHILD,
                row=row,
                heard_by="to",
                measured=tables.heard_at(parent),
                sleeps=row.rx_on_when_idle.name == _ASLEEP_WHEN_IDLE,
            )

        # A router by what ZHA knows of it, or by a table of its own that
        # was read: ZHA's own lookups leave empty tables behind for every
        # device. Not one ZHA knows is no router, nor one a router hears as
        # an end device. A Green Power device has no `is_router` at all,
        # and routes nothing.
        is_router = {
            str(device.ieee): getattr(device, "is_router", False) for device in devices
        }
        routers = {node for node, router in is_router.items() if router}
        routers.update(node for node, rows in tables.heard.items() if rows)
        routers.update(node for node, rows in tables.routes.items() if rows)
        routers.difference_update(
            parents,
            {coordinator},
            (node for node, router in is_router.items() if router is False),
            (node for node in tables.end_devices() if not is_router.get(node)),
        )
        for router in routers:
            if (route := self._route_home(tables, router)) is not None:
                links[route.from_node, route.to_node] = route

        for node, router in tables.hearing(links):
            links[node, router] = self._link(
                tables,
                node,
                router,
                uses=False,
                known_from=KNOWN_HEARING,
                row=tables.row(router, node),
                heard_by="to",
                measured=tables.heard_at(router),
            )

        return Found(links=tuple(links.values()), signals=tuple(self._signals(devices)))

    def _route_home(self, tables: _Tables, router: str) -> Link | None:
        """Return the first hop of a router's route home, None when unknown.

        How well, by how the end nearer home hears the other, as that is the
        way a message goes. Else the other way round. Without a route in its
        table, worked out from who hears whom, and said so: the likely way.
        """
        next_hop, by_table = tables.next_hop(router)
        if next_hop is None:
            return None

        heard_by, row = "to", tables.row(next_hop, router)
        if row is None:
            heard_by, row = "from", tables.row(router, next_hop)

        # As old as the oldest of what it rests on.
        measured = [tables.routed_at(router)] if by_table else []
        if row is not None:
            measured.append(tables.heard_at(next_hop if heard_by == "to" else router))

        return self._link(
            tables,
            router,
            next_hop,
            uses=True,
            known_from=KNOWN_ROUTE_TABLE if by_table else KNOWN_HEARING,
            row=row,
            heard_by=heard_by if row is not None else None,
            measured=reduce(older, measured) if measured else UNKNOWN,
        )

    def _link(
        self, tables: _Tables, from_node: str, to_node: str, *, row: Any, **kwargs: Any
    ) -> Link:
        """Return a link of this network, how well by the row that says."""
        lqi = int(row.lqi) if row is not None else None
        return Link(
            protocol=PROTOCOL_ZIGBEE,
            source=ZHA,
            entry_id=self.entry.entry_id,
            from_node=from_node,
            to_node=to_node,
            from_device=self._device_of(from_node),
            to_device=self._device_of(to_node),
            strength=ZIGBEE_LQI.word(lqi),
            value=lqi,
            unit=ZIGBEE_LQI.unit if lqi is not None else None,
            to_home=to_node == tables.coordinator,
            **kwargs,
        )

    def _device_of(self, node: str) -> str | None:
        """Return the device ZHA registered for a node, by its IEEE address.

        ZHA gives each its IEEE address as identifier
        (`components/zha/helpers.py`, `_async_get_or_create_device_proxy`).
        """
        device = dr.async_get(self.hass).async_get_device_by_identifier(
            (ZHA, node), self.entry.entry_id
        )
        return device.id if device is not None else None

    def _signals(self, devices: Iterable[Any]) -> Iterable[Signal]:
        """Return how well each device's last message arrived at the coordinator."""
        for device in devices:
            if device.is_active_coordinator:
                continue

            lqi, rssi = device.lqi, device.rssi
            if lqi is None and rssi is None:
                continue

            node = str(device.ieee)
            last_seen = device.last_seen
            yield Signal(
                protocol=PROTOCOL_ZIGBEE,
                source=ZHA,
                entry_id=self.entry.entry_id,
                node=node,
                device=self._device_of(node),
                strength=ZIGBEE_LQI.word(lqi),
                value=lqi,
                unit=ZIGBEE_LQI.unit if lqi is not None else None,
                rssi=rssi,
                measured=(
                    Measured(datetime.fromtimestamp(last_seen, UTC), exact=True)
                    if last_seen
                    else UNKNOWN
                ),
            )

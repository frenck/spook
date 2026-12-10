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
- What the tables say becomes links by Zigbee's own rule, in `zigbee.py`,
  the same one Zigbee2MQTT's tables go through.
- How well a device's last message arrived is the last hop into the
  coordinator, not the device's own link. A signal, never a route.

Nothing here sends a frame, starts a scan, or wakes a device.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .link import (
    PROBLEM_COULD_NOT_READ,
    PROTOCOL_ZIGBEE,
    UNKNOWN,
    CouldNotReadError,
    Found,
    LinkReader,
    Measured,
    Signal,
)
from .zigbee import (
    ZIGBEE_LQI,
    Neighbour,
    Route,
    ZigbeeNetwork,
    ZigbeeTables,
    zigbee_links,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

ZHA: Final = "zha"

# What zigpy calls these, by name: Spook does not import zigpy, which is
# only there while ZHA is (`zigpy/zdo/types.py`). Its names of a node's
# relationship and type are the Zigbee specification's, the same as the
# rule's in `zigbee.py`.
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


def _tables(
    topology: Any, devices: list[Any], coordinator: str, scans: _Scans | None
) -> ZigbeeTables:
    """Return zigpy's tables at this moment, as the rows of Zigbee's rule.

    Read from memory. Iterated, never looked up by key: both are
    defaultdicts, and a lookup adds an empty table for a node zigpy never
    scanned. ZHA's own `zha/devices` does exactly that, for every device.
    """

    def heard_at(router: str) -> Measured:
        if scans is None:
            return UNKNOWN
        return scans.measured(scans.neighbours_at, router)

    def routed_at(router: str) -> Measured:
        if scans is None:
            return UNKNOWN
        return scans.measured(scans.routes_at, router)

    # Not a Green Power device: zigpy makes its address up from its own,
    # and it may be one a router has too.
    ieee_of = {
        int(device.nwk): str(device.ieee)
        for device in devices
        if hasattr(device, "is_router")
    }
    return ZigbeeTables(
        heard={
            str(router): {str(row.ieee): _neighbour(row) for row in rows}
            for router, rows in topology.neighbors.items()
        },
        routes={
            str(router): [_route(row) for row in rows]
            for router, rows in topology.routes.items()
        },
        ieee_of=ieee_of,
        coordinator=coordinator,
        heard_at=heard_at,
        routed_at=routed_at,
    )


def _neighbour(row: Any) -> Neighbour:
    """Return a row of zigpy's neighbour table as a row of Zigbee's rule."""
    return Neighbour(
        node=str(row.ieee),
        nwk=int(row.nwk),
        relationship=row.relationship.name,
        device_type=row.device_type.name,
        sleeps=row.rx_on_when_idle.name == _ASLEEP_WHEN_IDLE,
        lqi=int(row.lqi),
    )


def _route(row: Any) -> Route:
    """Return a row of zigpy's routing table as a row of Zigbee's rule."""
    return Route(
        destination=int(row.DstNWK),
        next_hop=int(row.NextHop),
        active=row.RouteStatus.name == _ACTIVE,
    )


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
    async def async_read(self) -> Found:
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
        tables = _tables(topology, devices, coordinator, scans)

        # A router by what ZHA knows of it. ZHA's own lookups leave empty
        # tables behind for every device, so a table only counts with rows.
        # A Green Power device has no `is_router` at all, and routes nothing.
        is_router = {
            str(device.ieee): getattr(device, "is_router", False) for device in devices
        }
        network = ZigbeeNetwork(
            source=ZHA, entry_id=self.entry.entry_id, device_of=self._device_of
        )
        links = zigbee_links(network, tables, is_router)

        return Found(links=tuple(links), signals=tuple(self._signals(devices)))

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

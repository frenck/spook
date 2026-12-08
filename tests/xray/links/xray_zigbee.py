"""A Zigbee network the way ZHA keeps one, for X-ray's link tests.

zigpy is real: its topology, and the neighbour and routing table rows a
scan fills it with. What ZHA wraps around zigpy is a stand-in at exactly
the boundary Spook reads: the gateway proxy in `hass.data["zha"]`, its
device proxies, and the few properties of a ZHA device read there. That
keeps a test to the tables it is about. The boundary itself is checked on
Home Assistant's own ZHA, set up for real, in
`tests/ectoplasms/zha/test_xray_links.py`, and pinned on its files in
`test_xray_links.py`.
"""

from __future__ import annotations

from dataclasses import dataclass
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
from zigpy.topology import Topology
import zigpy.types as t
import zigpy.zdo.types as zdo_t

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

COORDINATOR = "00:12:4b:00:00:00:00:01"

_PAN = t.ExtendedPanId.convert("dd:dd:dd:dd:dd:dd:dd:dd")
_KIND = {
    "coordinator": zdo_t.Neighbor.DeviceType.Coordinator,
    "router": zdo_t.Neighbor.DeviceType.Router,
    "end_device": zdo_t.Neighbor.DeviceType.EndDevice,
}


@dataclass
class ZhaDevice:  # pylint: disable=too-many-instance-attributes
    """What X-ray reads of a ZHA device (`zha/zigbee/device.py`)."""

    ieee: t.EUI64
    nwk: t.NWK
    is_active_coordinator: bool
    is_router: bool | None
    lqi: int | None = None
    rssi: int | None = None
    last_seen: float | None = None


@dataclass
class GreenPowerDevice:
    """What X-ray reads of a ZHA Green Power device: no `is_router` at all.

    ZHA's `GreenPowerDevice` is a `BaseDevice`, not a `ZigbeeDevice`.
    """

    ieee: t.EUI64
    nwk: t.NWK
    is_active_coordinator: bool = False
    lqi: int | None = None
    rssi: int | None = None
    last_seen: float | None = None


class Zigbee:  # pylint: disable=too-many-instance-attributes
    """A ZHA network: its entry, its gateway proxy, and zigpy's topology."""

    def __init__(self, hass: HomeAssistant, *, loaded: bool = True) -> None:
        """Set up the entry and the coordinator, with empty tables."""
        self.hass = hass
        self.entry = MockConfigEntry(domain="zha", title="Zigbee")
        self.entry.add_to_hass(hass)

        self.topology = Topology(SimpleNamespace())
        self.devices: dict[str, ZhaDevice] = {}
        self.nwk: dict[str, int] = {}
        self.proxies: dict[t.EUI64, Any] = {}
        self.gateway_proxy = SimpleNamespace(
            config_entry=self.entry,
            gateway=SimpleNamespace(
                application_controller=SimpleNamespace(topology=self.topology)
            ),
            device_proxies=self.proxies,
        )
        hass.data["zha"] = SimpleNamespace(gateway_proxy=self.gateway_proxy)
        self.coordinator = self.add(COORDINATOR, 0x0000, "coordinator", "Coordinator")

        # Loaded last, the way ZHA is: its gateway is there by then.
        if loaded:
            self.entry.mock_state(hass, ConfigEntryState.LOADED)

    def add(
        self,
        ieee: str,
        nwk: int,
        kind: str,
        name: str | None,
        **signal: Any,
    ) -> str | None:
        """Add a node, and its device unless it has no name. Return the device ID.

        Registered the way ZHA does: its IEEE address as identifier and as
        Zigbee connection (`components/zha/helpers.py`).
        """
        self.nwk[ieee] = nwk
        if name is None:
            return None

        device = ZhaDevice(
            ieee=t.EUI64.convert(ieee),
            nwk=t.NWK(nwk),
            is_active_coordinator=kind == "coordinator",
            is_router=kind != "end_device",
            **signal,
        )
        self.devices[ieee] = device
        self.proxies[device.ieee] = SimpleNamespace(device=device)
        return (
            dr.async_get(self.hass)
            .async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("zha", ieee)},
                connections={(dr.CONNECTION_ZIGBEE, ieee)},
                name=name,
            )
            .id
        )

    def add_green_power(self, ieee: str, nwk: int, name: str, lqi: int) -> str:
        """Add a Green Power switch, the way ZHA keeps one. Return the device ID."""
        self.nwk[ieee] = nwk
        device = GreenPowerDevice(ieee=t.EUI64.convert(ieee), nwk=t.NWK(nwk), lqi=lqi)
        self.proxies[device.ieee] = SimpleNamespace(device=device)
        return (
            dr.async_get(self.hass)
            .async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("zha", ieee)},
                name=name,
            )
            .id
        )

    def hears(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        router: str,
        ieee: str,
        lqi: int,
        *,
        kind: str = "router",
        relationship: str = "Sibling",
        sleeps: bool = False,
    ) -> None:
        """Put a row in a router's neighbour table, the way a scan leaves it."""
        on_when_idle = zdo_t.Neighbor.RxOnWhenIdle
        self.topology.neighbors[t.EUI64.convert(router)].append(
            zdo_t.Neighbor(
                extended_pan_id=_PAN,
                ieee=t.EUI64.convert(ieee),
                nwk=t.NWK(self.nwk[ieee]),
                device_type=_KIND[kind],
                rx_on_when_idle=on_when_idle.Off if sleeps else on_when_idle.On,
                relationship=zdo_t.Neighbor.Relationship[relationship],
                reserved1=0,
                permit_joining=zdo_t.Neighbor.PermitJoins.Unknown,
                reserved2=0,
                depth=1,
                lqi=lqi,
            )
        )

    def routes_home(self, router: str, next_hop: int, status: str = "Active") -> None:
        """Put a router's route to the coordinator in its routing table."""
        self.topology.routes[t.EUI64.convert(router)].append(
            zdo_t.Route(
                DstNWK=t.NWK(0x0000),
                RouteStatus=zdo_t.RouteStatus[status],
                MemoryConstrained=0,
                ManyToOne=1,
                RouteRecordRequired=0,
                Reserved=0,
                NextHop=t.NWK(next_hop),
            )
        )

    def scanned(self, router: str, *, failed: bool = False) -> None:
        """Tell the topology's listeners a router's tables were read, as zigpy does.

        A read that worked leaves new lists, of the same rows here. One that
        failed leaves the lists zigpy had, and tells all the same.
        """
        ieee = t.EUI64.convert(router)
        topology = self.topology
        if not failed:
            topology.neighbors[ieee] = list(topology.neighbors.get(ieee, []))
            topology.routes[ieee] = list(topology.routes.get(ieee, []))
        topology.listener_event("neighbors_updated", ieee, topology.neighbors.get(ieee))
        topology.listener_event("routes_updated", ieee, topology.routes.get(ieee))

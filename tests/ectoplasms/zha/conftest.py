"""Spook's ZHA tools, on Home Assistant's own integration.

A real config entry, set up the way Home Assistant does it, over a made-up
radio: zigpy's own application controller with nothing underneath it, the
way Home Assistant's own ZHA tests do it. ZHA, its gateway and its devices
are the real ones on top. What a device answers over the air is up to the
test.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
import time
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

from pytest_homeassistant.common import MockConfigEntry
from zigpy.application import ControllerApplication
import zigpy.backups
import zigpy.config
import zigpy.device
import zigpy.endpoint
from zigpy.profiles import zha as zha_profile
import zigpy.types
from zigpy.zcl.clusters.general import Basic, Groups, OnOff
from zigpy.zcl.clusters.measurement import TemperatureMeasurement
from zigpy.zcl import foundation
import zigpy.zdo.types as zdo_t

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from homeassistant.core import HomeAssistant

ZHA = "zha"

COORDINATOR = zigpy.types.EUI64.convert("00:15:8d:00:02:32:4f:32")
# A lamp on mains, that routes.
LAMP = zigpy.types.EUI64.convert("00:0d:6f:00:0a:90:69:01")
# A battery sensor that sleeps, an end device of the lamp.
SENSOR = zigpy.types.EUI64.convert("00:0d:6f:00:0a:90:69:02")
# A ceiling light the network lost two days ago.
CEILING = zigpy.types.EUI64.convert("00:0d:6f:00:0a:90:69:03")

# A router the lamp hears, which never joined this network.
STRANGER = zigpy.types.EUI64.convert("00:0d:6f:00:0a:90:69:99")

NWKS = {
    COORDINATOR: 0x0000,
    LAMP: 0x1A01,
    SENSOR: 0x2B02,
    CEILING: 0x3C03,
    STRANGER: 0x4D04,
}

# Node descriptors, as the devices tell them when they join. The third
# byte is what matters here: mains powered and listening, or neither.
ROUTER = b"\x01@\x8e7\x10\x7fd\x00\x00*d\x00\x00"
SLEEPY_END_DEVICE = b"\x02@\x807\x10\x7fd\x00\x00*d\x00\x00"

# What each device is, as an interview finds it.
DEVICES: dict[zigpy.types.EUI64, dict[str, Any]] = {
    LAMP: {
        "manufacturer": "Lamps & Co",
        "model": "Bulb",
        "node_descriptor": ROUTER,
        "device_type": zha_profile.DeviceType.ON_OFF_LIGHT,
        "in_clusters": [Basic.cluster_id, Groups.cluster_id, OnOff.cluster_id],
    },
    SENSOR: {
        "manufacturer": "Sensors & Co",
        "model": "Thermometer",
        "node_descriptor": SLEEPY_END_DEVICE,
        "device_type": zha_profile.DeviceType.TEMPERATURE_SENSOR,
        "in_clusters": [Basic.cluster_id, TemperatureMeasurement.cluster_id],
    },
    CEILING: {
        "manufacturer": "Lamps & Co",
        "model": "Ceiling",
        "node_descriptor": ROUTER,
        "device_type": zha_profile.DeviceType.ON_OFF_LIGHT,
        "in_clusters": [Basic.cluster_id, Groups.cluster_id, OnOff.cluster_id],
    },
}

# ZDO, the device object every Zigbee device answers on, and its bind.
ZDO_PROFILE = 0x0000
BIND_REQ = 0x0021

BACKUP_TIME = datetime(2026, 12, 1, 3, 0, tzinfo=UTC)


class FakeApplication(ControllerApplication):
    """A zigpy application controller without a radio under it."""

    async def connect(self) -> None:
        """Connect to nothing."""

    async def disconnect(self) -> None:
        """Disconnect from nothing."""

    async def start_network(self) -> None:
        """Start nothing."""

    async def force_remove(self, dev: zigpy.device.ZigbeeDevice) -> None:
        """Remove nothing."""

    async def add_endpoint(self, descriptor: zdo_t.SimpleDescriptor) -> None:
        """Add nothing."""

    async def send_packet(self, packet: zigpy.types.ZigbeePacket) -> None:
        """Send nothing."""

    async def permit_ncp(self, time_s: int = 60) -> None:
        """Permit nothing."""

    async def permit_with_link_key(
        self, node: zigpy.types.EUI64, link_key: zigpy.types.KeyData, time_s: int = 60
    ) -> None:
        """Permit nothing."""

    async def write_network_info(self, *, network_info: Any, node_info: Any) -> None:
        """Write nothing."""

    async def load_network_info(self, *, load_devices: bool = False) -> None:
        """Load nothing: the state is set up front."""

    async def reset_network_info(self) -> None:
        """Reset nothing."""

    def _persist_coordinator_model_strings_in_db(self) -> None:
        """Persist nothing: there is no database."""


def interview(device: zigpy.device.ZigbeeDevice) -> None:
    """Give a device what an interview finds on it."""
    found = DEVICES[device.ieee]
    device.manufacturer = found["manufacturer"]
    device.model = found["model"]
    device.node_desc = zdo_t.NodeDescriptor.deserialize(found["node_descriptor"])[0]

    endpoint = device.add_endpoint(1)
    endpoint.profile_id = zha_profile.PROFILE_ID
    endpoint.device_type = found["device_type"]
    for cluster_id in found["in_clusters"]:
        endpoint.add_input_cluster(cluster_id)
    endpoint.status = zigpy.endpoint.Status.ZDO_INIT

    device.status = zigpy.device.Status.ENDPOINTS_INIT


def _application() -> FakeApplication:
    """Return a network with a coordinator, a lamp, a sensor and a lost light."""
    application = FakeApplication(
        {
            zigpy.config.CONF_DATABASE: None,
            zigpy.config.CONF_DEVICE: {zigpy.config.CONF_DEVICE_PATH: "/dev/null"},
            zigpy.config.CONF_STARTUP_ENERGY_SCAN: False,
            zigpy.config.CONF_NWK_BACKUP_ENABLED: False,
            zigpy.config.CONF_TOPO_SCAN_ENABLED: False,
            zigpy.config.CONF_OTA: {zigpy.config.CONF_OTA_ENABLED: False},
        }
    )

    application.state.node_info.nwk = zigpy.types.NWK(0x0000)
    application.state.node_info.ieee = COORDINATOR
    application.state.node_info.manufacturer = "Radios & Co"
    application.state.node_info.model = "Stick"
    application.state.network_info.pan_id = zigpy.types.PanId(0x1A62)
    application.state.network_info.extended_pan_id = zigpy.types.ExtendedPanId.convert(
        "dd:dd:dd:dd:dd:dd:dd:dd"
    )
    application.state.network_info.channel = 15

    coordinator = application.add_device(ieee=COORDINATOR, nwk=0x0000)
    coordinator.node_desc = zdo_t.NodeDescriptor(
        logical_type=zdo_t.LogicalType.Coordinator,
        complex_descriptor_available=0,
        user_descriptor_available=0,
        reserved=0,
        aps_flags=0,
        frequency_band=zdo_t.NodeDescriptor.FrequencyBand.Freq2400MHz,
        mac_capability_flags=zdo_t.NodeDescriptor.MACCapabilityFlags.MainsPowered,
        manufacturer_code=0x1234,
        maximum_buffer_size=0,
        maximum_incoming_transfer_size=0,
        server_mask=0,
        maximum_outgoing_transfer_size=0,
        descriptor_capability_field=zdo_t.NodeDescriptor.DescriptorCapability.NONE,
    )
    coordinator.manufacturer = "Radios & Co"
    coordinator.model = "Stick"
    endpoint = coordinator.add_endpoint(1)
    endpoint.profile_id = zha_profile.PROFILE_ID
    endpoint.add_input_cluster(Basic.cluster_id)

    now = time.time()
    for ieee in DEVICES:
        device = zigpy.device.ZigbeeDevice(application, ieee, NWKS[ieee])
        interview(device)
        # Two days of silence: ZHA calls a device on mains gone after two hours.
        device.last_seen = now - 2 * 86400 if ieee == CEILING else now
        device.lqi = 120
        application.devices[ieee] = device

    application.backups.backups.append(
        zigpy.backups.NetworkBackup(backup_time=BACKUP_TIME)
    )
    _scan_topology(application)
    return application


def _neighbor(
    ieee: zigpy.types.EUI64,
    device_type: zdo_t.Neighbor.DeviceType,
    relationship: zdo_t.Neighbor.Relationship,
    depth: int,
    lqi: int,
) -> zdo_t.Neighbor:
    """Return one row of a neighbour table, as a router reports it."""
    return zdo_t.Neighbor(
        extended_pan_id=zigpy.types.ExtendedPanId.convert("dd:dd:dd:dd:dd:dd:dd:dd"),
        ieee=ieee,
        nwk=zigpy.types.NWK(NWKS[ieee]),
        device_type=device_type,
        rx_on_when_idle=(
            zdo_t.Neighbor.RxOnWhenIdle.Off
            if device_type == zdo_t.Neighbor.DeviceType.EndDevice
            else zdo_t.Neighbor.RxOnWhenIdle.On
        ),
        relationship=relationship,
        reserved1=0,
        permit_joining=zdo_t.Neighbor.PermitJoins.NotAccepting,
        reserved2=0,
        depth=depth,
        lqi=lqi,
    )


def _route(destination: int, next_hop: int) -> zdo_t.Route:
    """Return one row of a routing table, as a router reports it."""
    return zdo_t.Route(
        DstNWK=zigpy.types.NWK(destination),
        RouteStatus=zdo_t.RouteStatus.Active,
        MemoryConstrained=0,
        ManyToOne=0,
        RouteRecordRequired=0,
        Reserved=0,
        NextHop=zigpy.types.NWK(next_hop),
    )


def _scan_topology(application: FakeApplication) -> None:
    """Give the network what its last topology scan found.

    The lamp hangs off the coordinator, the sensor off the lamp, and the
    lamp hears a router the network does not know. Its routes go to the
    coordinator, and to an address nobody has.
    """
    topology = application.topology
    types = zdo_t.Neighbor.DeviceType
    relationships = zdo_t.Neighbor.Relationship

    topology.neighbors[LAMP] = [
        _neighbor(COORDINATOR, types.Coordinator, relationships.Parent, 0, 255),
        _neighbor(SENSOR, types.EndDevice, relationships.Child, 2, 160),
        _neighbor(STRANGER, types.Router, relationships.Sibling, 1, 40),
    ]
    topology.routes[LAMP] = [
        _route(0x0000, 0x0000),
        _route(0x5E05, NWKS[CEILING]),
    ]


@pytest.fixture
def application() -> FakeApplication:
    """Return the made-up network."""
    return _application()


@dataclass
class Radio:
    """What the devices answer over the air.

    Every request succeeds, unless the test says binds are refused. Kept
    per request, so a test can see what was asked.
    """

    refuse_binds: bool = False
    sent: list[tuple[int, int]] = field(default_factory=list)

    async def request(
        self, *, profile: int, cluster: int, data: bytes, **_kwargs: Any
    ) -> list[Any]:
        """Answer one request, as a device would. zigpy asks by keyword."""
        self.sent.append((profile, cluster))

        # ZDO, the device's own management, Bind_req among it.
        if profile == ZDO_PROFILE:
            if cluster == BIND_REQ and self.refuse_binds:
                return [zdo_t.Status.NOT_SUPPORTED]
            return [zdo_t.Status.SUCCESS]

        header, _ = foundation.ZCLHeader.deserialize(data)
        # zigpy builds its structs at runtime, which pylint cannot follow.
        # pylint: disable-next=no-member
        if header.command_id == foundation.GeneralCommand.Configure_Reporting:
            return [
                [
                    foundation.ConfigureReportingResponseRecord(
                        status=foundation.Status.SUCCESS
                    )
                ]
            ]
        return [foundation.Status.SUCCESS]

    def binds(self) -> int:
        """Return how many binds were asked for."""
        return self.sent.count((ZDO_PROFILE, BIND_REQ))


@pytest.fixture
def radio() -> Radio:
    """Return what the devices answer over the air."""
    return Radio()


@pytest.fixture
def make_zha(
    hass: HomeAssistant, application: FakeApplication, radio: Radio
) -> Iterator[Callable[[], Awaitable[MockConfigEntry]]]:
    """Return a way to set ZHA up, over the made-up network."""

    async def _make() -> MockConfigEntry:
        entry = MockConfigEntry(
            version=5,
            domain=ZHA,
            title="Zigbee",
            data={
                zigpy.config.CONF_DEVICE: {
                    zigpy.config.CONF_DEVICE_PATH: "/dev/ttyUSB0",
                    zigpy.config.CONF_DEVICE_BAUDRATE: 115200,
                    zigpy.config.CONF_DEVICE_FLOW_CONTROL: "hardware",
                },
                "radio_type": "ezsp",
            },
        )
        entry.add_to_hass(hass)
        assert await async_setup_component(hass, ZHA, {ZHA: {"enable_quirks": False}})
        await hass.async_block_till_done()
        assert entry.state is ConfigEntryState.LOADED
        return entry

    with (
        patch(
            "bellows.zigbee.application.ControllerApplication.new",
            return_value=application,
        ),
        patch(
            "zigpy.device.ZigbeeDevice.request",
            AsyncMock(side_effect=radio.request),
        ),
        patch("homeassistant.components.zha.radio_manager.CONNECT_DELAY_S", 0),
    ):
        yield _make


def device_id(hass: HomeAssistant, ieee: zigpy.types.EUI64) -> str:
    """Return the device registry ID of a Zigbee device."""
    identifier = (ZHA, str(ieee))
    return next(
        device.id
        for device in dr.async_get(hass).devices
        if identifier in device.identifiers
    )

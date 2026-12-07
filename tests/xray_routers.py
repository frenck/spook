"""Omada, Mikrotik and FRITZ!Box for the X-ray tests: plain objects, their shapes.

Spook installs none of their libraries, and the readers never import them:
they read by attribute name. So what is here has the attributes Home
Assistant's integrations keep, and no more than the readers touch.

The same home for all three: a laptop and a printer Home Assistant has a
device for, and a phone it has none for.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

LAPTOP: Final = "aa:00:00:00:00:01"
PRINTER: Final = "aa:00:00:00:00:02"
PHONE: Final = "aa:00:00:00:00:03"
ACCESS_POINT: Final = "bb:00:00:00:00:01"

# What the router calls the phone: never in what a reader answers.
PHONE_NAME: Final = "Jane's phone"

# What the FRITZ!Box mesh calls the box and a repeater.
BOX: Final = "FRITZ!Box 7590"
REPEATER: Final = "FRITZ!Repeater 3000"


# Each integration hangs its own attributes on it, like Mikrotik its API.
@dataclass
class Coordinator:  # pylint: disable=too-many-instance-attributes
    """A coordinator of Home Assistant: what it holds, and who listens."""

    data: Any = None
    last_update_success: bool = True
    listeners: list[Callable[[], None]] = field(default_factory=list)

    def async_add_listener(self, callback: Callable[[], None]) -> Callable[[], None]:
        """Listen for a poll, and return how to stop."""
        self.listeners.append(callback)
        return lambda: self.listeners.remove(callback)

    def polled(self) -> None:
        """Tell everyone listening it polled."""
        for callback in list(self.listeners):
            callback()


def _register(
    hass: HomeAssistant, entry: MockConfigEntry, macs: tuple[str, ...]
) -> dict[str, str]:
    """Register a device per MAC address, the way the trackers do."""
    registry = dr.async_get(hass)
    return {
        mac: registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            connections={(dr.CONNECTION_NETWORK_MAC, mac)},
            name=mac,
        ).id
        for mac in macs
    }


# The library's base: the properties are its subclasses'.
# pylint: disable-next=too-few-public-methods
class OmadaApiData:
    """A `tplink_omada_client` object: properties over what the controller said."""

    def __init__(self, data: dict[str, Any]) -> None:
        """Keep what the controller said."""
        self._data = data


class OmadaWirelessClient(OmadaApiData):
    """A Wi-Fi client, the way `tplink_omada_client` gives one."""

    @property
    def mac(self) -> str:
        """Return its MAC address, the controller's way: with dashes."""
        return self._data["mac"]

    @property
    def ap_mac(self) -> str:
        """Return the MAC address of the access point it is on."""
        return self._data["apMac"]

    @property
    def rssi(self) -> int:
        """Return how well the access point hears it, in dBm."""
        return self._data["rssi"]

    @property
    def last_seen(self) -> float:
        """Return when the controller last saw it, in epoch seconds."""
        return self._data["lastSeen"] / 1000

    @property
    def is_active(self) -> bool:
        """Return whether it is connected now."""
        return self._data["active"]


class OmadaListDevice(OmadaApiData):
    """An Omada device, the way `tplink_omada_client` gives one."""

    @property
    def mac(self) -> str:
        """Return its MAC address."""
        return self._data["mac"]

    @property
    def name(self) -> str:
        """Return what the controller calls it."""
        return self._data.get("name", self.mac)


def omada_client(
    mac: str, *, rssi: int | None = -55, active: bool = True
) -> OmadaWirelessClient:
    """Return a Wi-Fi client on the access point, seen ten seconds ago."""
    data: dict[str, Any] = {
        "mac": mac.upper().replace(":", "-"),
        "apMac": ACCESS_POINT.upper().replace(":", "-"),
        "lastSeen": (dt_util.utcnow() - timedelta(seconds=10)).timestamp() * 1000,
        "active": active,
        "name": mac,
    }
    if rssi is not None:
        data["rssi"] = rssi
    return OmadaWirelessClient(data)


# A stand-in holds its parts, and does nothing itself.
# pylint: disable-next=too-few-public-methods
class Omada:
    """An Omada site: its entry, its controller, and its devices registered."""

    def __init__(
        self,
        hass: HomeAssistant,
        clients: list[OmadaWirelessClient] | None = None,
        registered: tuple[str, ...] = (LAPTOP, ACCESS_POINT),
    ) -> None:
        """Set up the entry, register the devices Home Assistant has, then load."""
        if clients is None:
            clients = [omada_client(LAPTOP), omada_client(PHONE, rssi=-80)]
        self.entry = MockConfigEntry(domain="tplink_omada", title="Home")
        self.entry.add_to_hass(hass)
        self.clients = Coordinator({each.mac: each for each in clients})
        self.omada_devices = Coordinator(
            {
                ACCESS_POINT: OmadaListDevice(
                    {"mac": ACCESS_POINT.upper().replace(":", "-"), "name": "Hall"}
                )
            }
        )
        # What the reader reads of Home Assistant's `OmadaSiteController`.
        self.controller = SimpleNamespace(
            clients_coordinator=self.clients, devices_coordinator=self.omada_devices
        )
        self.entry.runtime_data = self.controller
        self.devices = _register(hass, self.entry, registered)
        self.entry.mock_state(hass, ConfigEntryState.LOADED)


@dataclass
class MikrotikDevice:
    """A client of the router, the way the integration's `Device` keeps it."""

    mac: str
    last_seen: datetime | None
    _wireless_params: dict[str, Any] = field(default_factory=dict)


def mikrotik_client(
    mac: str, wireless: dict[str, Any] | None, *, seen: timedelta = timedelta(0)
) -> MikrotikDevice:
    """Return a client, seen `seen` ago, on the Wi-Fi when it has `wireless`."""
    return MikrotikDevice(
        mac=mac.upper(),
        last_seen=dt_util.utcnow() - seen,
        _wireless_params=wireless or {},
    )


# A stand-in holds its parts, and does nothing itself.
# pylint: disable-next=too-few-public-methods
class Mikrotik:
    """A Mikrotik router: its entry, its coordinator, and its devices registered."""

    SERIAL: Final = "HE408PX4ZDH"

    def __init__(
        self,
        hass: HomeAssistant,
        clients: list[MikrotikDevice] | None = None,
        *,
        router_registered: bool = True,
    ) -> None:
        """Set up the entry, register the router and the laptop, then load."""
        if clients is None:
            clients = [
                mikrotik_client(LAPTOP, {"signal-strength": "-55@HT20-7"}),
                mikrotik_client(PRINTER, None),
                mikrotik_client(PHONE, {"signal": -80}),
            ]
        self.entry = MockConfigEntry(domain="mikrotik", title="Home")
        self.entry.add_to_hass(hass)
        # What the reader reads of Home Assistant's coordinator.
        self.coordinator = Coordinator()
        self.coordinator.api = SimpleNamespace(
            devices={each.mac: each for each in clients}, force_dhcp=False
        )
        self.coordinator.serial_num = self.SERIAL
        self.coordinator.hostname = "Core router"
        # Its own rule (`components/mikrotik/coordinator.py`): seen within
        # the detection time, 300 seconds by default.
        self.coordinator.is_client_connected = lambda device: bool(
            device.last_seen
            and dt_util.utcnow() - device.last_seen < timedelta(seconds=300)
        )
        self.entry.runtime_data = self.coordinator
        self.devices = _register(hass, self.entry, (LAPTOP, PRINTER))
        self.router = None
        if router_registered:
            # The way Home Assistant registers the router: by its serial.
            self.router = (
                dr.async_get(hass)
                .async_get_or_create(
                    config_entry_id=self.entry.entry_id,
                    identifiers={("mikrotik", self.SERIAL)},
                    name="Core router",
                )
                .id
            )
        self.entry.mock_state(hass, ConfigEntryState.LOADED)


def fritz_client(
    mac: str,
    connected_to: str = BOX,
    connection_type: str = "WLAN",
    *,
    signal: int | None = -55,
    connected: bool = True,
) -> SimpleNamespace:
    """Return a client the way the integration's `FritzDevice` keeps one."""
    return SimpleNamespace(
        mac_address=mac.upper(),
        is_connected=connected,
        connected_to=connected_to,
        connection_type=connection_type,
        link_info=(
            SimpleNamespace(signal_strength=signal)
            if connection_type == "WLAN"
            else None
        ),
        last_activity=dt_util.utcnow() if connected else None,
    )


# A stand-in holds its parts, and does nothing itself.
# pylint: disable-next=too-few-public-methods
class Fritz:
    """A FRITZ!Box: its entry, what it keeps, and its devices registered."""

    def __init__(
        self, hass: HomeAssistant, clients: list[SimpleNamespace] | None = None
    ) -> None:
        """Set up the entry, register the laptop and the printer, then load."""
        if clients is None:
            clients = [
                fritz_client(LAPTOP),
                fritz_client(PRINTER, connection_type="LAN"),
                fritz_client(PHONE, REPEATER, signal=-80),
            ]
        self.entry = MockConfigEntry(domain="fritz", title="FRITZ!Box 7590")
        self.entry.add_to_hass(hass)
        # What the reader reads of Home Assistant's `AvmWrapper`.
        self.wrapper = Coordinator()
        self.wrapper.devices = {each.mac_address: each for each in clients}
        self.wrapper.signal_device_update = f"fritz-device-update-{self.entry.entry_id}"
        # `MeshRoles`, a `StrEnum`: the box leads the mesh.
        self.wrapper.mesh_role = "master"
        self.entry.runtime_data = self.wrapper
        self.devices = _register(hass, self.entry, (LAPTOP, PRINTER))
        self.entry.mock_state(hass, ConfigEntryState.LOADED)

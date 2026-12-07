"""A UniFi Network site for the X-ray tests: plain objects, the shape `aiounifi` gives.

Spook does not install `aiounifi`, and the reader never imports it: it
reads by attribute name. So the clients and devices here are plain objects
with the attributes Home Assistant's UniFi integration reads, and the hub is
no more than what the reader touches.

The office: a laptop on the hallway access point, a printer on port 7 of
the switch, the access point on port 1 of the switch, the switch on port 2
of the gateway, and a mesh access point in the garden over the air. Two
phones on the hallway access point Home Assistant has no device for.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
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
OTHER_PHONE: Final = "aa:00:00:00:00:04"
THIRD_PHONE: Final = "aa:00:00:00:00:05"
HALLWAY_AP: Final = "bb:00:00:00:00:01"
SWITCH: Final = "bb:00:00:00:00:02"
GATEWAY: Final = "bb:00:00:00:00:03"
GARDEN_AP: Final = "bb:00:00:00:00:04"

# What the controller calls the phones: never in what the reader answers.
PHONE_NAMES: Final = ("Jane's phone", "janes-iphone")

# Home Assistant's own default (`components/unifi/const.py`).
DETECTION_TIME: Final = timedelta(seconds=300)


def client(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    mac: str,
    *,
    access_point: str = "",
    switch: str = "",
    port: int | None = None,
    signal: int | None = None,
    seen: timedelta = timedelta(seconds=10),
    name: str | None = None,
) -> SimpleNamespace:
    """Return a client, the way `aiounifi` gives one.

    Wired when it names a switch. `seen` is how long ago the controller saw
    it last.
    """
    raw: dict[str, Any] = {"mac": mac, "hostname": name or mac}
    if signal is not None:
        raw["signal"] = signal
    return SimpleNamespace(
        mac=mac,
        is_wired=bool(switch),
        access_point_mac=access_point,
        switch_mac=switch,
        switch_port=port,
        last_seen=int((dt_util.utcnow() - seen).timestamp()),
        hostname=name,
        name=name,
        raw=raw,
    )


def unifi_device(
    mac: str,
    name: str,
    *,
    uplink: dict[str, Any] | None = None,
    state: int = 1,
) -> SimpleNamespace:
    """Return a UniFi device, the way `aiounifi` gives one."""
    raw: dict[str, Any] = {"mac": mac, "name": name}
    if uplink is not None:
        raw["uplink"] = uplink
    return SimpleNamespace(
        mac=mac,
        name=name,
        state=state,
        last_seen=int((dt_util.utcnow() - timedelta(seconds=5)).timestamp()),
        raw=raw,
    )


def cable(to: str, port: int) -> dict[str, Any]:
    """Return an uplink by cable to a port of another UniFi device."""
    return {"type": "wire", "uplink_mac": to, "uplink_remote_port": port, "up": True}


def office() -> tuple[list[SimpleNamespace], list[SimpleNamespace]]:
    """Return the office's clients and its UniFi devices."""
    return (
        [
            client(LAPTOP, access_point=HALLWAY_AP, signal=-55),
            client(PRINTER, switch=SWITCH, port=7),
            client(PHONE, access_point=HALLWAY_AP, signal=-60, name=PHONE_NAMES[0]),
            client(
                OTHER_PHONE, access_point=HALLWAY_AP, signal=-80, name=PHONE_NAMES[1]
            ),
        ],
        [
            unifi_device(HALLWAY_AP, "Hallway AP", uplink=cable(SWITCH, 1)),
            unifi_device(SWITCH, "Office switch", uplink=cable(GATEWAY, 2)),
            # The gateway's uplink is the internet: no telemetry of one.
            unifi_device(GATEWAY, "Gateway"),
            unifi_device(
                GARDEN_AP,
                "Garden AP",
                uplink={"type": "wireless", "uplink_mac": HALLWAY_AP, "up": True},
            ),
        ],
    )


@dataclass
class Handler:
    """One of `aiounifi`'s handlers: what it holds, and who listens."""

    items: dict[str, Any]
    listeners: list[Callable[..., None]] = field(default_factory=list)

    def values(self) -> list[Any]:
        """Return everything it holds."""
        return list(self.items.values())

    def subscribe(self, callback: Callable[..., None]) -> Callable[[], None]:
        """Listen for changes, and return how to stop."""
        self.listeners.append(callback)
        return lambda: self.listeners.remove(callback)

    def changed(self, obj_id: str) -> None:
        """Tell everyone listening one of its objects changed."""
        for callback in list(self.listeners):
            callback("changed", obj_id)


# A stand-in holds its parts, and does nothing itself.
# pylint: disable-next=too-few-public-methods
class Unifi:
    """A UniFi Network site: its entry, its hub, and its devices registered."""

    def __init__(  # noqa: PLR0913 # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        *,
        clients: list[SimpleNamespace] | None = None,
        unifi_devices: list[SimpleNamespace] | None = None,
        wireless: set[str] | None = None,
        ignore_wired_bug: bool = False,
        registered: tuple[str, ...] = (
            LAPTOP,
            PRINTER,
            HALLWAY_AP,
            SWITCH,
            GATEWAY,
            GARDEN_AP,
        ),
    ) -> None:
        """Set up the entry, register the devices Home Assistant has, then load.

        The phones are not registered: Home Assistant has no device for them.
        """
        if clients is None or unifi_devices is None:
            clients, unifi_devices = office()
        self.hass = hass
        self.entry = MockConfigEntry(domain="unifi", title="Home")
        self.entry.add_to_hass(hass)
        self.clients = Handler({each.mac: each for each in clients})
        self.unifi_devices = Handler({each.mac: each for each in unifi_devices})
        # What the reader reads of Home Assistant's `UnifiHub`.
        self.hub = SimpleNamespace(
            available=True,
            signal_reachable=f"unifi-reachable-{self.entry.entry_id}",
            api=SimpleNamespace(clients=self.clients, devices=self.unifi_devices),
            config=SimpleNamespace(
                option_detection_time=DETECTION_TIME,
                option_ignore_wired_bug=ignore_wired_bug,
            ),
            entity_loader=SimpleNamespace(
                wireless_clients=SimpleNamespace(
                    is_wireless=lambda each: each.mac in (wireless or set())
                )
            ),
        )
        self.entry.runtime_data = self.hub

        # The way Home Assistant registers them (`components/unifi/entity.py`):
        # by the MAC address as a connection.
        registry = dr.async_get(hass)
        self.devices = {
            mac: registry.async_get_or_create(
                config_entry_id=self.entry.entry_id,
                connections={(dr.CONNECTION_NETWORK_MAC, mac)},
                name=mac,
            ).id
            for mac in registered
        }

        self.entry.mock_state(hass, ConfigEntryState.LOADED)

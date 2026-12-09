"""A stand-in for UniFi Network, for the X-ray screenshots on spook.boo. Not UniFi.

It talks to no controller. It holds one site in memory, in the shape
Spook's own UniFi reader reads (`custom_components/spook/xray/links/unifi.py`):
the hub on `entry.runtime_data`, with `aiounifi`'s clients and devices on it.
A client sits on an access point with how well it hears it, or on a switch
port. A UniFi device hangs on the one above it. So the Wi-Fi and the cable
in the pictures come from Spook's own reader, the way they do in a real
home. The devices come from `screenshots_home`.
"""

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


class _Handler:
    """One of `aiounifi`'s handlers: what it holds, and who listens."""

    def __init__(self, held: list[SimpleNamespace]) -> None:
        """Hold these."""
        self._held = held

    def values(self) -> list[SimpleNamespace]:
        """Return what it holds."""
        return self._held

    def subscribe(self, _callback: Any) -> Any:
        """Listen for changes. Nothing here changes."""
        return lambda: None


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Hold the site, and make its devices."""
    home = hass.data["screenshots_home"]
    every = [*home.unifi, *home.clients]
    mac = {
        device.name: f"02:00:00:00:00:{index + 1:02x}"
        for index, device in enumerate(every)
    }

    unifi_devices = []
    for device in home.unifi:
        raw: dict[str, Any] = {"mac": mac[device.name], "name": device.name}
        if device.via is not None:
            raw["uplink"] = {
                "type": "wire",
                "uplink_mac": mac[device.via],
                "uplink_remote_port": device.port,
                "up": True,
            }
        unifi_devices.append(
            home.seen(1, mac=mac[device.name], name=device.name, state=1, raw=raw)
        )

    # Plugged in a port, or on an access point with how well it hears them.
    # Then the phones and laptops Home Assistant has no device for.
    on_the_site = [
        (mac[device.name], device.via, device.port, device.heard)
        for device in home.clients
    ] + [
        (f"02:00:00:00:01:{index:02x}", via, None, heard)
        for index, (via, heard) in enumerate(home.phones)
    ]
    clients = [
        home.seen(
            1 + index % 4,
            mac=address,
            is_wired=port is not None,
            access_point_mac=mac[via] if port is None else "",
            switch_mac=mac[via] if port is not None else "",
            switch_port=port,
            raw={} if port is not None else {"signal": heard},
        )
        for index, (address, via, port, heard) in enumerate(on_the_site)
    ]

    home.add_devices(
        entry,
        (
            (device, {"connections": {(dr.CONNECTION_NETWORK_MAC, mac[device.name])}})
            for device in every
        ),
    )

    entry.runtime_data = SimpleNamespace(
        available=True,
        signal_reachable=f"unifi-reachable-{entry.entry_id}",
        api=SimpleNamespace(clients=_Handler(clients), devices=_Handler(unifi_devices)),
        config=SimpleNamespace(
            option_detection_time=timedelta(minutes=5),
            option_ignore_wired_bug=False,
        ),
        entity_loader=SimpleNamespace(
            wireless_clients=SimpleNamespace(is_wireless=lambda _client: False)
        ),
    )

    await hass.config_entries.async_forward_entry_setups(entry, home.platforms)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Let the site go."""
    return await hass.config_entries.async_unload_platforms(
        entry, hass.data["screenshots_home"].platforms
    )

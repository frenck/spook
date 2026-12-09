"""A stand-in for ZHA, for the X-ray screenshots on spook.boo. Not ZHA.

It talks to no radio. It holds a Zigbee network in memory, in the shape
Spook's own ZHA reader reads (`custom_components/spook/xray/links/zha.py`):
the gateway proxy in `hass.data["zha"]`, a device proxy per device, and
zigpy's topology with the neighbour and routing table of every router. So
the links in the pictures come from Spook's own reader, the way they do in a
real home. The devices come from `screenshots_home`.
"""

from __future__ import annotations

from collections import defaultdict
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

DOMAIN = "zha"


def _named(name: str) -> SimpleNamespace:
    """Return a value of one of zigpy's enums: Spook reads them by name."""
    return SimpleNamespace(name=name)


class _Topology:
    """zigpy's topology: the tables of the last scan, and who listens for one."""

    def __init__(self) -> None:
        """Start with empty tables."""
        self.neighbors: dict[str, list[SimpleNamespace]] = defaultdict(list)
        self.routes: dict[str, list[SimpleNamespace]] = defaultdict(list)
        self._listeners: list[Any] = []

    def add_listener(self, listener: Any) -> None:
        """Hear about scans. This network never scans again."""
        self._listeners.append(listener)

    def remove_listener(self, listener: Any) -> None:
        """Stop hearing about scans."""
        self._listeners.remove(listener)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Hold the network, and make its devices."""
    home = hass.data["screenshots_home"]
    # By its place in the list: the coordinator is 0x0000, like in every
    # Zigbee network.
    ieee = {
        device.name: f"00:15:8d:00:00:00:00:{index:02x}"
        for index, device in enumerate(home.zigbee)
    }
    nwk = {device.name: index for index, device in enumerate(home.zigbee)}

    home.add_devices(
        entry,
        (
            (
                device,
                {
                    "identifiers": {(DOMAIN, ieee[device.name])},
                    "via_device": (DOMAIN, ieee[home.coordinator])
                    if device.via is not None
                    else None,
                },
            )
            for device in home.zigbee
        ),
    )

    # A router is in its parent's neighbour table, and routes home through
    # it. An end device is a child in its parent's table, asleep when idle.
    topology = _Topology()
    for device in home.zigbee:
        if device.via is None:
            continue
        topology.neighbors[ieee[device.via]].append(
            SimpleNamespace(
                ieee=ieee[device.name],
                nwk=nwk[device.name],
                lqi=device.heard,
                relationship=_named("Sibling" if device.router else "Child"),
                device_type=_named("Router" if device.router else "EndDevice"),
                rx_on_when_idle=_named("On" if device.router else "Off"),
            )
        )
        if device.router:
            topology.routes[ieee[device.name]].append(
                SimpleNamespace(
                    DstNWK=0, NextHop=nwk[device.via], RouteStatus=_named("Active")
                )
            )

    # What ZHA keeps of each device: how well its last message arrived, and
    # when.
    registry = dr.async_get(hass)
    proxies = {}
    for index, device in enumerate(home.zigbee):
        found = registry.async_get_device_by_identifier(
            (DOMAIN, ieee[device.name]), entry.entry_id
        )
        proxies[ieee[device.name]] = SimpleNamespace(
            device_id=found.id if found else None,
            device=home.seen(
                2 + index % 9,
                ieee=ieee[device.name],
                nwk=nwk[device.name],
                is_router=device.router,
                is_active_coordinator=device.via is None,
                available=device.reachable,
                lqi=device.heard,
                rssi=None,
            ),
        )

    hass.data[DOMAIN] = SimpleNamespace(
        gateway_proxy=SimpleNamespace(
            config_entry=entry,
            gateway=SimpleNamespace(
                application_controller=SimpleNamespace(topology=topology)
            ),
            device_proxies=proxies,
        )
    )

    await hass.config_entries.async_forward_entry_setups(entry, home.platforms)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Let the network go."""
    hass.data.pop(DOMAIN, None)
    return await hass.config_entries.async_unload_platforms(
        entry, hass.data["screenshots_home"].platforms
    )

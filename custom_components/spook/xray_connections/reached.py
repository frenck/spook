"""Spook - Your homie. How Home Assistant reaches a device, and whether it is on this network.

Two facts, each from one source:

- `reached_over`: how Home Assistant reaches a device, from what its
  integration says of itself (`iot_class`). `cloud` through a cloud
  service, `local` without one. Local is not "on the network": a USB
  stick is local too.
- `on_network`: something says it has an address on this network. A MAC
  address or UPnP ID as its connection, or the address its integration
  entry talks to, when that is a private address or a `.local` name, the
  integration says it is about a single device (`integration_type`), and
  the entry has that one device. True or nothing, never false: no
  address says nothing.

A vacuum reached through its maker's cloud, that UniFi sees on the Wi-Fi,
is both: on this network, and reached through a cloud service.

Read from the registries and the integrations' manifests only. Network
discovery (DHCP, SSDP, Zeroconf) says nothing more here: what it matches a
device by is the same MAC address or UPnP ID the device already has.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
import ipaddress
from typing import TYPE_CHECKING, Final
from urllib.parse import urlsplit

from homeassistant.const import CONF_HOST, CONF_IP_ADDRESS, CONF_URL
from homeassistant.helpers import device_registry as dr
from homeassistant.loader import async_get_integrations

from ..xray_links import READERS

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ..xray import Model

LOCAL: Final = "local"
CLOUD: Final = "cloud"

# What an integration says of itself, and how Home Assistant reaches what
# it talks to. Anything else, like `calculated`, says neither.
_REACHED_OVER: Final = {
    "cloud_polling": CLOUD,
    "cloud_push": CLOUD,
    "local_polling": LOCAL,
    "local_push": LOCAL,
}
# The connections that are an address on this network.
_ON_THE_NETWORK: Final = frozenset({dr.CONNECTION_NETWORK_MAC, dr.CONNECTION_UPNP})
# Where an integration entry keeps the address of the device it talks to,
# the same keys as network discovery's `network_devices`.
_ADDRESS_KEYS: Final = (CONF_HOST, CONF_IP_ADDRESS, CONF_URL)
# An integration about a single device, like a plug: its entry's address is
# that device's (`manifest.json`, `integration_type`).
_ABOUT_ONE_DEVICE: Final = "device"


@dataclass(slots=True)
class Reached:
    """Per device something says it of: how it is reached, and if it is on this network."""

    reached_over: dict[str, str] = field(default_factory=dict)
    on_network: set[str] = field(default_factory=set)


def _host(value: object) -> str | None:
    """Return the host of an address an entry keeps: a name, an IP, or a URL."""
    if not isinstance(value, str) or not value:
        return None
    if "://" in value:
        return urlsplit(value).hostname
    # An IPv6 address with a port: in brackets.
    if value.startswith("["):
        return value[1:].split("]", 1)[0]
    # A host with a port, but not an IPv6 address.
    if value.count(":") == 1:
        return value.split(":", 1)[0]
    return value


def _on_this_network(host: str) -> bool:
    """Return whether an address is one of this network, never the internet.

    A private or link-local IP, or a `.local` name. Not this machine
    itself: that is where Home Assistant runs, not a device on the network.
    """
    if host.lower().rstrip(".").endswith(".local"):
        return True
    try:
        address = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return not address.is_loopback and (address.is_private or address.is_link_local)


def _entry_on_this_network(entry: ConfigEntry | None) -> bool:
    if entry is None:
        return False
    return any(
        (host := _host(entry.data.get(key))) is not None and _on_this_network(host)
        for key in _ADDRESS_KEYS
    )


async def async_reached(hass: HomeAssistant, model: Model) -> Reached:
    """Return how Home Assistant reaches each device, and which are on this network.

    Only devices that stand on their own: a device that hangs on a hub,
    like a Hue light, is reached through its hub, and a part of a device
    through that device. A service is no device on any network. A router's
    device for a client says only that it is on this network.
    """
    registry = dr.async_get(hass)
    standing = [
        (device, registered)
        for device in model.devices.values()
        if not device.service
        and device.hub_id is None
        and device.part_of is None
        and (registered := registry.async_get(device.id)) is not None
    ]

    # An entry's address is its device's only when the integration is about
    # a single device, like a plug, and the entry has one that stands on
    # its own. A hub or a service keeps the address of what it talks to: a
    # broker, or a server with a stick on USB behind it. A hub that is on
    # this network itself says so by its MAC address.
    standing_in = Counter(
        registered.config_entry_id
        for _device, registered in standing
        if registered.config_entry_id is not None
    )

    routers = {domain for domain, reader in READERS.items() if reader.router}
    domains = {device.integration for device, _registered in standing} - {None}
    found = {
        domain: integration
        for domain, integration in (await async_get_integrations(hass, domains)).items()
        if not isinstance(integration, BaseException)
    }
    reached_over = {
        domain: _REACHED_OVER[integration.iot_class]
        for domain, integration in found.items()
        if domain not in routers and integration.iot_class in _REACHED_OVER
    }
    about_one_device = {
        domain
        for domain, integration in found.items()
        if integration.integration_type == _ABOUT_ONE_DEVICE
    }

    reached = Reached()
    for device, registered in standing:
        if device.integration in reached_over:
            reached.reached_over[device.id] = reached_over[device.integration]

        entry = (
            hass.config_entries.async_get_entry(registered.config_entry_id)
            if registered.config_entry_id is not None
            else None
        )
        at_its_address = (
            entry is not None
            and entry.domain in about_one_device
            and standing_in[entry.entry_id] == 1
            and _entry_on_this_network(entry)
        )
        if at_its_address or any(
            kind in _ON_THE_NETWORK for kind, _value in registered.connections
        ):
            reached.on_network.add(device.id)

    return reached

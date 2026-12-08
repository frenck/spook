"""Spook - Your homie. The devices on the network, and whether Home Assistant knows them.

What network discovery heard comes per source: an address request over
DHCP, an announcement over SSDP, a service over Zeroconf. One device often
shows up in all three. This module puts what belongs together in one row,
by MAC address or IP address, and tells per row what Home Assistant
already has for it: a device, an integration entry, a discovery waiting to
be set up, or one somebody chose to ignore.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from ipaddress import ip_address
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

from homeassistant.config_entries import SOURCE_IGNORE
from homeassistant.const import CONF_HOST, CONF_IP_ADDRESS, CONF_URL
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.helpers.llm import format_short_ids

from ..base.core_compat import async_get_device_entries
from .network_sources import DHCP, SOURCES, SSDP, ZEROCONF, mac_or_none

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .network_sources import Sighting

# Where an integration entry keeps the address of the device it talks to.
_ADDRESS_KEYS = (CONF_HOST, CONF_IP_ADDRESS, CONF_URL)

# The web pages a device's configuration URL can point at on the network.
# A `homeassistant://` one is a page of Home Assistant itself.
_WEB_SCHEMES = frozenset({"http", "https"})


@dataclass(slots=True)
class NetworkDevice:
    """One device on the network, with every sighting of it."""

    sightings: list[Sighting] = field(default_factory=list)

    @property
    def ips(self) -> list[str]:
        """Return its IP addresses, in the order they sort in."""
        return sorted({ip for seen in self.sightings for ip in seen.ips}, key=ip_key)

    @property
    def macs(self) -> list[str]:
        """Return its MAC addresses."""
        return sorted({seen.mac for seen in self.sightings if seen.mac})

    @property
    def hostnames(self) -> list[str]:
        """Return the hostnames it goes by, DHCP's first."""
        names: dict[str, None] = {}
        for seen in sorted(self.sightings, key=lambda seen: SOURCES.index(seen.source)):
            if seen.hostname:
                names[seen.hostname] = None
        return list(names)

    @property
    def sources(self) -> list[str]:
        """Return the sources that heard it, in the order of the settings pages."""
        return [
            source
            for source in SOURCES
            if any(seen.source == source for seen in self.sightings)
        ]

    def first(self, attribute: str) -> str | None:
        """Return what the first source that knows tells, SSDP before Zeroconf.

        A UPnP description is written by the maker; a Zeroconf name is often
        the instance name, which is less of a name.
        """
        for source in (SSDP, ZEROCONF, DHCP):
            for seen in self.sightings:
                if seen.source == source and (value := getattr(seen, attribute)):
                    return str(value)
        return None


def ip_key(ip: str) -> tuple[int, int]:
    """Return how an IP address sorts: IPv4 first, then by its number."""
    address = ip_address(ip)
    return (address.version, int(address))


def _merged(sightings: Iterable[Sighting]) -> list[NetworkDevice]:
    """Return the sightings put together per device, by shared MAC or IP address.

    Each sighting joins every device it shares an address with, so a DHCP
    lease ties a Zeroconf service on that IP to the MAC address it came from.
    """
    parent: dict[int, int] = {}

    def _root(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    listed = list(sightings)
    owner: dict[str, int] = {}
    for index, seen in enumerate(listed):
        parent[index] = index
        keys = [f"ip:{ip}" for ip in seen.ips]
        if seen.mac:
            keys.append(f"mac:{seen.mac}")
        if seen.udn:
            keys.append(f"udn:{seen.udn}")
        for key in keys:
            if key in owner:
                parent[_root(index)] = _root(owner[key])
            else:
                owner[key] = index

    groups: dict[int, NetworkDevice] = defaultdict(NetworkDevice)
    for index, seen in enumerate(listed):
        groups[_root(index)].sightings.append(seen)
    return list(groups.values())


def _host(value: Any) -> str | None:
    """Return a host to compare by: lower case, without a trailing dot or .local."""
    if not isinstance(value, str) or not value.strip():
        return None

    host = value.strip()
    if "://" in host:
        host = urlsplit(host).hostname or ""
    host = host.casefold().rstrip(".").removesuffix(".local")
    return host or None


def _configuration_host(url: str | None) -> str | None:
    """Return the host of a device's configuration URL, when it is on the web."""
    if not url:
        return None
    try:
        scheme = urlsplit(url).scheme
    except ValueError:
        return None
    if scheme.casefold() not in _WEB_SCHEMES:
        return None
    return _host(url)


def _discovery_key(domain: str, key: Any) -> tuple[str, Any] | None:
    """Return a discovery key the way a sighting has it, to compare by."""
    if domain == DHCP:
        mac = mac_or_none(key)
        return (domain, mac) if mac else None
    if isinstance(key, list):
        key = tuple(key)
    return (domain, key)


# Indexes, and one question to ask them.
# pylint: disable-next=too-many-instance-attributes,too-few-public-methods
class Known:
    """What Home Assistant has that can point at a device on the network.

    Indexed once per answer, so every row is a few lookups.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Index the devices, the integration entries and the discoveries."""
        self._hass = hass
        self._areas = ar.async_get(hass)
        self._devices: dict[tuple[str, str], list[dr.DeviceEntry]] = defaultdict(list)
        self._devices_by_host: dict[str, list[dr.DeviceEntry]] = defaultdict(list)
        self._entries_by_host: dict[str, list[ConfigEntry]] = defaultdict(list)
        self._entries_by_key: dict[tuple[str, Any], list[ConfigEntry]] = defaultdict(
            list
        )
        self._flows_by_key: dict[tuple[str, Any], list[Any]] = defaultdict(list)

        self._index_devices()
        self._entry_ids = self._index_entries()
        self._flow_ids = self._index_flows()

    def _index_devices(self) -> None:
        """Index the devices by the MAC addresses and UPnP IDs they connect with.

        And by the host of their configuration URL: a device over MQTT, like
        an Itho fan, has no MAC address in the registry, but its web page is
        on its own IP address or hostname. A device behind a hub or bridge
        is left out of that: its page is often the hub's, and the address
        is the hub's, not its own.
        """
        for device in async_get_device_entries(dr.async_get(self._hass)):
            for kind, value in device.connections:
                if kind == dr.CONNECTION_NETWORK_MAC:
                    self._devices[(kind, dr.format_mac(value))].append(device)
                elif kind == dr.CONNECTION_UPNP:
                    self._devices[(kind, value)].append(device)

            if device.via_device_id is not None:
                continue
            if (host := _configuration_host(device.configuration_url)) is not None:
                self._devices_by_host[host].append(device)

    def _index_entries(self) -> dict[str, str]:
        """Index the entries by address and discovery, return their short IDs.

        Ignored ones too: an ignored discovery is an entry, with the key of
        what it ignores.
        """
        entries = self._hass.config_entries.async_entries(
            include_ignore=True, include_disabled=True
        )
        for entry in entries:
            for address in _ADDRESS_KEYS:
                if (host := _host(entry.data.get(address))) is not None:
                    self._entries_by_host[host].append(entry)
            for domain, keys in entry.discovery_keys.items():
                for key in keys:
                    if (found := _discovery_key(domain, key.key)) is not None:
                        self._entries_by_key[found].append(entry)

        return format_short_ids((entry.domain, entry.entry_id) for entry in entries)

    def _index_flows(self) -> dict[str, str]:
        """Index the discoveries in progress by key, return their short IDs."""
        flows = self._hass.config_entries.flow.async_progress()
        for flow in flows:
            if (key := flow["context"].get("discovery_key")) is None:
                continue
            if (found := _discovery_key(key.domain, key.key)) is not None:
                self._flows_by_key[found].append(flow)

        return format_short_ids((flow["handler"], flow["flow_id"]) for flow in flows)

    def _devices_of(
        self, network_device: NetworkDevice
    ) -> list[tuple[dr.DeviceEntry, str]]:
        """Return the devices Home Assistant has for it, and what matched each.

        By MAC address or UPnP ID first: those are the device's own. Then by
        the host of a configuration URL, its IP address or a hostname it
        goes by.
        """
        connections = [
            (dr.CONNECTION_NETWORK_MAC, mac) for mac in network_device.macs
        ] + [
            (dr.CONNECTION_UPNP, seen.udn)
            for seen in network_device.sightings
            if seen.udn
        ]
        devices = {
            device.id: (device, "connection")
            for connection in connections
            for device in self._devices.get(connection, ())
        }

        for host in _hosts(network_device):
            for device in self._devices_by_host.get(host, ()):
                devices.setdefault(device.id, (device, "configuration_url"))

        return list(devices.values())

    def _entries_of(self, network_device: NetworkDevice) -> list[ConfigEntry]:
        """Return the entries set up for its address, or made from its discovery."""
        entries = {
            entry.entry_id: entry
            for host in _hosts(network_device)
            for entry in self._entries_by_host.get(host, ())
        }
        entries.update(
            (entry.entry_id, entry)
            for key in _discovery_keys(network_device)
            for entry in self._entries_by_key.get(key, ())
        )
        return list(entries.values())

    def _flows_of(self, network_device: NetworkDevice) -> list[Any]:
        """Return the discoveries in progress for it."""
        flows = {
            flow["flow_id"]: flow
            for key in _discovery_keys(network_device)
            for flow in self._flows_by_key.get(key, ())
        }
        return list(flows.values())

    def _device_row(self, device: dr.DeviceEntry, matched_by: str) -> JsonObjectType:
        """Return a device Home Assistant has, by name, area and integration.

        Matched by its configuration URL, it says so: that is the address
        its web page is on, a good sign but not its own MAC address.
        """
        area = self._areas.async_get_area(device.area_id) if device.area_id else None
        entry = self._hass.config_entries.async_get_entry(device.config_entry_id)
        row: JsonObjectType = {
            "device_id": device.id,
            "name": device.name_by_user or device.name or device.id,
            "area": area.name if area else None,
            "integration": entry.domain if entry else None,
        }
        if matched_by != "connection":
            row["matched_by"] = matched_by
        return row

    def _entry_row(self, entry: ConfigEntry) -> JsonObjectType:
        """Return an integration entry, by the short ID the entry tools take."""
        return {
            "entry_id": self._entry_ids[entry.entry_id],
            "title": entry.title,
            "integration": entry.domain,
        }

    def describe(self, network_device: NetworkDevice) -> JsonObjectType:
        """Return what Home Assistant has for a device on the network.

        `known` is whether it is set up: a device in the registry, or an
        integration entry for its address or its discovery. A discovery
        waiting, or one ignored, is not.
        """
        devices = self._devices_of(network_device)
        entries = self._entries_of(network_device)
        set_up = [entry for entry in entries if entry.source != SOURCE_IGNORE]
        ignored = [entry for entry in entries if entry.source == SOURCE_IGNORE]
        flows = self._flows_of(network_device)

        described: JsonObjectType = {"known": bool(devices or set_up)}
        if devices:
            described["devices"] = [
                self._device_row(device, matched_by) for device, matched_by in devices
            ]
        if set_up:
            described["config_entries"] = [self._entry_row(entry) for entry in set_up]
        if flows:
            described["discovered"] = [
                {
                    "flow_id": self._flow_ids[flow["flow_id"]],
                    "integration": flow["handler"],
                }
                for flow in flows
            ]
        if ignored:
            described["ignored"] = [self._entry_row(entry) for entry in ignored]
        return described


def _hosts(network_device: NetworkDevice) -> set[str]:
    """Return the hosts it goes by, its IP addresses and hostnames, to compare by."""
    return {
        host
        for value in (*network_device.ips, *network_device.hostnames)
        if (host := _host(value)) is not None
    }


def _discovery_keys(network_device: NetworkDevice) -> set[tuple[str, Any]]:
    """Return the discovery keys Home Assistant would know it by."""
    return {
        seen.discovery_key
        for seen in network_device.sightings
        if seen.discovery_key is not None
    }


def network_devices(sightings: Iterable[Sighting]) -> list[NetworkDevice]:
    """Return the devices on the network, by IP address, the ones without last."""

    def _order(network_device: NetworkDevice) -> tuple[Any, ...]:
        if ips := network_device.ips:
            return (0, *ip_key(ips[0]), "")
        return (1, 0, 0, network_device.first("name") or ",".join(network_device.macs))

    return sorted(_merged(sightings), key=_order)


def device_row(known: Known, network_device: NetworkDevice) -> JsonObjectType:
    """Return one device on the network, as the answer lists it."""
    ips = network_device.ips
    macs = network_device.macs
    hostnames = network_device.hostnames
    row: JsonObjectType = {
        "ip": ips[0] if ips else None,
        "mac": macs[0] if macs else None,
        "hostname": hostnames[0] if hostnames else None,
        "name": network_device.first("name"),
        "manufacturer": network_device.first("manufacturer"),
        "model": network_device.first("model"),
        "sources": network_device.sources,
    }
    row = {key: value for key, value in row.items() if value is not None}

    # The rest only when there is more than one: most devices have one.
    if len(ips) > 1:
        row["ips"] = ips
    if len(macs) > 1:
        row["macs"] = macs

    row.update(known.describe(network_device))

    if upnp := [
        seen.details for seen in network_device.sightings if seen.source == SSDP
    ]:
        row["upnp"] = upnp
    if mdns := sorted(
        (seen.details for seen in network_device.sightings if seen.source == ZEROCONF),
        key=lambda details: (str(details["type"]), str(details["name"])),
    ):
        row["mdns"] = mdns
    return row


def matches(row: JsonObjectType, query: str) -> bool:
    """Return whether a row has the query in a name, address, maker or model."""
    texts: list[Any] = [
        row.get("ip"),
        row.get("mac"),
        row.get("hostname"),
        row.get("name"),
        row.get("manufacturer"),
        row.get("model"),
        *row.get("ips", ()),
        *row.get("macs", ()),
        *(device["name"] for device in row.get("devices", ())),
        *(service["name"] for service in row.get("mdns", ())),
    ]
    # A MAC address written another way, like with dashes, is the same one.
    if (mac := mac_or_none(query)) is not None and mac in {
        row.get("mac"),
        *row.get("macs", ()),
    }:
        return True

    needle = query.casefold()
    return any(needle in str(text).casefold() for text in texts if text)

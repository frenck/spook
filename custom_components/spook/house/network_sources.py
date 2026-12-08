"""Spook - Your homie. What Home Assistant's network discovery heard so far.

The same three lists Home Assistant shows under Network discovery in its
settings: the devices that asked for an address over DHCP, the ones that
announced themselves over SSDP (UPnP), and the services announced over
Zeroconf (mDNS). Read from what Home Assistant already heard, never by
asking the network again: a read here sends nothing.

DHCP has a public way to read it. SSDP and Zeroconf do not: their pages in
the UI read the scanner and the cache directly, and so does this module,
nowhere else in Spook. Every touch is fenced. When one moves, that source
says why it could not be read, and the other two still answer.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import ip_address
import re
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import urlsplit

from homeassistant.helpers.device_registry import format_mac

from ..const import LOGGER
from .integration_diagnostics import text_without_secrets, without_secrets

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

DHCP: Final = "dhcp"
SSDP: Final = "ssdp"
ZEROCONF: Final = "zeroconf"
SOURCES: Final = (DHCP, SSDP, ZEROCONF)

# What a moved or renamed internal of Home Assistant raises when touched.
_MOVED = (ImportError, AttributeError, KeyError, TypeError, ValueError)

# The DNS record kind and class Zeroconf keeps service pointers under.
_TYPE_PTR: Final = 12
_CLASS_IN: Final = 1

# A TXT record can say anything at any length. A few, short, is plenty to
# tell a device by, and keeps a busy network from flooding the answer.
_MAX_PROPERTIES: Final = 16
_MAX_PROPERTY_LENGTH: Final = 120

# The TXT keys devices use for who made them and what they are. The first
# one a device has wins.
_MANUFACTURER_KEYS: Final = ("manufacturer", "mf", "vendor", "usb_mfg")
_MODEL_KEYS: Final = ("model", "md", "modelid", "product", "ty", "usb_mdl")
_NAME_KEYS: Final = ("fn", "friendly_name", "friendlyname")
_MAC_KEYS: Final = ("mac", "macaddress", "mac_address")

_MAC: Final = re.compile(r"^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$")


@dataclass(slots=True)
# All one source tells of one device, in one place.
# pylint: disable-next=too-many-instance-attributes
class Sighting:
    """One device or service, as one source of network discovery heard it."""

    source: str
    ips: list[str] = field(default_factory=list)
    mac: str | None = None
    hostname: str | None = None
    name: str | None = None
    manufacturer: str | None = None
    model: str | None = None
    udn: str | None = None

    #: How Home Assistant keys a discovery from it: the integration that
    #: discovered it and its key, kept on the flows and entries it made.
    discovery_key: tuple[str, Any] | None = None

    #: What only this source tells, as it goes in the answer.
    details: JsonObjectType = field(default_factory=dict)


@dataclass(slots=True)
class Heard:
    """What each source heard, and why a source could not tell."""

    sightings: list[Sighting] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def mac_or_none(value: Any) -> str | None:
    """Return a MAC address the way the device registry keeps it, None if it is none."""
    if not isinstance(value, str):
        return None

    formatted = format_mac(value.strip())
    return formatted if _MAC.match(formatted) else None


def _ip_or_none(value: str | None) -> str | None:
    """Return an IP address as text, None when it is a hostname or nothing."""
    if not value:
        return None

    try:
        return str(ip_address(value.strip("[]")))
    except ValueError:
        return None


def _short(value: Any) -> str | None:
    """Return a text, without secrets and cut to a length a reader takes in."""
    if value is None:
        return None

    text = text_without_secrets(str(value))
    if len(text) > _MAX_PROPERTY_LENGTH:
        return f"{text[:_MAX_PROPERTY_LENGTH]}..."
    return text


def _not_loaded(source: str) -> str:
    """Return the note for a discovery integration that is not running."""
    return (
        f"{source}: Home Assistant's {source} integration is not loaded, so "
        "nothing was heard over it."
    )


def _changed(source: str, err: Exception) -> str:
    """Return the note for a source Spook could not read, and log why."""
    LOGGER.debug("Network devices cannot read %s discovery: %r", source, err)
    return (
        f"{source}: Spook could not read what Home Assistant heard over "
        f"{source}; Home Assistant may have changed how it keeps it."
    )


def _read_dhcp(hass: HomeAssistant, heard: Heard) -> None:
    """Add what Home Assistant's DHCP discovery saw: MAC, IP and hostname."""
    if DHCP not in hass.config.components:
        heard.notes.append(_not_loaded(DHCP))
        return

    try:
        # Imported here: it needs the DHCP integration's own requirements,
        # which are only there when that integration is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.dhcp import (  # noqa: PLC0415
            async_discovered_service_info,
        )

        infos = async_discovered_service_info(hass)
    except _MOVED as err:
        heard.notes.append(_changed(DHCP, err))
        return

    for info in infos:
        mac = mac_or_none(info.macaddress)
        heard.sightings.append(
            Sighting(
                source=DHCP,
                ips=[ip] if (ip := _ip_or_none(info.ip)) else [],
                mac=mac,
                hostname=info.hostname or None,
                discovery_key=(DHCP, mac) if mac else None,
            )
        )


def _ssdp_sighting(device: Any, descriptions: Any) -> Sighting:
    """Return one UPnP device, with what its description said if Home Assistant has it.

    Only a description Home Assistant fetched before: peeked at in its
    cache, never fetched here.
    """
    location: str | None = device.location
    description: Mapping[str, Any] = {}
    if descriptions is not None:
        _, cached = descriptions.peek_description_dict(location)
        description = cached or {}

    host = urlsplit(location).hostname if location else None
    udn = description.get("UDN") or device.udn
    return Sighting(
        source=SSDP,
        ips=[ip] if (ip := _ip_or_none(host)) else [],
        hostname=None if ip or not host else host,
        name=_short(description.get("friendlyName")),
        manufacturer=_short(description.get("manufacturer")),
        model=_short(description.get("modelName")),
        udn=udn,
        discovery_key=(SSDP, device.udn),
        details={
            "udn": udn,
            "location_host": host,
            "service_types": sorted(str(kind) for kind in device.all_combined_headers),
            "description_read": bool(description),
        },
    )


def _read_ssdp(hass: HomeAssistant, heard: Heard) -> None:
    """Add the UPnP devices Home Assistant's SSDP discovery heard."""
    if SSDP not in hass.config.components:
        heard.notes.append(_not_loaded(SSDP))
        return

    try:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.ssdp.const import (  # noqa: PLC0415
            DOMAIN,
            SSDP_SCANNER,
        )

        # What the SSDP page in the UI reads too. Its public helpers fetch
        # a description that is not cached yet, which is a network request.
        scanner = hass.data[DOMAIN][SSDP_SCANNER]
        # pylint: disable-next=protected-access
        devices = list(scanner._device_tracker.devices.values())  # noqa: SLF001
        # pylint: disable-next=protected-access
        descriptions = scanner._description_cache  # noqa: SLF001
        sightings = [_ssdp_sighting(device, descriptions) for device in devices]
    except _MOVED as err:
        heard.notes.append(_changed(SSDP, err))
        return

    heard.sightings.extend(sightings)


def _first(properties: Mapping[str, Any], keys: tuple[str, ...]) -> str | None:
    """Return the first of these TXT properties the service has a value for."""
    folded = {str(key).casefold(): value for key, value in properties.items()}
    for key in keys:
        if folded.get(key):
            return str(folded[key])
    return None


def _txt(properties: Mapping[str, Any]) -> JsonObjectType:
    """Return the TXT properties of a service, few, short and without secrets."""
    kept = {
        str(key): _short(value)
        for key, value in sorted(properties.items(), key=lambda item: str(item[0]))[
            :_MAX_PROPERTIES
        ]
    }
    return without_secrets(kept)


def _zeroconf_sighting(info: Any, ip_version_all: Any) -> Sighting:
    """Return one service a device announced over Zeroconf."""
    properties: Mapping[str, Any] = info.decoded_properties or {}
    service_type = info.type.removesuffix(".local.")
    instance = info.name.removesuffix(f".{info.type}")
    hostname = (info.server or "").rstrip(".") or None
    ips = [
        ip
        for address in info.ip_addresses_by_version(ip_version_all)
        if (ip := _ip_or_none(str(address)))
    ]
    return Sighting(
        source=ZEROCONF,
        ips=ips,
        mac=mac_or_none(_first(properties, _MAC_KEYS)),
        hostname=hostname,
        name=_short(_first(properties, _NAME_KEYS) or instance),
        manufacturer=_short(_first(properties, _MANUFACTURER_KEYS)),
        model=_short(_first(properties, _MODEL_KEYS)),
        discovery_key=(ZEROCONF, (info.type, info.name)),
        details={
            "name": _short(instance),
            "type": service_type,
            "port": info.port,
            "properties": _txt(properties),
        },
    )


def _zeroconf_from_cache(
    zeroconf: Any, service_types: list[str]
) -> tuple[list[Sighting], int]:
    """Return the services the cache resolves on its own, and how many it cannot.

    A service the cache cannot resolve yet is counted, not asked after:
    that would be a request on the network.
    """
    # Imported here: Zeroconf's library comes with Home Assistant's Zeroconf
    # integration, which is only there when that integration is.
    # pylint: disable=import-outside-toplevel
    from zeroconf import BadTypeInNameException, current_time_millis  # noqa: PLC0415
    from zeroconf.asyncio import AsyncServiceInfo, IPVersion  # noqa: PLC0415

    # pylint: enable=import-outside-toplevel
    now = current_time_millis()
    sightings: list[Sighting] = []
    unresolved = 0
    for service_type in service_types:
        for record in zeroconf.cache.async_all_by_details(
            service_type, _TYPE_PTR, _CLASS_IN
        ):
            try:
                info = AsyncServiceInfo(record.name, record.alias)
            except BadTypeInNameException:
                continue

            if not info.load_from_cache(zeroconf, now):
                unresolved += 1
                continue

            sightings.append(_zeroconf_sighting(info, IPVersion.All))

    return sightings, unresolved


def _read_zeroconf(hass: HomeAssistant, heard: Heard) -> None:
    """Add the services in Home Assistant's Zeroconf cache, for the types it browses."""
    if ZEROCONF not in hass.config.components:
        heard.notes.append(_not_loaded(ZEROCONF))
        return

    try:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.zeroconf.const import (  # noqa: PLC0415
            DATA_DISCOVERY,
            DATA_INSTANCE,
        )

        instance = hass.data.get(DATA_INSTANCE)
        discovery = hass.data.get(DATA_DISCOVERY)
        if instance is None or discovery is None:
            heard.notes.append(
                f"{ZEROCONF}: Home Assistant's Zeroconf discovery has not started "
                "yet, so nothing was heard over it."
            )
            return

        # The types Home Assistant browses for, the ones its Zeroconf page
        # in the UI lists too.
        sightings, unresolved = _zeroconf_from_cache(
            instance.zeroconf, list(discovery.zeroconf_types)
        )
    except _MOVED as err:
        heard.notes.append(_changed(ZEROCONF, err))
        return

    heard.sightings.extend(sightings)
    if unresolved:
        heard.notes.append(
            f"{ZEROCONF}: {unresolved} announced services are not resolved in "
            "Home Assistant's cache yet, and are left out. Spook does not ask "
            "the network for them."
        )


def read_network(hass: HomeAssistant) -> Heard:
    """Return what Home Assistant's network discovery heard, over every source.

    Always all three, also when the question is about one: the others tell
    who a device is, and whether Home Assistant knows it.
    """
    heard = Heard()
    _read_dhcp(hass, heard)
    _read_ssdp(hass, heard)
    _read_zeroconf(hass, heard)
    return heard

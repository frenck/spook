"""Spook - Your homie. The Zigbee devices a tool is aimed at.

The one place Spook's ZHA tools reach into the ZHA integration itself: the
gateway it keeps, the device proxies on it, and the zigpy network under
them. ZHA has no public way in to any of it. Kept here, so a change in ZHA
breaks one module, not each tool.

Spook's happiness reads the gateway too, for its check of offline devices,
in `happiness/sources/mesh.py`. That check reads Z-Wave JS next to it, and
says where it found each, so it keeps its own.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from zigpy.types import EUI64, NWK

    from homeassistant.components.zha.helpers import (
        ZHADeviceProxy,
        ZHAGatewayProxy,
    )
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# By value: importing the ZHA integration needs its library, which is only
# there once it is set up. Every tool module is imported when Spook sets
# up, whether ZHA is there or not. Its own code is imported in the
# functions below, which only run once it is.
ZHA_DOMAIN: Final = "zha"

# How ZHA names the logical type of a device, as Spook tells it.
_DEVICE_TYPES: Final = {
    "Coordinator": "coordinator",
    "Router": "router",
    "EndDevice": "end_device",
    "GreenPower": "green_power",
}

# How ZHA names a power source, as Spook tells it. ZHA only knows mains
# for sure: everything else is a battery, or not known.
_POWER_SOURCES: Final = {
    "Mains": "mains",
    "Battery or Unknown": "battery_or_unknown",
}


class DeviceNotFoundError(Exception):
    """The ZHA device of a device ID cannot be had. The message says why."""


@callback
def async_networks(hass: HomeAssistant) -> list[ConfigEntry[Any]]:
    """Return the config entries of ZHA, loaded or not.

    One that failed to set up is a network nobody can look at, which is
    worth telling. Disabled and ignored ones are not networks.
    """
    return hass.config_entries.async_entries(
        ZHA_DOMAIN, include_ignore=False, include_disabled=False
    )


@callback
def async_gateway_proxy(
    hass: HomeAssistant, entry: ConfigEntry[Any]
) -> ZHAGatewayProxy | None:
    """Return the gateway of a ZHA config entry, while it runs.

    None for an entry that is not loaded, or whose gateway is not there:
    there is nothing on it to read then.
    """
    if entry.state is not ConfigEntryState.LOADED:
        return None

    # Private: ZHA keeps its gateway in `hass.data`, behind this helper,
    # and offers no other way to it. Only asked of a loaded entry: the
    # helper puts an empty one in place when there is none.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zha.helpers import get_zha_data  # noqa: PLC0415

    gateway_proxy = get_zha_data(hass).gateway_proxy
    if gateway_proxy is None or gateway_proxy.config_entry.entry_id != entry.entry_id:
        return None
    return gateway_proxy


@callback
def async_running_gateway_proxy(hass: HomeAssistant) -> ZHAGatewayProxy | None:
    """Return the gateway of the ZHA network that runs, if one does."""
    for entry in async_networks(hass):
        if (gateway_proxy := async_gateway_proxy(hass, entry)) is not None:
            return gateway_proxy
    return None


@callback
def async_device_proxy(hass: HomeAssistant, device_id: str) -> ZHADeviceProxy:
    """Return the ZHA device of a device ID.

    Raises DeviceNotFoundError, saying why, for a device that is not there,
    not of ZHA, a ZHA group, on a network that does not run, or that the
    network does not know anymore.
    """
    # Private: the helpers ZHA's own actions and websocket commands find a
    # device with. Reading the IEEE address from the device identifiers
    # here would copy how ZHA writes them, groups included.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.zha.helpers import (  # noqa: PLC0415
        async_get_zha_device_proxy,
        async_is_zha_group_device,
    )

    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        msg = f"There is no device with ID {device_id}."
        raise DeviceNotFoundError(msg)
    if not any(domain == ZHA_DOMAIN for domain, *_ in device.identifiers):
        msg = f"Device {device_id} is not a Zigbee device of ZHA."
        raise DeviceNotFoundError(msg)

    if async_running_gateway_proxy(hass) is None:
        msg = (
            "Spook could not look at the Zigbee network: ZHA is not loaded, "
            "or has no gateway running."
        )
        raise DeviceNotFoundError(msg)

    if async_is_zha_group_device(hass, device_id):
        msg = (
            f"Device {device_id} is a ZHA group, not a Zigbee device: it has "
            "no radio of its own, no neighbours and nothing to configure."
        )
        raise DeviceNotFoundError(msg)

    try:
        return async_get_zha_device_proxy(hass, device_id)
    except (KeyError, StopIteration, ValueError) as err:
        msg = f"The Zigbee network does not know the device {device_id} anymore: {err}"
        raise DeviceNotFoundError(msg) from err


@callback
def async_describe(hass: HomeAssistant, proxy: ZHADeviceProxy) -> JsonObjectType:
    """Return who a device is: its device ID, name and IEEE address."""
    # A proxy gets its device ID once Home Assistant registered the device.
    # Until then, the property has nothing to hand out.
    try:
        device_id: str | None = proxy.device_id
    except AttributeError:
        device_id = None

    device = dr.async_get(hass).async_get(device_id) if device_id else None
    name = (device.name_by_user or device.name) if device else None

    described: JsonObjectType = {
        "name": name or proxy.device.name,
        "ieee": str(proxy.device.ieee),
    }
    if device_id is not None:
        described = {"device_id": device_id, **described}
    return described


def resolved_from(described: JsonObjectType, requested: str) -> JsonObjectType:
    """Return what to say when a device ID led to another device, or nothing.

    A child device, like one gang of a switch, is part of a Zigbee device:
    ZHA resolves it to the device it is part of, and that is what is read.
    """
    if described.get("device_id") == requested:
        return {}
    return {
        "requested_device_id": requested,
        "resolved_to_parent": (
            f"Device {requested} is part of this Zigbee device: ZHA "
            "resolves it to the device it is part of, so this is about that "
            "device."
        ),
    }


@callback
def async_device_row(hass: HomeAssistant, proxy: ZHADeviceProxy) -> JsonObjectType:
    """Return one device, compact: who, what it is, and how it is doing."""
    device = proxy.device
    row: JsonObjectType = {
        **async_describe(hass, proxy),
        "device_type": device_type(proxy),
        "power_source": _POWER_SOURCES.get(
            device.power_source, device.power_source.lower()
        ),
        "available": device.available,
    }
    if (last_seen := device.last_seen) is not None:
        row["last_seen"] = dt_util.utc_from_timestamp(last_seen).isoformat()
    if (lqi := device.lqi) is not None:
        row["lqi"] = lqi
    if (rssi := device.rssi) is not None:
        row["rssi"] = rssi
    return row


def device_type(proxy: ZHADeviceProxy) -> str:
    """Return the logical type of a device: coordinator, router, end device."""
    found = proxy.device.device_type
    return _DEVICE_TYPES.get(found, found.lower())


def is_active_coordinator(proxy: ZHADeviceProxy) -> bool:
    """Return whether a device is the coordinator: Home Assistant's own radio.

    The active one only, as ZHA itself tells them apart. One left over from
    a migration to another stick is a device like any other: it can be
    unavailable, and removed.
    """
    return proxy.device.is_active_coordinator


def network_summary(
    entry: ConfigEntry[Any], gateway_proxy: ZHAGatewayProxy
) -> JsonObjectType:
    """Return what the network tells about itself: radio, coordinator, channel."""
    # Private: zigpy's application controller is ZHA's own, on its gateway.
    # Its state and backups are zigpy's public models.
    application = gateway_proxy.gateway.application_controller
    node_info = application.state.node_info
    network_info = application.state.network_info

    coordinator: JsonObjectType = {"ieee": str(node_info.ieee)}
    if node_info.manufacturer:
        coordinator["manufacturer"] = node_info.manufacturer
    if node_info.model:
        coordinator["model"] = node_info.model

    summary: JsonObjectType = {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": "loaded",
        # Written by ZHA's config flow, the radio it set up with.
        "radio_type": entry.data.get("radio_type"),
        "coordinator": coordinator,
        "channel": int(network_info.channel),
        "pan_id": f"0x{int(network_info.pan_id):04X}",
        "extended_pan_id": str(network_info.extended_pan_id),
    }
    if (backup := application.backups.most_recent_backup()) is not None:
        summary["newest_backup"] = backup.backup_time.isoformat()
    return summary


def _named_by_ieee(
    hass: HomeAssistant, gateway_proxy: ZHAGatewayProxy, ieee: EUI64
) -> JsonObjectType:
    """Return a device of the network by its IEEE address, named where known."""
    if (proxy := gateway_proxy.device_proxies.get(ieee)) is not None:
        return async_describe(hass, proxy)
    return {"ieee": str(ieee)}


def _named_by_nwk(
    hass: HomeAssistant, gateway_proxy: ZHAGatewayProxy, nwk: NWK
) -> JsonObjectType:
    """Return a device of the network by its network address, named where known.

    A route names its hops by network address only. The address can be one
    the network gave to another device since: it is what zigpy knows now.
    """
    application = gateway_proxy.gateway.application_controller
    try:
        zigpy_device = application.get_device(nwk=nwk)
    except KeyError:
        return {"nwk": f"0x{int(nwk):04X}"}
    return {
        **_named_by_ieee(hass, gateway_proxy, zigpy_device.ieee),
        "nwk": f"0x{int(nwk):04X}",
    }


def neighbours(
    hass: HomeAssistant, gateway_proxy: ZHAGatewayProxy, ieee: EUI64
) -> list[JsonObjectType]:
    """Return the neighbours a device reported at the last topology scan.

    Read as zigpy keeps them. `.get`, not `[]`: the table is a defaultdict,
    and Spook asking for a device it never scanned should not add an empty
    table for it.
    """
    topology = gateway_proxy.gateway.application_controller.topology
    return [
        {
            **_named_by_ieee(hass, gateway_proxy, neighbor.ieee),
            "device_type": _DEVICE_TYPES.get(
                neighbor.device_type.name, neighbor.device_type.name.lower()
            ),
            "relationship": neighbor.relationship.name.lower(),
            "rx_on_when_idle": neighbor.rx_on_when_idle.name.lower(),
            "depth": int(neighbor.depth),
            "lqi": int(neighbor.lqi),
        }
        for neighbor in topology.neighbors.get(ieee, ())
    ]


def routes(
    hass: HomeAssistant, gateway_proxy: ZHAGatewayProxy, ieee: EUI64
) -> list[JsonObjectType]:
    """Return the routes a device reported at the last topology scan."""
    topology = gateway_proxy.gateway.application_controller.topology
    return [
        {
            "destination": _named_by_nwk(hass, gateway_proxy, route.DstNWK),
            "next_hop": _named_by_nwk(hass, gateway_proxy, route.NextHop),
            "status": route.RouteStatus.name.lower(),
        }
        for route in topology.routes.get(ieee, ())
    ]


def parent(
    hass: HomeAssistant, gateway_proxy: ZHAGatewayProxy, ieee: EUI64
) -> JsonObjectType | None:
    """Return the router an end device hangs off, as the topology tells it.

    Worked out, not read: zigpy keeps no parent per device. Its own table
    naming a parent settles it; else the table of a router naming it as its
    child. Tables are as old as the scan that found them: when more than one
    router names it, each is told, and which is its parent now is not.
    None when no table says either.
    """
    topology = gateway_proxy.gateway.application_controller.topology

    for neighbor in topology.neighbors.get(ieee, ()):
        if neighbor.relationship.name == "Parent":
            return {
                **_named_by_ieee(hass, gateway_proxy, neighbor.ieee),
                "derived_from": "its_own_neighbour_table",
            }

    routers = [
        router
        for router, table in topology.neighbors.items()
        if any(
            neighbor.ieee == ieee and neighbor.relationship.name == "Child"
            for neighbor in table
        )
    ]
    if not routers:
        return None

    if len(routers) == 1:
        return {
            **_named_by_ieee(hass, gateway_proxy, routers[0]),
            "derived_from": "neighbour_table_of_the_router",
        }

    return {
        "derived_from": "neighbour_tables_of_the_routers",
        "routers": [_named_by_ieee(hass, gateway_proxy, router) for router in routers],
        "note": (
            f"{len(routers)} routers list it as their child. A table can be "
            "out of date until the next topology scan, so which one it hangs "
            "off now is not known."
        ),
    }


def details(proxy: ZHADeviceProxy) -> JsonObjectType:
    """Return what a device is: manufacturer, model, quirk and endpoints.

    Read the way ZHA's own device page gets them, through `zha_device_info`,
    without the neighbours, routes and entities that builds along with them.
    """
    # pylint: disable-next=import-outside-toplevel
    from zha.zigbee.device import ZigbeeDevice  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from zigpy.profiles import PROFILES  # noqa: PLC0415

    info = proxy.device.device_info
    found: JsonObjectType = {
        "manufacturer": info.manufacturer,
        "model": info.model,
        "quirk_applied": info.quirk_applied,
    }
    if info.quirk_applied:
        found["quirk_class"] = info.quirk_class

    # Green Power devices have no endpoints. Endpoint 0 is ZDO, every
    # device's own management.
    endpoints = (
        proxy.device.device.endpoints.items()
        if isinstance(proxy.device, ZigbeeDevice)
        else ()
    )
    names = []
    for endpoint_id, endpoint in endpoints:
        if not endpoint_id:
            continue
        profile = PROFILES.get(endpoint.profile_id)
        if profile and endpoint.device_type is not None:
            names.append(profile.DeviceType(endpoint.device_type).name)
        else:
            names.append(
                f"unknown {endpoint.device_type} device_type of "
                f"0x{(endpoint.profile_id or 0xFFFF):04x} profile id"
            )
    if names:
        found["endpoint_names"] = names
    return found


def sleeps(proxy: ZHADeviceProxy) -> bool:
    """Return whether a device is an end device that does not listen while idle.

    From its node descriptor, as it told the network when it joined. Such a
    device only hears the network for a moment after it wakes up.
    """
    node_descriptor = getattr(proxy.device.device, "node_desc", None)
    return bool(
        node_descriptor is not None
        and node_descriptor.is_end_device
        and node_descriptor.is_receiver_on_when_idle is False
    )


def busy(proxy: ZHADeviceProxy) -> str | None:
    """Return why the device cannot be reconfigured right now, or None.

    zigpy skips a re-interview without a word while one of these is under
    way. Spook asks first, so it does not tell a skip as a failure.
    """
    zigpy_device = proxy.device.device
    if getattr(zigpy_device, "reinterviewing", False):
        return "It is being re-interviewed already."
    if getattr(zigpy_device, "initializing", False):
        return "It is still being set up after joining the network."
    if getattr(zigpy_device, "ota_in_progress", False):
        return "Its firmware is being updated."
    return None


def is_green_power(proxy: ZHADeviceProxy) -> bool:
    """Return whether a device is a Green Power device, which cannot be asked anything."""
    # pylint: disable-next=import-outside-toplevel
    from zha.zigbee.device import GreenPowerDevice  # noqa: PLC0415

    return isinstance(proxy.device, GreenPowerDevice)


@callback
def async_start_reconfigure(proxy: ZHADeviceProxy) -> None:
    """Start reconfiguring a device, the way the Reconfigure button does.

    The `zha/devices/reconfigure` websocket command starts the gateway's
    re-interview as a task of its own, and returns. So does this. ZHA
    interviews the device again, rebuilds it, then binds its clusters and
    sets up its reporting, in the background. It can take minutes.
    """
    gateway = proxy.gateway_proxy.gateway
    ieee = proxy.device.ieee
    proxy.gateway_proxy.hass.async_create_task(
        gateway.async_reinterview_device(ieee),
        f"Spook reconfigures Zigbee device {ieee}",
    )

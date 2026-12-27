"""Resolve ESPHome nodes from Home Assistant's device registry."""

from __future__ import annotations

from collections import Counter
import re
from typing import TYPE_CHECKING

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.hassio import is_hassio

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_DOMAIN = "esphome"
_MAC = re.compile(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}")
_NODE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?")


@callback
def async_nodes(hass: HomeAssistant) -> dict[str, str]:
    """Map physical device IDs to unambiguous ESPHome node names."""
    registry = dr.async_get(hass)
    entries = hass.config_entries.async_entries(_DOMAIN, include_ignore=False)
    names: Counter[str] = Counter()
    candidates: dict[str, str] = {}
    for entry in entries:
        # ESPHome persists DeviceInfo.name as device_name after verifying the
        # MAC. This survives disconnects and edits to the display name.
        name = entry.data.get("device_name")
        if not isinstance(name, str) or not _NODE.fullmatch(name):
            continue
        names[name] += 1
        mac = entry.unique_id
        if entry.disabled_by or not mac or not _MAC.fullmatch(mac):
            continue
        device = registry.async_get_device_by_connection(
            (dr.CONNECTION_NETWORK_MAC, mac), entry.entry_id
        )
        if (
            device is None
            or device.disabled_by
            or device.entry_type
            or device.via_device_id
        ):
            continue
        runtime = getattr(entry, "runtime_data", None)
        main_id = getattr(runtime, "main_device_entry_id", None)
        if main_id is not None and main_id != device.id:
            continue
        info = getattr(runtime, "device_info", None)
        if info is not None and (
            info.name != name or dr.format_mac(info.mac_address) != mac
        ):
            continue
        candidates[device.id] = name
    return {key: name for key, name in candidates.items() if names[name] == 1}


@callback
def async_builder_apps(hass: HomeAssistant, nodes: dict[str, str]) -> dict[str, str]:
    """Return only the app slug for nodes in the last successful dashboard poll."""
    if not nodes or not is_hassio(hass):
        return {}

    # The optional ESPHome client is available after integration setup. Ask
    # once for the coordinator so a failed refresh cannot expose stale links.
    try:
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.esphome.dashboard import (  # noqa: PLC0415
            async_get_dashboard,
        )

        dashboard = async_get_dashboard(hass)
    except ImportError, AttributeError, KeyError, TypeError:
        return {}

    if getattr(dashboard, "last_update_success", False) is not True:
        return {}
    slug = getattr(dashboard, "addon_slug", None)
    devices = getattr(dashboard, "data", None)
    if (
        not isinstance(slug, str)
        or not re.fullmatch(r"[a-z0-9]+_[a-z0-9_-]+", slug)
        or not isinstance(devices, dict)
    ):
        return {}
    return {
        device_id: slug
        for device_id, name in nodes.items()
        if isinstance(row := devices.get(name), dict) and row.get("name") == name
    }

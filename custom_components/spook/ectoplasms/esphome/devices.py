"""Spook - Your homie. The ESPHome devices a tool is aimed at.

The one place Spook's ESPHome tools reach into the ESPHome integration
itself: the runtime data it keeps on a config entry, with the API client
that talks to the device and what the device told about itself. ESPHome
has no public way in to any of it. Kept here, so a change in ESPHome
breaks one module, not each tool.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# By value: importing the ESPHome integration needs its library, which is
# only there once it is set up. Every tool module is imported when Spook
# sets up, whether ESPHome is there or not.
ESPHOME_DOMAIN: Final = "esphome"

# What a device tells about itself when it connects, as ESPHome's API
# client hands it over, and as Spook names it.
_DEVICE_INFO: Final = {
    "name": "name",
    "friendly_name": "friendly_name",
    "esphome_version": "esphome_version",
    "compilation_time": "compilation_time",
    "project_name": "project_name",
    "project_version": "project_version",
    "manufacturer": "manufacturer",
    "model": "model",
    "mac_address": "mac_address",
    "has_deep_sleep": "has_deep_sleep",
}


# What to say of a device someone disabled in Home Assistant: not a device
# to troubleshoot, but one put aside on purpose.
DISABLED: Final = (
    "The device is disabled in Home Assistant: someone put it aside on "
    "purpose. Ask the person before treating it as broken; enabling it "
    "again is on its device page."
)


class DeviceNotFoundError(Exception):
    """The ESPHome device of a device ID cannot be had. The message says why."""


@dataclass(frozen=True, slots=True)
class EsphomeDevice:
    """An ESPHome device: its config entry, and what ESPHome keeps of it.

    The runtime data is None for an entry that does not run, or when
    ESPHome keeps it in a way Spook does not know: problem says which.
    """

    entry: ConfigEntry[Any]
    runtime: Any
    problem: str | None


@callback
def async_entries(hass: HomeAssistant) -> list[ConfigEntry[Any]]:
    """Return the config entries of ESPHome, one per device, loaded or not.

    Disabled and ignored ones are not devices Home Assistant talks to.
    """
    return hass.config_entries.async_entries(
        ESPHOME_DOMAIN, include_ignore=False, include_disabled=False
    )


@callback
def async_device_of_entry(entry: ConfigEntry[Any]) -> EsphomeDevice:
    """Return the ESPHome device of a config entry, with its runtime data."""
    if entry.state is not ConfigEntryState.LOADED:
        return EsphomeDevice(
            entry,
            None,
            f"The ESPHome config entry is not loaded: it is {entry.state.value}.",
        )

    # Private: the runtime data is ESPHome's own, a dataclass of what it
    # keeps per device. The fields read from it are checked as they are read.
    try:
        runtime = entry.runtime_data
        _ = runtime.client, runtime.available
    except AttributeError:
        return EsphomeDevice(
            entry,
            None,
            "ESPHome keeps its devices in a way this version of Spook does not know.",
        )
    return EsphomeDevice(entry, runtime, None)


@callback
def async_device(hass: HomeAssistant, device_id: str) -> EsphomeDevice:
    """Return the ESPHome device of a device ID.

    A sub-device, one of the devices a single ESPHome node can declare, is
    on the same config entry: it resolves to the node it runs on. Raises
    DeviceNotFoundError, saying why, for a device that is not there or not
    of ESPHome.
    """
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        msg = f"There is no device with ID {device_id}."
        raise DeviceNotFoundError(msg)

    # A composite device from before the split of Core 2026.8 still spans
    # entries; any other device belongs to one.
    entry_ids = (
        device.config_entries
        if device.is_composite_device
        else {device.config_entry_id}
    )
    for entry_id in entry_ids:
        entry = hass.config_entries.async_get_entry(entry_id)
        if entry is not None and entry.domain == ESPHOME_DOMAIN:
            return async_device_of_entry(entry)

    msg = f"Device {device_id} is not an ESPHome device."
    raise DeviceNotFoundError(msg)


@callback
def async_main_device_id(hass: HomeAssistant, found: EsphomeDevice) -> str | None:
    """Return the Home Assistant device ID of the node itself, if known.

    ESPHome keeps it while the entry runs. Otherwise, it is the device of
    the entry that is not behind another one: sub-devices are behind it.
    """
    if (
        found.runtime is not None
        and (device_id := getattr(found.runtime, "main_device_entry_id", None))
        is not None
    ):
        return device_id

    for device in dr.async_entries_for_config_entry(
        dr.async_get(hass), found.entry.entry_id
    ):
        if device.via_device_id is None:
            return device.id
    return None


@callback
def async_resolved_from(
    hass: HomeAssistant, found: EsphomeDevice, requested: str
) -> JsonObjectType:
    """Return what to say when a device ID led to the node it runs on, or nothing."""
    main = async_main_device_id(hass, found)
    if main is None or main == requested:
        return {}
    return {
        "requested_device_id": requested,
        "resolved_to_node": (
            f"Device {requested} is a sub-device of this ESPHome node: it "
            "runs on it, so this is about the node."
        ),
    }


@callback
def async_describe(hass: HomeAssistant, found: EsphomeDevice) -> JsonObjectType:
    """Return who a device is, and what it told about itself when it connected.

    ESPHome keeps what the device told last, so a device that is offline
    still has it: from the last time it was connected.
    """
    entry = found.entry
    row: JsonObjectType = {
        "entry_id": entry.entry_id,
        "title": entry.title,
    }
    if (device_id := async_main_device_id(hass, found)) is not None:
        row["device_id"] = device_id
        device = dr.async_get(hass).async_get(device_id)
        if device is not None and device.disabled_by is not None:
            row["disabled_by"] = device.disabled_by.value

    # The address Home Assistant connects to, as the config flow wrote it:
    # an IP address, or a host name.
    if (host := entry.data.get("host")) is not None:
        row["host"] = host

    if found.runtime is None:
        row["available"] = None
        row["unavailable_reason"] = found.problem
        return row

    runtime = found.runtime
    row["available"] = bool(getattr(runtime, "available", False))
    if not row["available"] and getattr(runtime, "expected_disconnect", False):
        row["expected_disconnect"] = True

    info = getattr(runtime, "device_info", None)
    if info is None:
        row["device_info"] = None
        row["device_info_reason"] = (
            "ESPHome has nothing yet of what the device tells about itself: "
            "it never connected, or not since it was added."
        )
        return row

    for attribute, key in _DEVICE_INFO.items():
        if (value := getattr(info, attribute, None)) not in (None, ""):
            row[key] = value
    return row

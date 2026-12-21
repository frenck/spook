"""Spook - Your homie. X-ray: which devices are a part of another.

A child device is a part of its parent: Home Assistant says so. Some
integrations register the parts of a device as devices behind it instead,
like Lightwave does for each socket of a double socket. Those are the same
product as the device they are in: the same integration, maker and model.
A hub is not the product of what talks through it, like a Zigbee
coordinator and a bulb.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr

from ..base.core_compat import (
    async_get_child_devices_for_parent,
    async_is_child_device,
)


def is_part_of(device: dr.DeviceEntry, via: dr.DeviceEntry) -> bool:
    """Return whether a device registered behind another is a part of it.

    Without a maker and a model nothing says it is the same product, so it
    stays behind.
    """
    return (
        via.entry_type is not dr.DeviceEntryType.SERVICE
        and device.config_entry_id == via.config_entry_id
        and device.manufacturer is not None
        and device.model is not None
        and device.manufacturer == via.manufacturer
        and device.model == via.model
    )


@callback
def async_whole_of(hass: HomeAssistant, device_id: str) -> str | None:
    """Return the device a device is a part of, if it is one."""
    registry = dr.async_get(hass)
    if (device := registry.async_get(device_id)) is None:
        return None

    # A child device names its parent, and has no device it is behind.
    if async_is_child_device(device):
        return device.parent_device_id
    if device.via_device_id is None:
        return None

    via = registry.async_get(device.via_device_id)
    if via is None or not is_part_of(device, via):
        return None
    return via.id


@callback
def async_parts_of(hass: HomeAssistant, device_id: str) -> list[str]:
    """Return the parts of a device, and their parts, all the way down.

    A part is of the same config entry as the device it is in, so only the
    devices of that entry are read, not those of the whole house.
    """
    registry = dr.async_get(hass)

    found: list[str] = []
    seen = {device_id}
    waiting = [device_id]
    while waiting:
        whole_id = waiting.pop()
        if (whole := registry.async_get(whole_id)) is None:
            continue

        parts = [
            child.id for child in async_get_child_devices_for_parent(registry, whole_id)
        ]
        # A child device has no maker or model to be the same product of.
        if not async_is_child_device(whole):
            parts.extend(
                device.id
                for device in dr.async_entries_for_config_entry(
                    registry, whole.config_entry_id
                )
                if device.via_device_id == whole_id and is_part_of(device, whole)
            )
        for part_id in parts:
            if part_id not in seen:
                seen.add(part_id)
                found.append(part_id)
                waiting.append(part_id)
    return found

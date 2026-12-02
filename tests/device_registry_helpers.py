"""Shared helpers for testing Spook against the device registry."""

from __future__ import annotations

from typing import TYPE_CHECKING

import attr
from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr


def simulate_composite_split(
    device_registry: dr.DeviceRegistry,
    device: dr.DeviceEntry,
    composite_device_id: str,
) -> None:
    """Make a device look like a split of a pre-migration composite device.

    Home Assistant Core 2026.8 split devices that spanned multiple config
    entries into one device per entry, each carrying the ID of the composite
    device it came from. Only the registry migration creates that state, so
    tests fake it the way Core's own tests do: by replacing the stored entry.

    The container moved to `_devices` in Core 2026.9, where reaching it through
    `devices` is deprecated.
    """
    devices = getattr(device_registry, "_devices", device_registry.devices)
    devices[device.id] = attr.evolve(device, composite_device_id=composite_device_id)


# The ID a device had before Home Assistant split it, shaped like any other.
OLD_DEVICE_ID = "0123456789abcdef0123456789abcdef"


def split_device(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    composite_device_id: str = OLD_DEVICE_ID,
) -> dr.DeviceEntry:
    """Return a Hue device that looks split from the one by that ID."""
    entry = MockConfigEntry(domain="hue", title="Hue Bridge")
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "kitchen-lamp")},
        name="Kitchen lamp",
    )
    simulate_composite_split(device_registry, device, composite_device_id)
    return device_registry.async_get(device.id)

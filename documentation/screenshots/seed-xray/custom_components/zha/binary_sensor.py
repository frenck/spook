"""The binary sensors of the stand-in: `screenshots_home` holds them."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import Platform

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Add the binary sensors of the devices on this network."""
    hass.data["screenshots_home"].add_entities(
        entry, Platform.BINARY_SENSOR, async_add_entities
    )

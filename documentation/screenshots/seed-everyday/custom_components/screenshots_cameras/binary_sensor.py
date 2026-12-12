"""What the cameras detect: motion, and a person."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from . import DOMAIN, PLACES, Place

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback


async def async_setup_entry(
    _hass: HomeAssistant, _entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Add both sensors of every camera."""
    async_add_entities(
        Detection(place, device_class)
        for place in PLACES
        for device_class in (
            BinarySensorDeviceClass.MOTION,
            BinarySensorDeviceClass.OCCUPANCY,
        )
    )


class Detection(BinarySensorEntity):
    """One thing a camera detects, while it is told to."""

    _attr_has_entity_name = True
    _attr_is_on = False
    _attr_should_poll = False

    def __init__(self, place: Place, device_class: BinarySensorDeviceClass) -> None:
        """Watch this place for this."""
        self.entity_id = f"binary_sensor.{place.key}_{device_class}"
        self._attr_unique_id = f"{place.key}_{device_class}"
        self._attr_device_class = device_class
        self._attr_device_info = place.device
        self._key = place.key

    async def async_added_to_hass(self) -> None:
        """Listen for what the cameras are told to see."""
        self.async_on_remove(async_dispatcher_connect(self.hass, DOMAIN, self._see))

    async def _see(self, cameras: list[str]) -> None:
        """See something, or stop seeing it."""
        self._attr_is_on = self._key in cameras
        self.async_write_ha_state()

"""Spook - Your homie."""

from __future__ import annotations

from typing import Final

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.loader import async_get_loaded_integration

from ...const import DOMAIN
from ...entity import SpookEntity, SpookEntityDescription
from ...issues.documentation import help_link

# Not a Home Assistant domain, as the other devices are named after. The
# unique IDs start with it, so it stays what it is.
HAPPINESS: Final = "happiness"


class HappinessSpookEntity(SpookEntity):
    """Defines a base Spook entity for Spook's happiness with the home."""

    def __init__(self, description: SpookEntityDescription) -> None:
        """Initialize the entity."""
        super().__init__(description=description)
        self._attr_unique_id = f"{HAPPINESS}_{description.key}"

    @property
    def device_info(self) -> DeviceInfo:
        """Return the device, which is Spook's, so it runs Spook's version.

        Read once the entity is added to Home Assistant, as the version comes
        from the loaded integration.
        """
        version = async_get_loaded_integration(self.hass, DOMAIN).version
        return DeviceInfo(
            identifiers={(DOMAIN, HAPPINESS)},
            manufacturer="Spook 👻",
            name="Happiness",
            sw_version=str(version) if version else None,
            configuration_url=help_link("https://spook.boo/happiness"),
            entry_type=DeviceEntryType.SERVICE,
        )

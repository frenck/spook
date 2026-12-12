"""The siren in the hallway, which only remembers whether it is on."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.siren import SirenEntity, SirenEntityFeature

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback
    from homeassistant.helpers.typing import ConfigType, DiscoveryInfoType


async def async_setup_platform(
    _hass: HomeAssistant,
    config: ConfigType,
    async_add_entities: AddEntitiesCallback,
    _discovery_info: DiscoveryInfoType | None = None,
) -> None:
    """Set up the siren from YAML."""
    async_add_entities([HallwaySiren(config["name"])])


class HallwaySiren(SirenEntity):
    """A siren that makes no sound."""

    _attr_is_on = False
    _attr_should_poll = False
    _attr_supported_features = SirenEntityFeature.TURN_ON | SirenEntityFeature.TURN_OFF
    # So the setup can give it its name in the language of the screenshots.
    _attr_unique_id = "hallway_siren"

    def __init__(self, name: str) -> None:
        """Start silent."""
        self._attr_name = name

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Turn the siren on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn the siren off."""
        self._attr_is_on = False
        self.async_write_ha_state()

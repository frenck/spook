"""The remote in the living room, with a few things to do on the television."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.remote import RemoteEntity, RemoteEntityFeature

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
    """Set up the remote from YAML."""
    async_add_entities([LivingRoomRemote(config["name"])])


class LivingRoomRemote(RemoteEntity):
    """A remote that controls nothing."""

    _attr_activity_list = ["Netflix", "YouTube", "Spotify"]
    _attr_current_activity = "Netflix"
    _attr_is_on = True
    _attr_should_poll = False
    _attr_supported_features = RemoteEntityFeature.ACTIVITY
    # So the setup can give it its name in the language of the screenshots.
    _attr_unique_id = "living_room_remote"

    def __init__(self, name: str) -> None:
        """Start with the television on."""
        self._attr_name = name

    async def async_turn_on(self, activity: str | None = None, **_kwargs: Any) -> None:
        """Start an activity, or the last one."""
        self._attr_is_on = True
        self._attr_current_activity = activity or self._attr_current_activity
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn it all off."""
        self._attr_is_on = False
        self.async_write_ha_state()

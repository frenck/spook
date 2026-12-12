"""The speaker in the kitchen, which plays nothing but can be asked to."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import media_source
from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)

if TYPE_CHECKING:
    from homeassistant.components.media_player import BrowseMedia
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback
    from homeassistant.helpers.typing import ConfigType, DiscoveryInfoType


async def async_setup_platform(
    _hass: HomeAssistant,
    config: ConfigType,
    async_add_entities: AddEntitiesCallback,
    _discovery_info: DiscoveryInfoType | None = None,
) -> None:
    """Set up the speaker from YAML."""
    async_add_entities([KitchenSpeaker(config["name"])])


class KitchenSpeaker(MediaPlayerEntity):
    """A speaker that makes no sound, with media to pick from."""

    _attr_should_poll = False
    _attr_state = MediaPlayerState.IDLE
    _attr_supported_features = (
        MediaPlayerEntityFeature.BROWSE_MEDIA
        | MediaPlayerEntityFeature.PLAY_MEDIA
        | MediaPlayerEntityFeature.VOLUME_SET
    )
    # So the setup can give it its name in the language of the screenshots.
    _attr_unique_id = "kitchen_speaker"
    _attr_volume_level = 0.3

    def __init__(self, name: str) -> None:
        """Start idle."""
        self._attr_name = name

    async def async_set_volume_level(self, volume: float) -> None:
        """Turn the volume up or down."""
        self._attr_volume_level = volume
        self.async_write_ha_state()

    async def async_play_media(self, *_args: Any, **_kwargs: Any) -> None:
        """Play nothing."""

    async def async_browse_media(
        self,
        media_content_type: str | None = None,  # noqa: ARG002
        media_content_id: str | None = None,
    ) -> BrowseMedia:
        """Show the media of the home."""
        return await media_source.async_browse_media(self.hass, media_content_id)

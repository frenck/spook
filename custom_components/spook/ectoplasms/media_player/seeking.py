"""Spook - Your homie. Seeking a media player forward and backward."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.media_player import (
    DOMAIN,
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.util import dt as dt_util

from ...services import AbstractSpookEntityComponentService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_SECONDS = "seconds"

# A player that is off, idle or on standby may still hold the position of
# what it played last. There is nothing to seek in, so it is left alone.
_SEEKABLE = (
    MediaPlayerState.PLAYING,
    MediaPlayerState.PAUSED,
    MediaPlayerState.BUFFERING,
)


def current_position(entity: MediaPlayerEntity) -> float | None:
    """Return where a player is now, in seconds, if it says.

    A player reports its position at a moment, not all the time: most only
    send a new one when something changes. While it plays, the time since
    that moment is added, the same way the media control card moves its bar.
    """
    if (position := entity.media_position) is None:
        return None

    if (
        entity.state == MediaPlayerState.PLAYING
        and (updated_at := entity.media_position_updated_at) is not None
    ):
        position += (dt_util.utcnow() - updated_at).total_seconds()

    return position


class AbstractSeekService(AbstractSpookEntityComponentService[MediaPlayerEntity]):
    """Shared half of seeking a media player forward and backward.

    Home Assistant's own `media_player.media_seek` takes the position to go
    to, so 30 seconds on from here is a template that reads the position,
    works out how far the player got since it last said, and adds to it.
    Here it is the number of seconds.
    """

    domain = DOMAIN
    required_features = [MediaPlayerEntityFeature.SEEK]
    schema = {
        vol.Required(CONF_SECONDS): vol.All(
            vol.Coerce(float), vol.Range(min=0, min_included=False)
        ),
    }

    #: Which way this one goes.
    direction: int

    async def async_handle_service(
        self,
        entity: MediaPlayerEntity,
        call: ServiceCall,
    ) -> None:
        """Handle the service call."""
        if entity.state not in _SEEKABLE:
            return

        if (position := current_position(entity)) is None:
            return

        # Without a length, like a live stream, there is no end to stop at:
        # the player knows best how far forward it can go.
        if duration := entity.media_duration:
            position = min(position, duration)

        target = max(position + self.direction * call.data[CONF_SECONDS], 0)
        if duration:
            target = min(target, duration)

        if target == position:
            return

        # Straight to the player, not through `media_player.media_seek`,
        # which would wait on the lock this action already holds on a
        # platform that does one call at a time.
        await entity.async_media_seek(target)

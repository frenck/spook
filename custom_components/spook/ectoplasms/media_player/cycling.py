"""Spook - Your homie. Stepping a media player to its next or previous source."""

from __future__ import annotations

from homeassistant.components.media_player import (
    DOMAIN,
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
)

from ...controls.cycling import AbstractCycleService, Setting

# Home Assistant's own `media_player.select_source` and `select_sound_mode`
# hand the value straight to the player, without a look at its list. The
# check on the options is the only one a source or a sound mode gets on the
# way.
SOURCE = Setting(
    current="source",
    values="source_list",
    method="async_select_source",
    argument="source",
    features=(MediaPlayerEntityFeature.SELECT_SOURCE,),
)
SOUND_MODE = Setting(
    current="sound_mode",
    values="sound_mode_list",
    method="async_select_sound_mode",
    argument="sound_mode",
    features=(MediaPlayerEntityFeature.SELECT_SOUND_MODE,),
)


class AbstractMediaPlayerCycleService(AbstractCycleService[MediaPlayerEntity]):
    """Shared half of stepping a media player through a list of its own."""

    domain = DOMAIN

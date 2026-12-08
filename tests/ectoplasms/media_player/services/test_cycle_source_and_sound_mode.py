"""Tests for stepping a media player to its next or previous source or sound mode."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
)
from homeassistant.const import Platform
from homeassistant.exceptions import ServiceValidationError
import pytest

from tests.controls.cycling_helpers import (
    CycleContract,
    Kind,
    Remembering,
    async_set_up,
    async_step,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

SOURCE = Kind(
    platform=Platform.MEDIA_PLAYER,
    action="source",
    current="source",
    values="source_list",
    method="async_select_source",
    feature=MediaPlayerEntityFeature.SELECT_SOURCE,
    own=("TV", "Spotify", "Turntable"),
)
SOUND_MODE = Kind(
    platform=Platform.MEDIA_PLAYER,
    action="sound_mode",
    current="sound_mode",
    values="sound_mode_list",
    method="async_select_sound_mode",
    feature=MediaPlayerEntityFeature.SELECT_SOUND_MODE,
    own=("Standard", "Movie", "Music"),
)


class Receiver(Remembering, MediaPlayerEntity):
    """A receiver with sources, that remembers which it was told."""

    kind = SOURCE

    async def async_select_source(self, source: str) -> None:
        """Switch to a source."""
        self.take(source)


class Television(Remembering, MediaPlayerEntity):
    """A television with sound modes, that remembers which it was told."""

    kind = SOUND_MODE

    async def async_select_sound_mode(self, sound_mode: str) -> None:
        """Switch to a sound mode."""
        self.take(sound_mode)


class TestSource(CycleContract):
    """Every rule, for a media player's sources."""

    kind = SOURCE
    entity = Receiver


class TestSoundMode(CycleContract):
    """Every rule, for a media player's sound modes."""

    kind = SOUND_MODE
    entity = Television


@pytest.mark.parametrize(
    ("kind", "entity", "unlisted"),
    [(SOURCE, Receiver, "Bluetooth"), (SOUND_MODE, Television, "Pure Direct")],
)
async def test_only_the_options_check_stops_a_value_it_does_not_have(
    hass: HomeAssistant, kind: Kind, entity: type[Remembering], unlisted: str
) -> None:
    """Test Spook refuses a value Home Assistant's own action lets through.

    `media_player.select_source` and `select_sound_mode` hand any value to
    the player, listed or not. Stepping, the check against the player's own
    list is the only one.
    """
    living = entity("living room", kind.own[0])
    await async_set_up(hass, kind, living)

    with pytest.raises(ServiceValidationError):
        await async_step(
            hass, kind, "next", kind.living_room, options=[kind.own[0], unlisted]
        )
    assert not living.told

    await hass.services.async_call(
        "media_player",
        f"select_{kind.action}",
        {"entity_id": kind.living_room, kind.action: unlisted},
        blocking=True,
    )
    assert living.told == [unlisted]

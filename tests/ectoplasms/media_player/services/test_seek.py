"""Tests for the media player seek forward and seek backward actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.exceptions import ServiceNotSupported
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.media_player.services.seek_backward import (
    SpookService as SeekBackwardService,
)
from custom_components.spook.ectoplasms.media_player.services.seek_forward import (
    SpookService as SeekForwardService,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar
    from homeassistant.helpers import entity_registry as er
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )


class FakePlayer(MediaPlayerEntity):
    """A player that remembers where it was told to go."""

    _attr_should_poll = False
    _attr_supported_features = MediaPlayerEntityFeature.SEEK

    def __init__(
        self,
        name: str,
        position: float | None,
        duration: int | None = 300,
        state: MediaPlayerState = MediaPlayerState.PAUSED,
    ) -> None:
        """Initialize the player, its position reported just now."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_state = state
        self._attr_media_position = position
        self._attr_media_position_updated_at = dt_util.utcnow()
        self._attr_media_duration = duration
        self.told: list[float] = []

    async def async_media_seek(self, position: float) -> None:
        """Take the new position."""
        self.told.append(position)
        self._attr_media_position = position
        self._attr_media_position_updated_at = dt_util.utcnow()
        self.async_write_ha_state()


class FakeRadio(FakePlayer):
    """A radio that plays, but cannot seek."""

    _attr_supported_features = MediaPlayerEntityFeature.PLAY


async def _setup(
    hass: HomeAssistant, *players: MediaPlayerEntity, parallel_updates: int = 0
) -> None:
    """Set up these media players and both actions."""
    assert await async_setup_component(hass, "homeassistant", {})

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(
            entry, [Platform.MEDIA_PLAYER]
        )

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(players))

    mock_integration(hass, MockModule("fake", async_setup_entry=_setup_entry))
    mock_platform(hass, "fake.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, "fake.media_player", platform)

    class _Flow(ConfigFlow, domain="fake"):
        """A config flow that does nothing."""

    with mock_config_flow("fake", _Flow):
        entry = MockConfigEntry(domain="fake")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

    SeekForwardService(hass).async_register()
    SeekBackwardService(hass).async_register()
    await hass.async_block_till_done()


async def _seek(hass: HomeAssistant, service: str, **data: Any) -> None:
    """Seek a media player."""
    await hass.services.async_call("media_player", service, data, blocking=True)


async def test_a_paused_player_moves_by_the_seconds_asked_for(
    hass: HomeAssistant,
) -> None:
    """Test seeking goes forward and back by exactly the given seconds."""
    podcast = FakePlayer("podcast", 100)
    await _setup(hass, podcast)

    await _seek(hass, "seek_forward", entity_id="media_player.podcast", seconds=30)
    await _seek(hass, "seek_backward", entity_id="media_player.podcast", seconds=45)

    assert podcast.told == [130, 85]


async def test_a_playing_player_counts_the_time_since_it_said(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the position of a playing player moves on from what it reported.

    It reported 100 seconds, twenty seconds ago, so it is at 120 now.
    """
    podcast = FakePlayer("podcast", 100, state=MediaPlayerState.PLAYING)
    await _setup(hass, podcast)
    freezer.tick(timedelta(seconds=20))

    await _seek(hass, "seek_forward", entity_id="media_player.podcast", seconds=30)

    assert podcast.told == [150]


async def test_a_paused_player_does_not_count_the_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a paused player is where it said it was, however long ago."""
    podcast = FakePlayer("podcast", 100)
    await _setup(hass, podcast)
    freezer.tick(timedelta(minutes=5))

    await _seek(hass, "seek_backward", entity_id="media_player.podcast", seconds=10)

    assert podcast.told == [90]


async def test_the_start_and_the_end_are_the_limits(hass: HomeAssistant) -> None:
    """Test a seek stops at the start and at the end of what is playing."""
    near_start = FakePlayer("near_start", 5)
    near_end = FakePlayer("near_end", 290)
    await _setup(hass, near_start, near_end)

    await _seek(hass, "seek_backward", entity_id="media_player.near_start", seconds=30)
    await _seek(hass, "seek_forward", entity_id="media_player.near_end", seconds=30)

    assert near_start.told == [0]
    assert near_end.told == [300]


async def test_at_a_limit_nothing_is_sent(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player already at the start or the end is sent nothing.

    The one at the end played on past it since it last said: the end is
    where it is, not past it.
    """
    at_start = FakePlayer("at_start", 0)
    at_end = FakePlayer("at_end", 295, state=MediaPlayerState.PLAYING)
    await _setup(hass, at_start, at_end)
    freezer.tick(timedelta(seconds=20))

    await _seek(hass, "seek_backward", entity_id="media_player.at_start", seconds=10)
    await _seek(hass, "seek_forward", entity_id="media_player.at_end", seconds=10)

    assert not at_start.told
    assert not at_end.told


async def test_without_a_length_forward_has_no_end(hass: HomeAssistant) -> None:
    """Test a stream without a length goes forward as far as asked.

    Back still stops at the start.
    """
    stream = FakePlayer("stream", 100, duration=None)
    await _setup(hass, stream)

    await _seek(hass, "seek_forward", entity_id="media_player.stream", seconds=600)
    await _seek(hass, "seek_backward", entity_id="media_player.stream", seconds=900)

    assert stream.told == [700, 0]


async def test_without_a_position_nothing_happens(hass: HomeAssistant) -> None:
    """Test a player that does not say where it is is left alone."""
    radio = FakePlayer("radio", None)
    await _setup(hass, radio)

    await _seek(hass, "seek_forward", entity_id="media_player.radio", seconds=30)

    assert not radio.told


@pytest.mark.parametrize(
    "state", [MediaPlayerState.OFF, MediaPlayerState.IDLE, MediaPlayerState.ON]
)
async def test_a_player_with_nothing_playing_is_left_alone(
    hass: HomeAssistant, state: MediaPlayerState
) -> None:
    """Test a player that still holds the position of what it played last."""
    tv = FakePlayer("tv", 100, state=state)
    await _setup(hass, tv)

    await _seek(hass, "seek_forward", entity_id="media_player.tv", seconds=30)

    assert not tv.told


async def test_a_buffering_player_is_sought(hass: HomeAssistant) -> None:
    """Test a player that is loading still has something to seek in."""
    podcast = FakePlayer("podcast", 100, state=MediaPlayerState.BUFFERING)
    await _setup(hass, podcast)

    await _seek(hass, "seek_forward", entity_id="media_player.podcast", seconds=30)

    assert podcast.told == [130]


async def test_the_seconds_are_required(hass: HomeAssistant) -> None:
    """Test the seconds have to be given, and above zero."""
    await _setup(hass, FakePlayer("podcast", 100))

    with pytest.raises(vol.Invalid):
        await _seek(hass, "seek_forward", entity_id="media_player.podcast")
    with pytest.raises(vol.Invalid):
        await _seek(hass, "seek_backward", entity_id="media_player.podcast", seconds=0)


async def test_a_named_player_that_cannot_seek_refuses(hass: HomeAssistant) -> None:
    """Test a player without seeking says so when named."""
    await _setup(hass, FakeRadio("radio", 100))

    with pytest.raises(ServiceNotSupported):
        await _seek(hass, "seek_forward", entity_id="media_player.radio", seconds=30)


async def test_a_player_that_cannot_seek_is_passed_over_in_an_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test an area with a radio in it still seeks the player next to it."""
    podcast = FakePlayer("podcast", 100)
    radio = FakeRadio("radio", 100)
    await _setup(hass, podcast, radio)
    kitchen = area_registry.async_create("Kitchen")
    for entity_id in ("media_player.podcast", "media_player.radio"):
        entity_registry.async_update_entity(entity_id, area_id=kitchen.id)

    await _seek(hass, "seek_forward", area_id=kitchen.id, seconds=30)

    assert podcast.told == [130]
    assert not radio.told


async def test_one_at_a_time_platforms_are_not_held_up(hass: HomeAssistant) -> None:
    """Test a platform that does one call at a time still gets the seek."""
    podcast = FakePlayer("podcast", 100)
    await _setup(hass, podcast, parallel_updates=1)

    async with asyncio.timeout(5):
        await _seek(hass, "seek_forward", entity_id="media_player.podcast", seconds=30)

    assert podcast.told == [130]

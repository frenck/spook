"""Tests for the media_player.announce action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.media_player import (
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    selector,
)
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.media_player.announcing import (
    ANNOUNCEMENT_VOLUMES,
)
from custom_components.spook.ectoplasms.media_player.services import announce
from tests.ectoplasms.homeassistant.services.conftest import async_pass
from tests.ectoplasms.media_player.services.helpers import (
    MUSIC,
    SPEAKER,
    Speaker,
    async_setup_media_players,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

KITCHEN = "media_player.kitchen"
LIVING_ROOM = "media_player.living_room"
SOUNDBAR = "media_player.soundbar"
RADIO = "media_player.radio"
GONE = "media_player.gone"
DINING_ROOM = "media_player.dining_room"
HEATER = "input_boolean.heater"

CHIME = "media-source://media_source/local/doorbell.mp3"
CHIME_TYPE = "audio/mpeg"
DINNER = "media-source://media_source/local/dinner.mp3"

KITCHEN_VOLUME = 0.3
LIVING_ROOM_VOLUME = 0.5


# Only a bag of the players a test announces on, so it has nothing to do
# of its own, and one attribute per player.
# pylint: disable-next=too-few-public-methods
class _Players:
    """The players the tests announce on."""

    def __init__(self) -> None:
        """Make the players, nothing set up yet."""
        self.kitchen = Speaker("kitchen", KITCHEN_VOLUME)
        self.living_room = Speaker("living room", LIVING_ROOM_VOLUME)
        self.soundbar = Speaker(
            "soundbar",
            KITCHEN_VOLUME,
            features=SPEAKER | MediaPlayerEntityFeature.MEDIA_ANNOUNCE,
            state=MediaPlayerState.PLAYING,
        )
        self.radio = Speaker("radio", 0.4, features=MediaPlayerEntityFeature.PLAY_MEDIA)
        self.gone = Speaker("gone", 0.3)


async def _async_set_up(hass: HomeAssistant) -> _Players:
    """Set up the players and the action.

    The kitchen and the living room are plain speakers, idle. The soundbar
    makes announcements, and plays music. The radio plays, but has no
    volume to set. The one that is gone is unavailable.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"heater": {}}}
    )

    players = _Players()
    players.gone._attr_available = False  # noqa: SLF001  # pylint: disable=protected-access

    await async_setup_media_players(
        hass,
        players.kitchen,
        players.living_room,
        players.soundbar,
        players.radio,
        players.gone,
    )

    assert announce.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return players


async def _async_settle(hass: HomeAssistant) -> None:
    """Let the announcements running on the side get as far as they can."""
    for _ in range(10):
        await asyncio.sleep(0)
        await hass.async_block_till_done()


async def _async_spin() -> None:
    """Let what runs on the side get on, without waiting for a speaker held up.

    Waiting for Home Assistant to be done would wait for the held up
    speaker, for good.
    """
    for _ in range(50):
        await asyncio.sleep(0)


async def _async_pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, seconds: int
) -> None:
    """Let a number of seconds go by."""
    await async_pass(hass, freezer, timedelta(seconds=seconds))
    await _async_settle(hass)


async def _async_finished(
    hass: HomeAssistant, task: asyncio.Task[ServiceResponse]
) -> ServiceResponse:
    """Return what an announcement answered, once it should have.

    Asked without waiting on it: one that keeps waiting fails the test,
    rather than hanging it.
    """
    await _async_settle(hass)
    assert task.done(), "the announcement is still waiting"
    return task.result()


def _start(
    hass: HomeAssistant,
    entity_id: str | list[str] | None = None,
    *,
    context: Context | None = None,
    **data: Any,
) -> asyncio.Task[ServiceResponse]:
    """Start an announcement, the way an automation would, without waiting on it."""
    if entity_id is not None:
        data["entity_id"] = entity_id
    data.setdefault(
        "media", {"media_content_id": CHIME, "media_content_type": CHIME_TYPE}
    )

    # Not one of Home Assistant's own tasks: waiting until it is done, the
    # test loop would skip ahead to the timeout.
    return asyncio.create_task(
        hass.services.async_call(
            "media_player",
            "announce",
            data,
            blocking=True,
            context=context,
            return_response=True,
        )
    )


async def _announce(
    hass: HomeAssistant,
    entity_id: str | list[str] | None = None,
    *,
    context: Context | None = None,
    **data: Any,
) -> ServiceResponse:
    """Make an announcement, and wait for it."""
    return await _start(hass, entity_id, context=context, **data)


def _volume(hass: HomeAssistant, entity_id: str) -> float | None:
    """Return the volume a player says it is at."""
    state = hass.states.get(entity_id)
    assert state is not None
    return state.attributes.get("volume_level")


async def test_the_volume_is_set_and_put_back_once_it_is_done(
    hass: HomeAssistant,
) -> None:
    """Test a plain speaker: set, played without announce, put back at the end."""
    players = await _async_set_up(hass)

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    assert players.kitchen.told == [
        ("volume", 0.6),
        ("play", CHIME_TYPE, CHIME, None),
    ]
    assert _volume(hass, KITCHEN) == pytest.approx(0.6)
    assert not task.done(), "it did not wait for the chime to finish"

    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert players.kitchen.told[-1] == ("volume", KITCHEN_VOLUME)
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": True,
        }
    }


async def test_a_player_that_ducks_keeps_its_own_volume(
    hass: HomeAssistant,
) -> None:
    """Test a player that makes announcements gets one, its volume left alone.

    It says nothing while it plays the announcement, the way a Sonos clip
    does: there is nothing to wait for, as there is nothing to put back.
    This one's integration takes no announcement volume Spook knows of.
    """
    players = await _async_set_up(hass)

    response = await _announce(hass, SOUNDBAR, volume=0.6)

    assert players.soundbar.told == [("play", CHIME_TYPE, CHIME, True)]
    assert players.soundbar.extra == {}
    assert _volume(hass, SOUNDBAR) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        SOUNDBAR: {
            "announce": True,
            "volume": None,
            "finished": None,
            "volume_restored": None,
        }
    }


async def test_a_player_that_ducks_gets_the_volume_its_integration_takes(
    hass: HomeAssistant,
) -> None:
    """Test a Sonos gets the announcement volume of its own, its volume untouched."""
    await _async_set_up(hass)
    sonos = Speaker(
        "dining room",
        KITCHEN_VOLUME,
        features=SPEAKER | MediaPlayerEntityFeature.MEDIA_ANNOUNCE,
        state=MediaPlayerState.PLAYING,
    )
    await async_setup_media_players(hass, sonos, domain="sonos")

    response = await _announce(hass, DINING_ROOM, volume=0.6)

    assert sonos.told == [("play", CHIME_TYPE, CHIME, True)]
    assert sonos.extra == {"volume": 60}
    assert _volume(hass, DINING_ROOM) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        DINING_ROOM: {
            "announce": True,
            "volume": 0.6,
            "finished": None,
            "volume_restored": None,
        }
    }


@pytest.mark.parametrize(
    ("platform", "volume", "extra"),
    [
        ("sonos", 0.6, {"volume": 60}),
        ("sonos", 0, {"volume": 1}),
        ("squeezebox", 0.6, {"announce_volume": 0.6}),
        ("squeezebox", 0, {"announce_volume": 0.01}),
        ("music_assistant", 0.455, {"announce_volume": 46}),
        ("music_assistant", 0, {"announce_volume": 1}),
        ("bang_olufsen", 1, {"overlay_absolute_volume": 100}),
        ("bang_olufsen", 0, {"overlay_absolute_volume": 1}),
    ],
)
def test_each_integration_gets_the_volume_on_its_own_scale(
    platform: str, volume: float, extra: dict[str, Any]
) -> None:
    """Test the name and the scale each integration takes, 0 its quietest."""
    assert ANNOUNCEMENT_VOLUMES[platform](volume) == extra


async def test_a_muted_player_is_unmuted_and_muted_again(
    hass: HomeAssistant,
) -> None:
    """Test the mute is put back exactly, before the volume."""
    players = await _async_set_up(hass)
    await players.kitchen.async_mute_volume(mute=True)
    players.kitchen.told.clear()

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    players.kitchen.finish()
    await _async_finished(hass, task)

    assert players.kitchen.told == [
        ("volume", 0.6),
        ("mute", False),
        ("play", CHIME_TYPE, CHIME, None),
        ("mute", True),
        ("volume", KITCHEN_VOLUME),
    ]
    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.attributes["is_volume_muted"] is True


async def test_without_a_volume_nothing_about_the_volume_changes(
    hass: HomeAssistant,
) -> None:
    """Test no volume asked leaves the volume and the mute alone."""
    players = await _async_set_up(hass)
    await players.kitchen.async_mute_volume(mute=True)
    players.kitchen.told.clear()

    task = _start(hass, KITCHEN)
    await _async_settle(hass)
    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert players.kitchen.told == [("play", CHIME_TYPE, CHIME, None)]
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": None,
            "finished": True,
            "volume_restored": None,
        }
    }


async def test_the_volume_is_put_back_on_the_timeout(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player that never says it plays gets its volume back after the timeout."""
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6, timeout=10)
    await _async_settle(hass)

    await _async_pass(hass, freezer, 9)
    assert not task.done(), "it gave up before the timeout"
    assert _volume(hass, KITCHEN) == pytest.approx(0.6)

    await _async_pass(hass, freezer, 2)
    response = await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": False,
            "volume_restored": True,
        }
    }


async def test_the_timeout_defaults_to_half_a_minute(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the default timeout, and that a player still playing then is put back."""
    players = await _async_set_up(hass)

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    assert players.kitchen.state == MediaPlayerState.PLAYING

    await _async_pass(hass, freezer, 29)
    assert not task.done()

    await _async_pass(hass, freezer, 2)
    await _async_finished(hass, task)
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_the_volume_is_put_back_when_playing_fails(
    hass: HomeAssistant,
) -> None:
    """Test a player refusing to play still gets its volume and mute back."""
    players = await _async_set_up(hass)
    await players.kitchen.async_mute_volume(mute=True)
    players.kitchen.told.clear()
    players.kitchen.refuses = HomeAssistantError("The speaker says no")

    with pytest.raises(HomeAssistantError, match="The speaker says no"):
        await _announce(hass, KITCHEN, volume=0.6)

    assert players.kitchen.told[-2:] == [("mute", True), ("volume", KITCHEN_VOLUME)]
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_the_volume_is_put_back_when_the_run_is_stopped(
    hass: HomeAssistant,
) -> None:
    """Test a script stopped halfway still puts the volume back."""
    await _async_set_up(hass)

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    assert _volume(hass, KITCHEN) == pytest.approx(0.6)

    task.cancel()
    with suppress(asyncio.CancelledError):
        await task
    await _async_settle(hass)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_a_second_announcement_plays_right_away(
    hass: HomeAssistant,
) -> None:
    """Test two on one player: both play at once, the volume from before both goes back.

    The player puts the first chime away before it plays the second: that
    is the first one cut short, not the second one done.
    """
    players = await _async_set_up(hass)

    first = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    second = _start(hass, KITCHEN, volume=0.4)
    await _async_settle(hass)

    assert first.done(), "the first one was not cut short"
    assert not second.done(), "putting the first one away ended the second"

    assert players.kitchen.told == [
        ("volume", 0.6),
        ("play", CHIME_TYPE, CHIME, None),
        ("volume", 0.4),
        ("play", CHIME_TYPE, CHIME, None),
    ], "the second waited for the first"

    players.kitchen.finish()
    await _async_finished(hass, first)
    await _async_finished(hass, second)

    assert players.kitchen.told[4:] == [("volume", KITCHEN_VOLUME)]
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_the_last_announcement_to_end_puts_the_volume_back(
    hass: HomeAssistant,
) -> None:
    """Test the first one ending leaves the volume to the one still playing."""
    players = await _async_set_up(hass)

    first = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    second = _start(
        hass,
        KITCHEN,
        volume=0.4,
        media={"media_content_id": DINNER, "media_content_type": CHIME_TYPE},
    )
    await _async_settle(hass)

    # On to the second one: the first is done, the second plays on.
    await _async_finished(hass, first)
    assert _volume(hass, KITCHEN) == pytest.approx(0.4)

    players.kitchen.finish()
    await _async_finished(hass, second)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert players.kitchen.told.count(("volume", KITCHEN_VOLUME)) == 1


async def test_only_the_last_one_waits_for_a_player_to_come_back(
    hass: HomeAssistant,
) -> None:
    """Test two ending on a player out of reach: the first answers, the last waits."""
    players = await _async_set_up(hass)

    first = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    second = _start(hass, KITCHEN, volume=0.4)
    await _async_settle(hass)

    players.kitchen.drop_off()
    await _async_finished(hass, first)
    assert not second.done(), "the last one did not wait for the player"

    players.kitchen.come_back()
    await _async_finished(hass, second)

    assert players.kitchen.told[4:] == [("volume", KITCHEN_VOLUME)]


async def test_two_on_a_muted_player_unmute_it_once(hass: HomeAssistant) -> None:
    """Test a second one, in while the first still sets the volume, is not silent.

    Whether to unmute is what the player was before the first one, not what
    it says while the first is still on its way to unmute it.
    """
    players = await _async_set_up(hass)
    await players.kitchen.async_mute_volume(mute=True)
    players.kitchen.told.clear()
    players.kitchen.gate = gate = asyncio.Event()

    first = _start(hass, KITCHEN, volume=0.6)
    second = _start(hass, KITCHEN, volume=0.4)
    await _async_spin()
    players.kitchen.gate = None
    gate.set()
    await _async_settle(hass)

    assert players.kitchen.told.count(("mute", False)) == 1
    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.attributes["is_volume_muted"] is False

    players.kitchen.finish()
    await _async_finished(hass, first)
    await _async_finished(hass, second)

    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.attributes["is_volume_muted"] is True
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_one_coming_in_while_the_volume_goes_back_waits_for_it(
    hass: HomeAssistant,
) -> None:
    """Test a new one during the putting back remembers the volume put back."""
    players = await _async_set_up(hass)

    first = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.gate = gate = asyncio.Event()
    players.kitchen.finish()
    await _async_spin()
    second = _start(hass, KITCHEN, volume=0.4)
    await _async_spin()

    players.kitchen.gate = None
    gate.set()
    await _async_finished(hass, first)
    await _async_settle(hass)
    assert _volume(hass, KITCHEN) == pytest.approx(0.4)

    players.kitchen.finish()
    await _async_finished(hass, second)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_one_without_a_volume_still_counts(hass: HomeAssistant) -> None:
    """Test one without a volume, still playing, keeps the other from putting it back."""
    players = await _async_set_up(hass)

    first = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    second = _start(
        hass,
        KITCHEN,
        media={"media_content_id": DINNER, "media_content_type": CHIME_TYPE},
    )
    await _async_settle(hass)

    await _async_finished(hass, first)
    assert _volume(hass, KITCHEN) == pytest.approx(0.6), "put back while one plays"

    players.kitchen.finish()
    await _async_finished(hass, second)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_waiting_for_a_player_to_come_back_is_part_of_the_timeout(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the wait for a player out of reach gets only what is left of the timeout."""
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6, timeout=10)
    await _async_settle(hass)
    await _async_pass(hass, freezer, 6)

    players.kitchen.drop_off()
    await _async_settle(hass)
    assert not task.done()

    await _async_pass(hass, freezer, 5)
    response = await _async_finished(hass, task)

    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": False,
        }
    }


async def test_buffering_what_it_played_is_not_the_start(
    hass: HomeAssistant,
) -> None:
    """Test a player buffering its music before the chime is not done at the chime.

    Taken for the start, the chime coming up would be something else, and
    the volume would go back as the chime begins.
    """
    players = await _async_set_up(hass)
    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.show(MediaPlayerState.BUFFERING, MUSIC)
    players.kitchen.show(MediaPlayerState.PLAYING, CHIME)
    await _async_settle(hass)
    assert not task.done(), "the chime was taken for the end"
    assert _volume(hass, KITCHEN) == pytest.approx(0.6)

    players.kitchen.finish()
    await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_a_stopped_script_still_puts_the_volume_back(
    hass: HomeAssistant,
) -> None:
    """Test stopping the script while it waits for a player to come back.

    The script stops; the volume still goes back once the player is back.
    """
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    players.kitchen.drop_off()
    await _async_settle(hass)
    assert not task.done()

    task.cancel()
    with suppress(asyncio.CancelledError):
        await task
    assert task.cancelled()

    players.kitchen.come_back()
    await _async_settle(hass)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_buffering_and_playing_what_it_played_is_not_the_start(
    hass: HomeAssistant,
) -> None:
    """Test what it played, buffering and playing again, is not the announcement."""
    players = await _async_set_up(hass)
    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.show(MediaPlayerState.BUFFERING, MUSIC)
    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC)
    players.kitchen.show(MediaPlayerState.PLAYING, CHIME)
    await _async_settle(hass)
    assert not task.done(), "the music playing on was taken for the start"

    players.kitchen.finish()
    await _async_finished(hass, task)


async def test_a_volume_the_player_took_before_failing_is_put_back(
    hass: HomeAssistant,
) -> None:
    """Test a volume call that fails after the player took it still gets put back."""
    players = await _async_set_up(hass)
    players.kitchen.fails_after_setting = HomeAssistantError("The speaker hiccups")

    with pytest.raises(HomeAssistantError, match="The speaker hiccups"):
        await _announce(hass, KITCHEN, volume=0.6)

    assert players.kitchen.told == [("volume", 0.6), ("volume", KITCHEN_VOLUME)]
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_a_player_back_and_gone_again_is_waited_for(
    hass: HomeAssistant,
) -> None:
    """Test a player back for a moment and gone again is waited for once more."""
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    players.kitchen.drop_off()
    await _async_settle(hass)

    players.kitchen.come_back()
    players.kitchen.drop_off()
    await _async_settle(hass)
    assert not task.done(), "back for a moment was taken for back"

    players.kitchen.come_back()
    response = await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert response[KITCHEN]["volume_restored"] is True  # type: ignore[index]


async def test_a_volume_changed_by_hand_stays(hass: HomeAssistant) -> None:
    """Test somebody turning the knob during the announcement keeps their volume."""
    players = await _async_set_up(hass)
    await players.kitchen.async_mute_volume(mute=True)
    players.kitchen.told.clear()

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    players.kitchen.turn_knob(0.8)
    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert players.kitchen.told == [
        ("volume", 0.6),
        ("mute", False),
        ("play", CHIME_TYPE, CHIME, None),
    ]
    assert _volume(hass, KITCHEN) == pytest.approx(0.8)
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": None,
        }
    }


async def test_a_player_without_a_volume_to_set_plays_as_it_is(
    hass: HomeAssistant,
) -> None:
    """Test a player that cannot set its volume plays it, and the answer says so."""
    players = await _async_set_up(hass)

    task = _start(hass, RADIO, volume=0.6)
    await _async_settle(hass)
    players.radio.finish()
    response = await _async_finished(hass, task)

    assert players.radio.told == [("play", CHIME_TYPE, CHIME, None)]
    assert response == {
        RADIO: {
            "announce": False,
            "volume": None,
            "finished": True,
            "volume_restored": None,
        }
    }


async def test_a_player_that_is_off_plays_at_the_volume_it_has(
    hass: HomeAssistant,
) -> None:
    """Test a player that says no volume while off has none set, nor put back."""
    players = await _async_set_up(hass)
    players.kitchen.show(MediaPlayerState.OFF, None)
    assert _volume(hass, KITCHEN) is None

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert players.kitchen.told == [("play", CHIME_TYPE, CHIME, None)]
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": None,
            "finished": True,
            "volume_restored": None,
        }
    }


async def test_many_players_each_get_their_own_volume_back(
    hass: HomeAssistant,
) -> None:
    """Test players announce side by side, and none waits for another to finish."""
    players = await _async_set_up(hass)

    task = _start(hass, [KITCHEN, LIVING_ROOM], volume=0.6)
    await _async_settle(hass)

    assert _volume(hass, KITCHEN) == pytest.approx(0.6)
    assert _volume(hass, LIVING_ROOM) == pytest.approx(0.6)

    players.living_room.finish()
    await _async_settle(hass)

    assert _volume(hass, LIVING_ROOM) == pytest.approx(LIVING_ROOM_VOLUME)
    assert _volume(hass, KITCHEN) == pytest.approx(0.6), "the kitchen was not done"

    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": True,
        },
        LIVING_ROOM: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": True,
        },
    }


async def test_one_player_failing_still_lets_the_others_finish(
    hass: HomeAssistant,
) -> None:
    """Test the call says a player failed only once every player is back."""
    players = await _async_set_up(hass)
    players.kitchen.refuses = HomeAssistantError("The speaker says no")

    task = _start(hass, [KITCHEN, LIVING_ROOM], volume=0.6)
    await _async_settle(hass)

    assert not task.done(), "the call gave up on the living room"
    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)

    players.living_room.finish()
    with pytest.raises(HomeAssistantError, match="The speaker says no"):
        await _async_finished(hass, task)

    assert _volume(hass, LIVING_ROOM) == pytest.approx(LIVING_ROOM_VOLUME)


async def test_stopping_before_it_starts_is_not_the_end(
    hass: HomeAssistant,
) -> None:
    """Test a player putting away what it played first is not done yet.

    A player that was playing stops for the announcement first, then plays
    it. Only stopping after that is the end. This one says nothing about
    what it plays, so playing again looks just like before the call: the
    stop in between is what says it started.
    """
    players = await _async_set_up(hass)
    players.living_room.show(MediaPlayerState.PLAYING, None)
    players.living_room.says_it_plays = False

    task = _start(hass, LIVING_ROOM, volume=0.6)
    await _async_settle(hass)

    players.living_room.show(MediaPlayerState.IDLE, None)
    await _async_settle(hass)
    assert not task.done(), "it took stopping the music for the end"

    players.living_room.show(MediaPlayerState.PLAYING, None)
    await _async_settle(hass)
    assert not task.done()

    players.living_room.finish()
    response = await _async_finished(hass, task)

    assert response[LIVING_ROOM]["finished"] is True  # type: ignore[index]
    assert _volume(hass, LIVING_ROOM) == pytest.approx(LIVING_ROOM_VOLUME)


async def test_what_the_announcement_says_later_is_not_the_end(
    hass: HomeAssistant,
) -> None:
    """Test a player that names what it plays a moment late is still playing it."""
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.show(MediaPlayerState.PLAYING, None)
    players.kitchen.show(MediaPlayerState.PLAYING, CHIME)
    await _async_settle(hass)
    assert not task.done(), "naming the chime was taken for the end"

    players.kitchen.finish()
    await _async_finished(hass, task)


async def test_a_player_dropping_off_gets_its_volume_once_back(
    hass: HomeAssistant,
) -> None:
    """Test a player going out of reach is not waited on to play, only to come back.

    Before it said it played anything, too: a player out of reach never will.
    """
    players = await _async_set_up(hass)
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.drop_off()
    await _async_settle(hass)
    assert not task.done(), "it gave up on the volume while the player was away"

    players.kitchen.come_back()
    response = await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": True,
        }
    }


async def test_a_player_that_stays_away_does_not_get_its_volume_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player out of reach for the whole timeout keeps the announcement volume."""
    players = await _async_set_up(hass)

    task = _start(hass, KITCHEN, volume=0.6, timeout=10)
    await _async_settle(hass)
    players.kitchen.drop_off()
    await _async_settle(hass)
    assert not task.done()

    await _async_pass(hass, freezer, 11)
    response = await _async_finished(hass, task)

    assert players.kitchen.told == [
        ("volume", 0.6),
        ("play", CHIME_TYPE, CHIME, None),
    ]
    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": False,
        }
    }


async def test_a_title_alone_is_not_something_new(hass: HomeAssistant) -> None:
    """Test a new title on what was playing is not the announcement starting.

    Taken for it, stopping the music for the announcement would be the end.
    """
    players = await _async_set_up(hass)
    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC, "Track one")
    players.kitchen.says_it_plays = False

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)

    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC, "Track two")
    players.kitchen.show(MediaPlayerState.IDLE, None)
    await _async_settle(hass)
    assert not task.done(), "a new title was taken for the announcement"

    players.kitchen.show(MediaPlayerState.PLAYING, CHIME)
    players.kitchen.finish()
    await _async_finished(hass, task)


async def test_a_player_moving_on_is_done(hass: HomeAssistant) -> None:
    """Test a player going on to something else after the announcement is done."""
    players = await _async_set_up(hass)

    task = _start(hass, KITCHEN, volume=0.6)
    await _async_settle(hass)
    assert not task.done()

    players.kitchen.show(MediaPlayerState.PLAYING, MUSIC)
    await _async_finished(hass, task)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_a_timeout_of_the_player_itself_is_an_error(
    hass: HomeAssistant,
) -> None:
    """Test a player raising a timeout of its own fails the call, volume put back."""
    players = await _async_set_up(hass)
    players.kitchen.refuses = TimeoutError("The speaker took too long")

    with pytest.raises(TimeoutError, match="The speaker took too long"):
        await _announce(hass, KITCHEN, volume=0.6)

    assert _volume(hass, KITCHEN) == pytest.approx(KITCHEN_VOLUME)


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a player the caller may not control refuses the call, the rest included."""
    players = await _async_set_up(hass)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {KITCHEN: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _announce(hass, [KITCHEN, LIVING_ROOM], context=context, volume=0.6)

    assert players.kitchen.told == []
    assert players.living_room.told == []


async def test_every_call_carries_the_callers_context(hass: HomeAssistant) -> None:
    """Test the volume, the announcement and putting back are the caller's."""
    players = await _async_set_up(hass)
    context = Context()
    contexts: list[str] = []
    hass.bus.async_listen(
        "call_service", lambda event: contexts.append(event.context.id)
    )

    task = _start(hass, KITCHEN, volume=0.6, context=context)
    await _async_settle(hass)
    players.kitchen.finish()
    await _async_finished(hass, task)

    # The announce call itself, then the volume, the play and the volume back.
    assert contexts == [context.id] * 4


async def test_the_media_selector_and_the_fields_of_play_media_both_work(
    hass: HomeAssistant,
) -> None:
    """Test what the media selector hands over, and the two fields written out."""
    players = await _async_set_up(hass)
    picked = selector.MediaSelector()(
        {
            "entity_id": KITCHEN,
            "media_content_id": CHIME,
            "media_content_type": CHIME_TYPE,
            "metadata": {"title": "Doorbell"},
        }
    )

    task = _start(hass, KITCHEN, media=picked)
    await _async_settle(hass)
    players.kitchen.finish()
    await _async_finished(hass, task)

    task = asyncio.create_task(
        hass.services.async_call(
            "media_player",
            "announce",
            {
                "entity_id": KITCHEN,
                "media_content_id": "https://example.com/ding.mp3",
                "media_content_type": "music",
            },
            blocking=True,
        )
    )
    await _async_settle(hass)
    players.kitchen.finish()
    await _async_finished(hass, task)

    assert [told for told in players.kitchen.told if told[0] == "play"] == [
        ("play", CHIME_TYPE, CHIME, None),
        ("play", "music", "https://example.com/ding.mp3", None),
    ]


async def test_what_makes_no_sense_is_refused(hass: HomeAssistant) -> None:
    """Test media given twice, a volume past full, and a timeout past the cap."""
    await _async_set_up(hass)

    for data in (
        {
            "media": {"media_content_id": CHIME, "media_content_type": CHIME_TYPE},
            "media_content_id": CHIME,
        },
        {"volume": 1.5},
        {"timeout": 0},
        {"timeout": 301},
    ):
        with pytest.raises(vol.Invalid):
            await _announce(hass, KITCHEN, **data)


@pytest.mark.parametrize(
    ("entity_id", "translation_key"),
    [
        ("all", "announce_everything"),
        (HEATER, "announce_not_a_media_player"),
        (GONE, "announce_unavailable"),
        ("media_player.nowhere", "announce_unavailable"),
    ],
)
async def test_what_cannot_announce_is_refused(
    hass: HomeAssistant, entity_id: str, translation_key: str
) -> None:
    """Test what is named outright and cannot play an announcement says why."""
    players = await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        # Everything is only everything on its own: in a list, it is no entity ID.
        await _announce(
            hass, entity_id if entity_id == "all" else [KITCHEN, entity_id], volume=0.6
        )

    assert raised.value.translation_key == translation_key
    assert players.kitchen.told == []


async def test_a_player_that_cannot_play_is_refused(hass: HomeAssistant) -> None:
    """Test a media player that cannot play media, named outright, says why."""
    players = await _async_set_up(hass)
    players.radio._attr_supported_features = MediaPlayerEntityFeature.VOLUME_SET  # noqa: SLF001  # pylint: disable=protected-access
    players.radio.async_write_ha_state()

    with pytest.raises(ServiceValidationError) as raised:
        await _announce(hass, RADIO, volume=0.6)

    assert raised.value.translation_key == "announce_not_supported"


async def test_an_area_passes_over_what_cannot_announce(hass: HomeAssistant) -> None:
    """Test an area announces on the players that can, and leaves the rest out."""
    players = await _async_set_up(hass)
    area = ar.async_get(hass).async_create("Kitchen")
    entities = er.async_get(hass)
    for entity_id in (KITCHEN, GONE):
        entities.async_update_entity(entity_id, area_id=area.id)

    task = _start(hass, area_id=area.id, volume=0.6)
    await _async_settle(hass)
    players.kitchen.finish()
    response = await _async_finished(hass, task)

    assert response == {
        KITCHEN: {
            "announce": False,
            "volume": 0.6,
            "finished": True,
            "volume_restored": True,
        }
    }

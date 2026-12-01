"""Tests for the media_player.fade_volume and media_player.stop_fade_volume actions."""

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
from homeassistant.const import EVENT_STATE_CHANGED, Platform
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    async_fire_time_changed,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.media_player.fading import (
    DATA_VOLUME_FADES,
    async_get_volume_fades,
    async_setup_volume_fades,
)
from custom_components.spook.ectoplasms.media_player.services import (
    fade_volume,
    stop_fade_volume,
)
from tests.ectoplasms.homeassistant.services.conftest import async_pass

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )

KITCHEN = "media_player.kitchen"
BEDROOM = "media_player.bedroom"
PATIO = "media_player.patio"
ATTIC = "media_player.attic"
RADIO = "media_player.radio"
TELEVISION = "media_player.television"
GONE = "media_player.gone"
GROUP = "media_player.downstairs"
HEATER = "input_boolean.heater"

ONE_SECOND = timedelta(seconds=1)

# Ten seconds at the default interval of one.
TEN_STEPS = 10

# Where the kitchen and the bedroom start.
KITCHEN_VOLUME = 0.5
BEDROOM_VOLUME = 0.2


def _nothing() -> None:
    """Do nothing, which is what a speaker does of its own until a test says."""


# A player's own attributes, and the handles a test pulls on it.
class _Speaker(MediaPlayerEntity):  # pylint: disable=too-many-instance-attributes
    """A speaker that counts the volumes it was told, and can be made touchy."""

    _attr_should_poll = False
    _attr_supported_features = (
        MediaPlayerEntityFeature.VOLUME_SET
        | MediaPlayerEntityFeature.VOLUME_MUTE
        | MediaPlayerEntityFeature.TURN_OFF
    )

    def __init__(
        self,
        name: str,
        volume: float | None,
        *,
        state: MediaPlayerState = MediaPlayerState.PLAYING,
    ) -> None:
        """Initialize the speaker, playing unless told otherwise."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_state = state
        self._attr_volume_level = volume
        self._attr_is_volume_muted = False
        self.told: list[float] = []
        self.while_setting: Callable[[], None] = _nothing
        self.gate: asyncio.Event | None = None

    async def async_set_volume_level(self, volume: float) -> None:
        """Do what it was set to do once, then take the volume."""
        while_setting, self.while_setting = self.while_setting, _nothing
        while_setting()

        if (gate := self.gate) is not None:
            self.gate = None
            await gate.wait()

        self.told.append(volume)
        self._attr_volume_level = volume
        self.async_write_ha_state()

    async def async_mute_volume(self, mute: bool) -> None:  # noqa: FBT001
        """Mute or unmute, the volume left where it is."""
        self._attr_is_volume_muted = mute
        self.async_write_ha_state()

    async def async_turn_off(self) -> None:
        """Turn off, after which it says no volume."""
        self.switch_off()

    def switch_off(self) -> None:
        """Go off by itself, the way a player on a sleep timer does."""
        self._attr_state = MediaPlayerState.OFF
        self.async_write_ha_state()

    def report(self, volume: float | None) -> None:
        """Say a volume of its own, the way a knob on the speaker does."""
        self._attr_volume_level = volume
        self.async_write_ha_state()

    def reach(self, *, available: bool) -> None:
        """Drop off the network, or come back on it."""
        self._attr_available = available
        self.async_write_ha_state()

    def drop_off(self) -> None:
        """Go out of reach, the way a speaker losing its connection mid-command does."""
        self.reach(available=False)


class _LateSpeaker(_Speaker):
    """A speaker that says where it is by itself, after the call that moved it."""

    async def async_set_volume_level(self, volume: float) -> None:
        """Take the volume without saying so, a report does that later."""
        self.told.append(volume)
        self._attr_volume_level = volume


class _Radio(_Speaker):
    """A radio with only its own up and down buttons, no level to set."""

    _attr_supported_features = MediaPlayerEntityFeature.VOLUME_STEP


# Only a bag of the players a test fades, so it has nothing to do of its own,
# and one attribute per player.
# pylint: disable-next=too-few-public-methods,too-many-instance-attributes
class _Players:
    """The players the tests fade, and what stops every fade."""

    def __init__(self) -> None:
        """Make the players, nothing set up yet."""
        self.kitchen = _Speaker("kitchen", KITCHEN_VOLUME)
        self.bedroom = _Speaker("bedroom", BEDROOM_VOLUME)
        self.patio = _Speaker("patio", BEDROOM_VOLUME)
        self.attic = _LateSpeaker("attic", KITCHEN_VOLUME)
        self.radio = _Radio("radio", 0.4)
        self.television = _Speaker("television", 0.3, state=MediaPlayerState.OFF)
        self.gone = _Speaker("gone", 0.3)
        self.stop: Callable[[], None] = lambda: None


async def _async_set_up(hass: HomeAssistant, parallel_updates: int = 0) -> _Players:
    """Set up a kitchen and a bedroom speaker, the players that cannot fade, both actions.

    The attic speaker says its volume late. The radio has no volume to set,
    the television is off, and the one that is gone is unavailable.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"heater": {}}}
    )

    players = _Players()
    players.gone._attr_available = False  # noqa: SLF001  # pylint: disable=protected-access

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(
            entry, [Platform.MEDIA_PLAYER]
        )

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(
            [
                players.kitchen,
                players.bedroom,
                players.patio,
                players.attic,
                players.radio,
                players.television,
                players.gone,
            ]
        )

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

    players.stop = async_setup_volume_fades(hass)
    assert fade_volume.SpookService(hass).async_register()
    assert stop_fade_volume.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return players


async def _async_set_up_group(hass: HomeAssistant, members: list[str]) -> None:
    """Put the given players behind a media player group helper."""
    entry = MockConfigEntry(
        domain="group",
        data={},
        options={
            "group_type": "media_player",
            "name": "Downstairs",
            "entities": members,
            "hide_members": False,
        },
        title="Downstairs",
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


async def _fade(
    hass: HomeAssistant,
    entity_id: str | list[str] | None = None,
    *,
    context: Context | None = None,
    **data: Any,
) -> None:
    """Start a fade, the way an automation would."""
    if entity_id is not None:
        data["entity_id"] = entity_id

    await hass.services.async_call(
        "media_player", "fade_volume", data, blocking=True, context=context
    )
    await hass.async_block_till_done()


async def _stop_fade(
    hass: HomeAssistant, entity_id: str, context: Context | None = None
) -> None:
    """Stop the volume fades on a player."""
    await hass.services.async_call(
        "media_player",
        "stop_fade_volume",
        {"entity_id": entity_id},
        blocking=True,
        context=context,
    )
    await hass.async_block_till_done()


async def _async_wait(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, seconds: int
) -> None:
    """Let a number of seconds go by, one at a time."""
    for _ in range(seconds):
        await async_pass(hass, freezer, ONE_SECOND)


def _volume(hass: HomeAssistant, entity_id: str) -> float | None:
    """Return the volume a player says it is at."""
    state = hass.states.get(entity_id)
    assert state is not None
    return state.attributes.get("volume_level")


async def test_a_fade_down_lands_on_the_target_in_even_steps(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test ten seconds at the default interval is ten steps, the last on target."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})

    assert players.kitchen.told == [], "the first step did not wait its turn"

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx(
        [0.47, 0.44, 0.41, 0.38, 0.35, 0.32, 0.29, 0.26, 0.23, 0.2]
    )
    assert _volume(hass, KITCHEN) == pytest.approx(0.2)
    assert async_get_volume_fades(hass).async_fading() == set()

    await _async_wait(hass, freezer, 3)
    assert len(players.kitchen.told) == TEN_STEPS, "it kept going past the target"


async def test_a_fade_up_lands_on_the_target(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test fading up, at an interval of its own."""
    players = await _async_set_up(hass)

    await _fade(hass, BEDROOM, volume_level=0.8, duration={"seconds": 6}, interval=2)
    await _async_wait(hass, freezer, 6)

    assert players.bedroom.told == pytest.approx([0.4, 0.6, 0.8])


async def test_steps_go_in_whole_percents_and_unchanged_ones_are_not_sent(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a minute from 0.5 to 0.537 is four calls, not sixty.

    Each step is rounded to a whole percent, so most of them change nothing.
    The last one lands on the target as asked, and the one before it is not
    rounded past it.
    """
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.537, duration={"minutes": 1})
    await _async_wait(hass, freezer, 60)

    assert players.kitchen.told == pytest.approx([0.51, 0.52, 0.53, 0.537])


async def test_a_player_already_there_is_sent_nothing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a volume between whole percents is not rounded away and back."""
    players = await _async_set_up(hass)
    players.kitchen.report(0.333)
    await hass.async_block_till_done()

    await _fade(hass, KITCHEN, volume_level=0.333, duration={"seconds": 5})
    await _async_wait(hass, freezer, 5)

    assert players.kitchen.told == []


async def test_a_duration_shorter_than_the_interval_is_one_step(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test two seconds at an interval of five is a single step, at two seconds."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0, duration={"seconds": 2}, interval=5)
    await _async_wait(hass, freezer, 1)

    assert players.kitchen.told == []

    await _async_wait(hass, freezer, 1)

    assert players.kitchen.told == [0]


async def test_somebody_else_changing_the_volume_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a hand on the volume wins, and the player stays where it put it."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 2)

    await hass.services.async_call(
        "media_player",
        "volume_set",
        {"entity_id": KITCHEN, "volume_level": 0.9},
        blocking=True,
    )
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47, 0.44, 0.9])
    assert _volume(hass, KITCHEN) == pytest.approx(0.9)
    assert async_get_volume_fades(hass).async_fading() == set()


async def test_the_callers_script_changing_the_volume_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the same context is not enough to pass for one of Spook's steps.

    A script that starts a fade carries its context into whatever it does
    next, the doorbell that turns the music up included.
    """
    players = await _async_set_up(hass)
    context = Context()

    await _fade(
        hass, KITCHEN, context=context, volume_level=0.2, duration={"seconds": 10}
    )
    await _async_wait(hass, freezer, 2)

    await hass.services.async_call(
        "media_player",
        "volume_set",
        {"entity_id": KITCHEN, "volume_level": 0.9},
        blocking=True,
        context=context,
    )
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47, 0.44, 0.9])


async def test_a_volume_turned_up_a_little_at_a_time_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test nudges that are each a rounding from the last do not add up unseen."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})

    for volume in (0.515, 0.53):
        players.kitchen.report(volume)
        await hass.async_block_till_done()
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == []
    assert _volume(hass, KITCHEN) == pytest.approx(0.53)


async def test_a_player_reporting_late_and_rounded_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a report after Spook's call, rounded on the player's own scale, is on course.

    The attic says where it is by itself, after the call is done, so the
    report has a context of its own.
    """
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)

    for volume in (0.48, 0.455):
        players.attic.report(volume)
        await hass.async_block_till_done()
    await _async_wait(hass, freezer, 9)

    assert len(players.attic.told) == TEN_STEPS
    assert players.attic.told[-1] == pytest.approx(0.2)


async def test_a_late_player_put_back_near_the_start_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test where a late player was at the start does not stay on course.

    The attic never says where it is on Spook's own steps, only after them.
    A hand putting it back near where the fade began is not on its way.
    """
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    for _ in range(4):
        await _async_wait(hass, freezer, 1)
        players.attic.report(players.attic.told[-1])
        await hass.async_block_till_done()

    players.attic.report(0.49)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 6)

    assert players.attic.told == pytest.approx([0.47, 0.44, 0.41, 0.38])
    assert _volume(hass, ATTIC) == pytest.approx(0.49)


async def test_a_coarse_player_keeps_fading_through_an_update_of_its_own(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what a player said on the latest step stays on course.

    A player with a scale of ten says 0.4 when told 0.44, further off than
    the slack. Muted after that, it says the same volume again, which is
    where it was put, not somebody's hand.
    """
    players = await _async_set_up(hass)
    take_volume = players.kitchen.async_set_volume_level

    async def _async_take_coarse_volume(volume: float) -> None:
        await take_volume(round(volume, 1))

    players.kitchen.async_set_volume_level = _async_take_coarse_volume  # type: ignore[method-assign]

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 2)
    assert players.kitchen.told == pytest.approx([0.5, 0.4])

    await hass.services.async_call(
        "media_player",
        "volume_mute",
        {"entity_id": KITCHEN, "is_volume_muted": True},
        blocking=True,
    )
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 8)

    assert len(players.kitchen.told) == TEN_STEPS
    assert players.kitchen.told[-1] == pytest.approx(0.2)


async def test_a_player_reporting_somewhere_else_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a report past the latest step, beyond the slack, stops the fade."""
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)

    players.attic.report(0.44)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 9)

    assert players.attic.told == pytest.approx([0.47])


async def test_a_muted_player_fades_and_stays_muted(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test muting is left alone: the level fades, and it comes back at that."""
    players = await _async_set_up(hass)
    await hass.services.async_call(
        "media_player",
        "volume_mute",
        {"entity_id": KITCHEN, "is_volume_muted": True},
        blocking=True,
    )

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 2})
    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.35, 0.2])
    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.attributes["is_volume_muted"] is True


async def test_somebody_muting_the_player_does_not_stop_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a report that leaves the volume where it was is on course."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 2})
    await hass.services.async_call(
        "media_player",
        "volume_mute",
        {"entity_id": KITCHEN, "is_volume_muted": True},
        blocking=True,
    )
    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.35, 0.2])


async def test_a_coarse_player_muted_between_rounded_steps_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test steps a player rounds to where it already was leave no trace to miss.

    A player with a scale of ten takes 0.49 to 0.46 all as 0.5, so it never
    says it took them. Muted after that, it says 0.5 again: the steps are
    past it by now, but its volume did not move, so nobody touched it.
    """
    players = await _async_set_up(hass)
    take_volume = players.kitchen.async_set_volume_level

    async def _async_take_coarse_volume(volume: float) -> None:
        await take_volume(round(volume, 1))

    players.kitchen.async_set_volume_level = _async_take_coarse_volume  # type: ignore[method-assign]

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 30})
    await _async_wait(hass, freezer, 4)
    assert players.kitchen.told == pytest.approx([0.5] * 4)

    await hass.services.async_call(
        "media_player",
        "volume_mute",
        {"entity_id": KITCHEN, "is_volume_muted": True},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}, "it was stopped"

    await _async_wait(hass, freezer, 26)

    assert players.kitchen.told[-1] == pytest.approx(0.2)


async def test_a_coarse_player_muted_while_its_next_step_waits_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a mute between a rounded step and the next one is nobody's hand.

    Told 0.44, the player says 0.4. The next step, 0.43, is on its way when
    it is muted, still at 0.4: further from the steps than the slack, but
    its volume did not move.
    """
    players = await _async_set_up(hass)
    take_volume = players.kitchen.async_set_volume_level

    async def _async_take_coarse_volume(volume: float) -> None:
        await take_volume(round(volume, 1))

    players.kitchen.async_set_volume_level = _async_take_coarse_volume  # type: ignore[method-assign]

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 30})
    await _async_wait(hass, freezer, 6)
    assert _volume(hass, KITCHEN) == pytest.approx(0.4)

    gate = players.kitchen.gate = asyncio.Event()
    asked = asyncio.Event()
    players.kitchen.while_setting = asked.set
    freezer.tick(ONE_SECOND)
    async_fire_time_changed(hass)
    async with asyncio.timeout(5):
        await asked.wait()

    await hass.services.async_call(
        "media_player",
        "volume_mute",
        {"entity_id": KITCHEN, "is_volume_muted": True},
        blocking=True,
    )

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}, "it was stopped"

    gate.set()
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 23)

    assert players.kitchen.told[-1] == pytest.approx(0.2)


async def test_a_player_turned_off_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player turned off stays off, and is not turned on for the next step."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    await hass.services.async_call(
        "media_player", "turn_off", {"entity_id": KITCHEN}, blocking=True
    )
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])
    assert async_get_volume_fades(hass).async_fading() == set()


async def test_a_player_going_unavailable_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player that drops off is not picked up again when it comes back."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    players.kitchen.reach(available=False)
    await hass.async_block_till_done()
    players.kitchen.reach(available=True)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_player_in_an_unknown_state_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player that says it does not know its state stops its fade.

    It still says a volume, but a player like that is refused a fade, so it
    does not carry one on either.
    """
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    # pylint: disable-next=protected-access
    players.kitchen._attr_state = None  # noqa: SLF001
    players.kitchen.async_write_ha_state()
    await hass.async_block_till_done()

    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.state == "unknown"
    assert state.attributes.get("volume_level") is not None

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_player_no_longer_saying_its_volume_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player that stops reporting a volume has nothing left to fade from."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    players.kitchen.report(None)
    await hass.async_block_till_done()
    players.kitchen.report(0.47)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_player_dropping_off_during_a_step_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player gone while it was told a step is not counted as Spook's doing."""
    players = await _async_set_up(hass)
    players.kitchen.while_setting = players.kitchen.drop_off

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)

    assert async_get_volume_fades(hass).async_fading() == set()

    players.kitchen.reach(available=True)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_step_the_player_refuses_stops_its_fade(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a player that raises on a step is not sent the rest of them."""
    players = await _async_set_up(hass)

    def _refuse() -> None:
        msg = "The speaker did not answer"
        raise HomeAssistantError(msg)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    players.kitchen.while_setting = _refuse
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])
    assert async_get_volume_fades(hass).async_fading() == set()
    assert "Spook stopped fading media_player.kitchen" in caplog.text


async def test_a_new_fade_replaces_the_one_running(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a second fade starts from where the first got to, and the first stops."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 2)
    await _fade(hass, KITCHEN, volume_level=0.64, duration={"seconds": 2})
    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47, 0.44, 0.54, 0.64])


async def test_stop_fade_volume_leaves_the_player_where_it_is(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test `media_player.stop_fade_volume` stops the steps, and sends none of its own."""
    players = await _async_set_up(hass)

    await _fade(hass, [KITCHEN, BEDROOM], volume_level=0.35, duration={"seconds": 3})
    await _async_wait(hass, freezer, 1)
    await _stop_fade(hass, KITCHEN)
    await _async_wait(hass, freezer, 5)

    assert players.kitchen.told == pytest.approx([0.45])
    assert _volume(hass, KITCHEN) == pytest.approx(0.45)
    assert players.bedroom.told == pytest.approx([0.25, 0.3, 0.35]), "it stopped too"


async def test_a_fade_stopped_during_a_step_sends_no_more(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a stop while a step is on its way lets that one land, no more."""
    players = await _async_set_up(hass)
    players.kitchen.while_setting = lambda: async_get_volume_fades(hass).async_stop(
        KITCHEN
    )

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 12)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_slow_player_is_not_sent_two_steps_in_a_row(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a step that comes late leaves the interval before the next one.

    The first step, due at five seconds, takes seven. The second was due at
    ten, so it goes right away, and the third waits for the interval after
    that, at seventeen rather than fifteen.
    """
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.26, duration={"minutes": 1}, interval=5)
    players.kitchen.while_setting = lambda: freezer.tick(timedelta(seconds=7))
    await async_pass(hass, freezer, timedelta(seconds=5))
    await async_pass(hass, freezer, timedelta(0))

    assert players.kitchen.told == pytest.approx([0.48, 0.46])

    await async_pass(hass, freezer, timedelta(seconds=3))
    assert players.kitchen.told == pytest.approx([0.48, 0.46]), "sent too soon"

    await async_pass(hass, freezer, timedelta(seconds=2))
    assert players.kitchen.told == pytest.approx([0.48, 0.46, 0.44])

    players.stop()


async def _async_hold_a_step(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, players: _Players
) -> asyncio.Event:
    """Start a fade on the kitchen whose first step is held back, return the gate."""
    gate = players.kitchen.gate = asyncio.Event()
    asked = asyncio.Event()
    players.kitchen.while_setting = asked.set

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})

    # Not waited for: the first step is held at the gate, on purpose.
    freezer.tick(ONE_SECOND)
    async_fire_time_changed(hass)
    async with asyncio.timeout(5):
        await asked.wait()

    return gate


def _start_fading(hass: HomeAssistant, volume_level: float) -> asyncio.Task[Any]:
    """Ask for a fade on the kitchen in the background, for it may have to wait."""
    return hass.async_create_background_task(
        hass.services.async_call(
            "media_player",
            "fade_volume",
            {
                "entity_id": KITCHEN,
                "volume_level": volume_level,
                "duration": {"seconds": 2},
            },
            blocking=True,
        ),
        f"a fade to {volume_level}",
    )


async def test_a_fade_replacing_one_mid_step_is_not_stopped_by_its_landing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the new fade reads the volume after the old step landed.

    Started while the old step was still on its way, the old one landing in
    a context of its own, somewhere off the new course, would read as
    somebody else changing the volume and stop the new fade.
    """
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)

    replacing = _start_fading(hass, 0.87)
    await asyncio.sleep(0)
    gate.set()
    async with asyncio.timeout(5):
        await replacing
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.47, 0.67, 0.87])


async def test_a_fade_after_a_stop_waits_for_the_step_on_its_way(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a stopped fade's step still on its way is waited for, too."""
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)

    # Not waited for after: the held step would keep that waiting.
    await hass.services.async_call(
        "media_player", "stop_fade_volume", {"entity_id": KITCHEN}, blocking=True
    )
    fading = _start_fading(hass, 0.9)
    await asyncio.sleep(0)
    gate.set()
    async with asyncio.timeout(5):
        await fading
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told[-1] == pytest.approx(0.9)


async def test_the_latest_of_two_waiting_fades_wins(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a request that waited gives way to one asked for after it."""
    players = await _async_set_up(hass)
    fades = async_get_volume_fades(hass)
    older = fades.async_ask(KITCHEN)

    await _fade(hass, KITCHEN, volume_level=0.3, duration={"seconds": 2})

    assert not fades.async_has_turn(KITCHEN, older), "the older one would go"

    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told[-1] == pytest.approx(0.3)


async def test_an_older_request_leaves_a_newer_fade_on_its_next_player(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a request that waited on the kitchen does not stop the patio's newer fade.

    The patio comes after the kitchen, so the older request only gets to it
    once its wait on the kitchen is over.
    """
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)

    older = hass.async_create_background_task(
        hass.services.async_call(
            "media_player",
            "fade_volume",
            {
                "entity_id": [KITCHEN, PATIO],
                "volume_level": 1,
                "duration": {"seconds": 10},
            },
            blocking=True,
        ),
        "an older fade",
    )
    await asyncio.sleep(0)
    await hass.services.async_call(
        "media_player",
        "fade_volume",
        {"entity_id": PATIO, "volume_level": 0.6, "duration": {"seconds": 10}},
        blocking=True,
    )
    gate.set()
    async with asyncio.timeout(5):
        await older
    await hass.async_block_till_done()

    assert PATIO in async_get_volume_fades(hass).async_fading(), "it was stopped"

    await _async_wait(hass, freezer, 10)

    assert players.patio.told[-1] == pytest.approx(0.6)


async def test_the_last_step_lands_exactly_on_a_target_between_percents(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the last step is the target as asked, not rounded toward the start."""
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.336, duration={"seconds": 2})
    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.42, 0.336])


async def test_somebody_else_changing_the_volume_during_a_step_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a change in a context of its own is not Spook's, step on its way or not."""
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)

    await hass.services.async_call(
        "media_player",
        "volume_set",
        {"entity_id": KITCHEN, "volume_level": 0.9},
        blocking=True,
    )
    gate.set()
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == set()

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.9, 0.47])


async def test_a_player_turning_off_during_a_step_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a player that goes off while it is told a step has nowhere to go."""
    players = await _async_set_up(hass)
    players.kitchen.while_setting = players.kitchen.switch_off

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)

    assert async_get_volume_fades(hass).async_fading() == set()

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_a_stop_while_a_fade_waits_to_replace_one_wins(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a fade still waiting for a step to land gives way to a stop after it."""
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)

    waiting = _start_fading(hass, 0.9)
    await asyncio.sleep(0)
    await hass.services.async_call(
        "media_player", "stop_fade_volume", {"entity_id": KITCHEN}, blocking=True
    )
    gate.set()
    async with asyncio.timeout(5):
        await waiting
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == set()

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told == pytest.approx([0.47])


async def test_an_interval_past_an_hour_is_refused_and_leaves_the_fade_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an interval too long to work out a step for refuses the call.

    Let through, it would stop the fade running, and then fail to start its
    own: the time of its first step is past what a date can hold.
    """
    players = await _async_set_up(hass)

    await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 10})

    with pytest.raises(vol.Invalid):
        await _fade(
            hass, KITCHEN, volume_level=0.9, duration={"seconds": 10}, interval=1e20
        )

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}

    await _async_wait(hass, freezer, 10)

    assert players.kitchen.told[-1] == pytest.approx(0.2)


async def test_a_player_waiting_on_its_old_step_does_not_hold_up_the_next(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the old fade on the patio stops at once, the kitchen still landing.

    The kitchen comes first, and waits for its old step. Taken one at a
    time, the patio's old fade would keep going down all the while.
    """
    players = await _async_set_up(hass)
    await _fade(hass, PATIO, volume_level=0, duration={"seconds": 10})
    first = asyncio.Event()
    players.patio.while_setting = first.set
    gate = await _async_hold_a_step(hass, freezer, players)
    async with asyncio.timeout(5):
        await first.wait()

    second = asyncio.Event()
    players.patio.while_setting = second.set
    taking_over = hass.async_create_background_task(
        hass.services.async_call(
            "media_player",
            "fade_volume",
            {
                "entity_id": [KITCHEN, PATIO],
                "volume_level": 1,
                "duration": {"seconds": 10},
            },
            blocking=True,
        ),
        "a fade over both",
    )
    await asyncio.sleep(0)
    freezer.tick(ONE_SECOND)
    async_fire_time_changed(hass)
    async with asyncio.timeout(5):
        await second.wait()

    assert players.patio.told[1] > players.patio.told[0], "the old fade went on"

    gate.set()
    async with asyncio.timeout(5):
        await taking_over
    await hass.async_block_till_done()
    players.stop()


async def test_a_late_report_of_the_replaced_step_keeps_the_new_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the old fade's step, said late, is not somebody else's hand.

    The attic takes a step without saying so. The new fade reads where it is
    before the attic says where the old step put it.
    """
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    await _fade(hass, ATTIC, volume_level=0.9, duration={"seconds": 2})

    players.attic.report(0.47)
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == {ATTIC}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    assert players.attic.told == pytest.approx([0.47, 0.7, 0.9])


async def test_a_late_report_two_fades_back_keeps_the_newest_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a fade replaced before its first step passes on what it replaced.

    The second fade never sends a step before a third takes over. The attic
    then says where the first fade put it, which is nobody's hand.
    """
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    await _fade(hass, ATTIC, volume_level=0.9, duration={"seconds": 2})
    await _fade(hass, ATTIC, volume_level=0.1, duration={"seconds": 2})

    players.attic.report(0.47)
    await hass.async_block_till_done()

    assert async_get_volume_fades(hass).async_fading() == {ATTIC}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    assert players.attic.told == pytest.approx([0.47, 0.3, 0.1])


async def test_fades_asked_for_again_and_again_do_not_pile_up(
    hass: HomeAssistant,
) -> None:
    """Test a fade that never sent a step is not kept by the one after it.

    The kitchen is already where it goes, so none of these sends a step.
    Each new one keeps nothing of the ones before.
    """
    players = await _async_set_up(hass)

    for _ in range(3):
        await _fade(
            hass, KITCHEN, volume_level=KITCHEN_VOLUME, duration={"minutes": 15}
        )

    # pylint: disable-next=protected-access
    newest = async_get_volume_fades(hass)._fades[KITCHEN]  # noqa: SLF001
    assert newest._replaced is None  # noqa: SLF001  # pylint: disable=protected-access

    players.stop()


async def test_the_replaced_fade_counts_only_until_the_first_step(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test once the new fade sent a step, the old one's course no longer counts."""
    players = await _async_set_up(hass)

    await _fade(hass, ATTIC, volume_level=0.2, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    await _fade(hass, ATTIC, volume_level=0.9, duration={"seconds": 2})
    await _async_wait(hass, freezer, 1)

    players.attic.report(0.47)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 1)

    assert players.attic.told == pytest.approx([0.47, 0.7])
    assert async_get_volume_fades(hass).async_fading() == set()


async def test_a_step_that_landed_is_not_waited_for_again(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a fade stopped with a step on its way is forgotten once it lands."""
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)
    fades = async_get_volume_fades(hass)

    await hass.services.async_call(
        "media_player", "stop_fade_volume", {"entity_id": KITCHEN}, blocking=True
    )

    assert KITCHEN in fades._landing  # noqa: SLF001  # pylint: disable=protected-access

    gate.set()
    await hass.async_block_till_done()

    assert not fades._landing  # noqa: SLF001  # pylint: disable=protected-access


async def test_unloading_spook_stops_every_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test nothing fades on after Spook is gone."""
    players = await _async_set_up(hass)

    await _fade(hass, [KITCHEN, BEDROOM], volume_level=0.3, duration={"seconds": 10})
    await _async_wait(hass, freezer, 1)
    players.stop()
    await _async_wait(hass, freezer, 10)

    assert len(players.kitchen.told) == 1
    assert len(players.bedroom.told) == 1
    assert DATA_VOLUME_FADES not in hass.data


async def test_a_fade_waiting_when_spook_goes_does_not_start(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test Spook going away while a fade waits leaves nothing fading after."""
    players = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, freezer, players)
    fades = async_get_volume_fades(hass)

    waiting = _start_fading(hass, 0.9)
    await asyncio.sleep(0)
    players.stop()
    gate.set()
    async with asyncio.timeout(5):
        await waiting
    await hass.async_block_till_done()

    assert not fades.async_fading(), "a fade started after Spook went"


async def test_one_at_a_time_platforms_are_not_held_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a platform that does one call at a time still gets every step."""
    players = await _async_set_up(hass, parallel_updates=1)

    async with asyncio.timeout(5):
        await _fade(hass, KITCHEN, volume_level=0.2, duration={"seconds": 2})
        await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.35, 0.2])


@pytest.mark.parametrize(
    ("entity_id", "translation_key"),
    [
        (HEATER, "fade_volume_not_a_media_player"),
        (RADIO, "fade_volume_not_supported"),
        (TELEVISION, "fade_volume_unknown"),
        (GONE, "fade_volume_unavailable"),
        ("media_player.nowhere", "fade_volume_unavailable"),
        ("all", "fade_volume_everything"),
        # One that cannot fade spoils the call for the one that can.
        ([KITCHEN, RADIO], "fade_volume_not_supported"),
    ],
)
async def test_what_cannot_fade_is_refused(
    hass: HomeAssistant, entity_id: str | list[str], translation_key: str
) -> None:
    """Test a player named outright that cannot fade refuses the call, before any step."""
    players = await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _fade(hass, entity_id, volume_level=0.2, duration={"minutes": 1})

    assert raised.value.translation_key == translation_key
    assert async_get_volume_fades(hass).async_fading() == set()
    assert players.kitchen.told == []


async def test_a_player_that_says_no_volume_is_not_turned_on(
    hass: HomeAssistant,
) -> None:
    """Test the television, off, is refused and left off."""
    await _async_set_up(hass)

    with pytest.raises(ServiceValidationError):
        await _fade(hass, TELEVISION, volume_level=0.2, duration={"minutes": 1})

    state = hass.states.get(TELEVISION)
    assert state is not None
    assert state.state == "off"


@pytest.mark.parametrize(
    "data",
    [
        {"volume_level": 0.2, "duration": {"minutes": 1}, "interval": 0.5},
        {"volume_level": 0.2, "duration": 0},
        {"volume_level": 1.5, "duration": {"minutes": 1}},
        {"volume_level": -0.1, "duration": {"minutes": 1}},
        {"duration": {"minutes": 1}},
        {"volume_level": 0.2},
    ],
)
async def test_what_makes_no_sense_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Test an interval under a second, no duration, or no volume, does not pass."""
    await _async_set_up(hass)

    with pytest.raises(vol.Invalid):
        await _fade(hass, KITCHEN, **data)


@pytest.mark.parametrize(
    ("entity_id", "translation_key"),
    [(HEATER, "fade_volume_not_a_media_player"), ("all", "fade_volume_everything")],
)
async def test_what_stop_fade_volume_refuses(
    hass: HomeAssistant, entity_id: str, translation_key: str
) -> None:
    """Test `media_player.stop_fade_volume` refuses what `fade_volume` refuses."""
    await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _stop_fade(hass, entity_id)

    assert raised.value.translation_key == translation_key


async def test_an_area_passes_over_what_cannot_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a room fades what can, and leaves the rest of it be."""
    players = await _async_set_up(hass)
    area = ar.async_get(hass).async_create("Living room")
    entities = er.async_get(hass)
    for entity_id in (KITCHEN, RADIO, TELEVISION, GONE):
        entities.async_update_entity(entity_id, area_id=area.id)

    await _fade(hass, area_id=area.id, volume_level=0.2, duration={"seconds": 1})
    await _async_wait(hass, freezer, 1)

    assert players.kitchen.told == pytest.approx([0.2])
    assert players.radio.told == []
    assert players.television.told == []
    state = hass.states.get(TELEVISION)
    assert state is not None
    assert state.state == "off"


async def test_a_media_player_group_fades_member_by_member(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test each member fades from its own volume, not from the group's."""
    players = await _async_set_up(hass)
    await _async_set_up_group(hass, [KITCHEN, BEDROOM])

    await _fade(hass, GROUP, volume_level=0.4, duration={"seconds": 2})

    assert async_get_volume_fades(hass).async_fading() == {KITCHEN, BEDROOM}

    await _async_wait(hass, freezer, 2)

    assert players.kitchen.told == pytest.approx([0.45, 0.4])
    assert players.bedroom.told == pytest.approx([0.3, 0.4])


async def test_an_old_style_group_fades_its_players_and_passes_over_the_rest(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_read_only_user: MockUser,
) -> None:
    """Test a group is not refused for being a group, nor for what is not a player.

    Its input boolean is none of this action's business, its permissions
    included, and its radio has no volume to set.
    """
    players = await _async_set_up(hass)
    assert await async_setup_component(
        hass, "group", {"group": {"living": {"entities": [KITCHEN, RADIO, HEATER]}}}
    )
    await hass.async_block_till_done()
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {KITCHEN: True, RADIO: True}}}
    )

    await _fade(
        hass,
        "group.living",
        context=Context(user_id=hass_read_only_user.id),
        volume_level=0.2,
        duration={"seconds": 1},
    )
    await _async_wait(hass, freezer, 1)

    assert players.kitchen.told == pytest.approx([0.2])


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a player the caller may not control refuses the call, the rest included."""
    players = await _async_set_up(hass)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {KITCHEN: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _fade(
            hass,
            [KITCHEN, BEDROOM],
            context=context,
            volume_level=0.2,
            duration={"minutes": 1},
        )

    assert async_get_volume_fades(hass).async_fading() == set()

    await _fade(
        hass, KITCHEN, context=context, volume_level=0.2, duration={"minutes": 1}
    )
    assert async_get_volume_fades(hass).async_fading() == {KITCHEN}

    with pytest.raises(Unauthorized):
        await _stop_fade(hass, BEDROOM, context=context)

    await _stop_fade(hass, KITCHEN, context=context)
    assert async_get_volume_fades(hass).async_fading() == set()
    assert players.kitchen.told == []


async def test_every_step_carries_the_callers_context(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Test the logbook and the permissions see the caller behind every step."""
    await _async_set_up(hass)
    context = Context(user_id=hass_admin_user.id)
    seen: list[Context] = []

    def _record(event: Event) -> None:
        if event.data["entity_id"] == KITCHEN:
            seen.append(event.context)

    hass.bus.async_listen(EVENT_STATE_CHANGED, _record)

    await _fade(
        hass, KITCHEN, context=context, volume_level=0.2, duration={"seconds": 3}
    )
    await _async_wait(hass, freezer, 3)

    assert [step.id for step in seen] == [context.id] * 3
    assert all(step.user_id == hass_admin_user.id for step in seen)

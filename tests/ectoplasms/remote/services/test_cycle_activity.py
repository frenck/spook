"""Tests for stepping a remote to its next or previous activity."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.remote import RemoteEntity, RemoteEntityFeature
from homeassistant.const import STATE_OFF, STATE_ON, Platform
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

ACTIVITY = Kind(
    platform=Platform.REMOTE,
    action="activity",
    current="current_activity",
    values="activity_list",
    method="async_turn_on",
    feature=RemoteEntityFeature.ACTIVITY,
    own=("Watch TV", "Listen to music", "Play a game"),
)

# What a Harmony hub reports as its activity while it is off. It is not in
# its list of activities.
POWER_OFF = "PowerOff"


class Hub(Remembering, RemoteEntity):
    """A hub with activities, that remembers which it was told to start."""

    kind = ACTIVITY

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on, starting an activity if one was given."""
        self._attr_is_on = True
        if "activity" in kwargs:
            self.take(kwargs["activity"])
        else:
            self.async_write_ha_state()

    def power_off(self) -> None:
        """Be off, before it is set up."""
        self._attr_is_on = False


class TestActivity(CycleContract):
    """Every rule, for a remote's activities."""

    kind = ACTIVITY
    entity = Hub


@pytest.mark.parametrize(("direction", "expected"), [("next", 0), ("previous", -1)])
async def test_a_hub_that_is_off_starts_one_end(
    hass: HomeAssistant, direction: str, expected: int
) -> None:
    """Test a hub that is off, reporting an activity outside its list.

    A Harmony hub that is off says its activity is `PowerOff`, which is not
    one of its activities. Next starts the first, previous the last, and
    either turns the hub on: that is what starting an activity does.
    """
    living = Hub("living room", POWER_OFF)
    living.power_off()
    await async_set_up(hass, ACTIVITY, living)
    state = hass.states.get(ACTIVITY.living_room)
    assert state is not None
    assert state.state == STATE_OFF

    await async_step(hass, ACTIVITY, direction, ACTIVITY.living_room)

    assert living.told == [ACTIVITY.own[expected]]
    state = hass.states.get(ACTIVITY.living_room)
    assert state is not None
    assert state.state == STATE_ON


async def test_only_the_options_check_stops_an_activity_it_does_not_have(
    hass: HomeAssistant,
) -> None:
    """Test Spook refuses an activity Home Assistant's own action lets through.

    `remote.turn_on` hands any activity to the remote, listed or not.
    Stepping, the check against the remote's own list is the only one.
    """
    living = Hub("living room", "Watch TV")
    await async_set_up(hass, ACTIVITY, living)

    with pytest.raises(ServiceValidationError):
        await async_step(
            hass,
            ACTIVITY,
            "next",
            ACTIVITY.living_room,
            options=["Watch TV", "Karaoke"],
        )
    assert not living.told

    await hass.services.async_call(
        "remote",
        "turn_on",
        {"entity_id": ACTIVITY.living_room, "activity": "Karaoke"},
        blocking=True,
    )
    assert living.told == ["Karaoke"]

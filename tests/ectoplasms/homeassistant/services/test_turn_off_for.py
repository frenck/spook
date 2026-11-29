"""Tests for the homeassistant.turn_off_for action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING

from homeassistant.components.fan import FanEntityFeature
from homeassistant.components.media_player import MediaPlayerEntityFeature
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service
import pytest
import voluptuous as vol

from .conftest import (
    BULB,
    HALLWAY,
    PORCH,
    async_pass,
    async_restart_the_register,
    async_set_up_holding,
    register,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceCall

HALF_AN_HOUR = timedelta(minutes=30)
A_BIT_LONGER = HALF_AN_HOUR + timedelta(minutes=1)
SWITCHES_BOTH_WAYS = (
    MediaPlayerEntityFeature.TURN_ON | MediaPlayerEntityFeature.TURN_OFF
)


async def _turn_off_for(
    hass: HomeAssistant,
    target: dict,
    duration: dict | None = None,
    context: Context | None = None,
) -> None:
    """Call the action, the way an automation would."""
    data = {**target}
    if duration is not None:
        data["duration"] = duration
    elif "duration" not in data:
        data["duration"] = {"minutes": 30}

    await hass.services.async_call(
        "homeassistant", "turn_off_for", data, blocking=True, context=context
    )
    await hass.async_block_till_done()


async def test_a_light_held_off_comes_back_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Off now, and back on without anybody remembering."""
    lights = await async_set_up_holding(hass)

    await _turn_off_for(hass, {"entity_id": HALLWAY})

    assert hass.states.get(HALLWAY).state == "off"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(HALLWAY).state == "on", "it stayed off"
    assert register(hass).async_until(HALLWAY) is None
    assert lights[HALLWAY].calls == ["off", "on"]

    register(hass).async_stop()


async def test_the_caller_travels_with_the_switching_off(hass: HomeAssistant) -> None:
    """An automation watching the light can still tell who asked."""
    await async_set_up_holding(hass)

    asked = Context()
    await _turn_off_for(hass, {"entity_id": HALLWAY}, context=asked)

    assert hass.states.get(HALLWAY).context.id == asked.id

    register(hass).async_stop()


async def test_a_hold_survives_a_restart(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A light left off would stay off, which is the whole point again."""
    await async_set_up_holding(hass)
    await _turn_off_for(hass, {"entity_id": HALLWAY})

    await async_pass(hass, freezer, timedelta(minutes=10))
    await async_restart_the_register(hass)

    assert hass.states.get(HALLWAY).state == "off", "the restart put it back early"

    await async_pass(hass, freezer, timedelta(minutes=21))

    assert hass.states.get(HALLWAY).state == "on", "it stayed off past its time"

    register(hass).async_stop()


async def test_a_deadline_that_passed_while_down_is_caught_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Home Assistant was down when the time came, so it happens at the start."""
    await async_set_up_holding(hass)
    await _turn_off_for(hass, {"entity_id": HALLWAY})
    register(hass).async_stop()

    freezer.tick(timedelta(hours=2))
    await async_restart_the_register(hass)

    assert hass.states.get(HALLWAY).state == "on", "it was left off for good"

    register(hass).async_stop()


async def test_switching_it_on_by_hand_ends_the_hold(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Somebody wanted the light, so the hold is over, and stays over."""
    lights = await async_set_up_holding(hass)
    await _turn_off_for(hass, {"entity_id": HALLWAY})

    lights[HALLWAY].flip(on=True)
    await hass.async_block_till_done()

    assert register(hass).async_until(HALLWAY) is None, "it kept counting down"

    lights[HALLWAY].flip(on=False)
    await hass.async_block_till_done()
    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(HALLWAY).state == "off", "it lit what a person put out"
    assert lights[HALLWAY].calls == ["off"]

    register(hass).async_stop()


async def test_a_light_already_off_is_left_alone(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Turning it on later would light what somebody put out."""
    lights = await async_set_up_holding(hass)

    with caplog.at_level(logging.WARNING):
        await _turn_off_for(hass, {"entity_id": PORCH})

    assert f"left {PORCH} alone" in caplog.text

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert not lights[PORCH].calls

    register(hass).async_stop()


async def test_an_area_holds_each_light(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Everything in the room that is on goes off, and comes back on."""
    lights = await async_set_up_holding(hass)
    lights[BULB].flip(on=True)
    await hass.async_block_till_done()

    bedroom = ar.async_get(hass).async_create("Bedroom")
    for entity_id in (HALLWAY, BULB):
        er.async_get(hass).async_update_entity(entity_id, area_id=bedroom.id)

    await _turn_off_for(hass, {"area_id": bedroom.id})

    assert hass.states.get(HALLWAY).state == "off"
    assert hass.states.get(BULB).state == "off"
    assert hass.states.get(PORCH).state == "off", "it was never in the room"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(HALLWAY).state == "on"
    assert hass.states.get(BULB).state == "on"
    assert not lights[PORCH].calls

    register(hass).async_stop()


async def test_something_not_plainly_on_or_off_is_refused(hass: HomeAssistant) -> None:
    """A media player that is playing has no plain way back."""
    lights = await async_set_up_holding(hass)
    async_mock_service(hass, "media_player", "turn_on")
    async_mock_service(hass, "media_player", "turn_off")
    hass.states.async_set(
        "media_player.kitchen",
        "playing",
        {"supported_features": SWITCHES_BOTH_WAYS},
    )

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_off_for(hass, {"entity_id": [HALLWAY, "media_player.kitchen"]})

    assert refused.value.translation_key == "hold_not_on_or_off"
    assert refused.value.translation_placeholders == {
        "entity_id": "media_player.kitchen",
        "state": "playing",
    }
    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_a_player_that_cannot_be_turned_back_on_is_refused(
    hass: HomeAssistant,
) -> None:
    """Turned off, it would stay off: the way back is not one it supports.

    The domain has both actions, so only the entity can say. Home Assistant
    turns down `media_player.turn_on` for a player without the feature.
    """
    lights = await async_set_up_holding(hass)
    async_mock_service(hass, "media_player", "turn_on")
    turned_off = async_mock_service(hass, "media_player", "turn_off")
    hass.states.async_set(
        "media_player.kitchen",
        "on",
        {"supported_features": MediaPlayerEntityFeature.TURN_OFF},
    )

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_off_for(hass, {"entity_id": [HALLWAY, "media_player.kitchen"]})

    assert refused.value.translation_key == "hold_cannot_switch"
    assert not turned_off
    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_a_fan_that_switches_both_ways_is_held(hass: HomeAssistant) -> None:
    """The check is on what it supports, not on it being a fan."""
    await async_set_up_holding(hass)
    async_mock_service(hass, "fan", "turn_on")
    turned_off = async_mock_service(hass, "fan", "turn_off")
    hass.states.async_set(
        "fan.bathroom",
        "on",
        {"supported_features": FanEntityFeature.TURN_ON | FanEntityFeature.TURN_OFF},
    )

    await _turn_off_for(hass, {"entity_id": "fan.bathroom"})

    assert [call.data["entity_id"] for call in turned_off] == ["fan.bathroom"]
    assert register(hass).async_until("fan.bathroom") is not None

    register(hass).async_stop()


async def _async_set_up_light_group(
    hass: HomeAssistant, name: str, members: list[str]
) -> str:
    """Set up a light group from YAML, without a unique ID, before the lights.

    No unique ID means no registry entry, so the group can only be told apart
    by who set it up.
    """
    assert await async_setup_component(
        hass,
        "light",
        {"light": [{"platform": "group", "name": name, "entities": members}]},
    )
    await hass.async_block_till_done()
    return f"light.{name}"


async def test_a_light_group_is_held_lamp_by_lamp(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Each lamp comes back the way it was, not the group as a whole.

    Home Assistant leaves a group helper as one entity. Held as one, the
    porch light that was off would come on with the hallway at the end.
    """
    group = await _async_set_up_light_group(hass, "outside", [PORCH, HALLWAY])
    lights = await async_set_up_holding(hass)
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(group) is None
    assert hass.states.get(group).state == "on"

    await _turn_off_for(hass, {"entity_id": group})

    assert hass.states.get(HALLWAY).state == "off"
    assert register(hass).async_until(HALLWAY) is not None
    assert register(hass).async_until(group) is None
    assert not lights[PORCH].calls, "it touched the one that was already off"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(HALLWAY).state == "on"
    assert hass.states.get(PORCH).state == "off"
    assert not lights[PORCH].calls

    register(hass).async_stop()


async def test_a_light_group_passes_over_what_cannot_be_held(
    hass: HomeAssistant,
) -> None:
    """Its members were picked up, not named, so one out of reach is skipped."""
    group = await _async_set_up_light_group(hass, "inside", [HALLWAY, BULB])
    lights = await async_set_up_holding(hass)
    lights[BULB].reach(available=False)
    await hass.async_block_till_done()

    await _turn_off_for(hass, {"entity_id": group})

    assert hass.states.get(HALLWAY).state == "off"
    assert register(hass).async_until(BULB) is None

    register(hass).async_stop()


async def test_a_member_named_next_to_its_group_is_still_named(
    hass: HomeAssistant,
) -> None:
    """Named outright, out of reach is refused, whatever group it is in."""
    group = await _async_set_up_light_group(hass, "inside", [HALLWAY, BULB])
    lights = await async_set_up_holding(hass)
    lights[BULB].reach(available=False)
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_off_for(hass, {"entity_id": [group, BULB]})

    assert refused.value.translation_key == "hold_unavailable"
    assert refused.value.translation_placeholders["entity_id"] == BULB
    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_a_member_left_out_stays_out(hass: HomeAssistant) -> None:
    """Excluded is excluded, also when its group is what was asked for."""
    group = await _async_set_up_light_group(hass, "inside", [HALLWAY, BULB])
    lights = await async_set_up_holding(hass)
    lights[BULB].flip(on=True)
    await hass.async_block_till_done()

    await _turn_off_for(hass, {"entity_id": group, "exclude": {"entity_id": BULB}})

    assert hass.states.get(HALLWAY).state == "off"
    assert hass.states.get(BULB).state == "on"
    assert register(hass).async_until(BULB) is None
    assert not lights[BULB].calls

    register(hass).async_stop()


async def test_a_group_left_out_leaves_its_members_out(hass: HomeAssistant) -> None:
    """Excluding a group inside a group keeps its lamps out too."""
    inner = "light.inside"
    assert await async_setup_component(
        hass,
        "light",
        {
            "light": [
                {"platform": "group", "name": "inside", "entities": [BULB]},
                {"platform": "group", "name": "all", "entities": [HALLWAY, inner]},
            ]
        },
    )
    lights = await async_set_up_holding(hass)
    lights[BULB].flip(on=True)
    await hass.async_block_till_done()

    await _turn_off_for(
        hass, {"entity_id": "light.all", "exclude": {"entity_id": inner}}
    )

    assert hass.states.get(HALLWAY).state == "off"
    assert hass.states.get(BULB).state == "on"
    assert not lights[BULB].calls

    register(hass).async_stop()


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """The action does not get anybody past what they may switch."""
    lights = await async_set_up_holding(hass)

    with pytest.raises(Unauthorized):
        await _turn_off_for(
            hass,
            {"entity_id": HALLWAY},
            context=Context(user_id=hass_read_only_user.id),
        )

    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_an_automation_keeps_its_running_actions(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Held off through here, an automation is held as `automation.snooze` does.

    Which means the run that asked is left to finish. Home Assistant's own
    `automation.turn_off` would kill it.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "doorbell",
                "alias": "Doorbell",
                "triggers": [{"trigger": "event", "event_type": "ring"}],
                "actions": [
                    {
                        "action": "homeassistant.turn_off_for",
                        "target": {"entity_id": "automation.doorbell"},
                        "data": {"duration": {"minutes": 30}},
                    },
                    {"action": "test.carried_on"},
                ],
            }
        },
    )
    await async_set_up_holding(hass)
    carried_on: list[ServiceCall] = async_mock_service(hass, "test", "carried_on")

    hass.bus.async_fire("ring")
    await hass.async_block_till_done()

    assert hass.states.get("automation.doorbell").state == "off"
    assert carried_on, "turning it off stopped the run that asked"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get("automation.doorbell").state == "on"

    register(hass).async_stop()


async def test_a_duration_is_required(hass: HomeAssistant) -> None:
    """Without one there is no time limit, only an off switch."""
    lights = await async_set_up_holding(hass)

    with pytest.raises(vol.Invalid):
        await hass.services.async_call(
            "homeassistant",
            "turn_off_for",
            {"entity_id": HALLWAY},
            blocking=True,
        )

    assert not lights[HALLWAY].calls

    register(hass).async_stop()

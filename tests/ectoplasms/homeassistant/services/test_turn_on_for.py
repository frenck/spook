"""Tests for the homeassistant.turn_on_for action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING

from homeassistant.components.climate import ClimateEntityFeature
from homeassistant.components.fan import FanEntityFeature
from homeassistant.components.media_player import MediaPlayerEntityFeature
from homeassistant.core import Context, State
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_mock_service, mock_restore_cache
import pytest
import voluptuous as vol

from custom_components.spook.controls.timed_states import STORAGE_KEY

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

    from homeassistant.core import HomeAssistant

FIFTEEN_MINUTES = timedelta(minutes=15)
A_BIT_LONGER = FIFTEEN_MINUTES + timedelta(minutes=1)
CLIMATE_SWITCHES = ClimateEntityFeature.TURN_ON | ClimateEntityFeature.TURN_OFF


async def _turn_on_for(
    hass: HomeAssistant,
    target: dict,
    duration: timedelta | dict = FIFTEEN_MINUTES,
    context: Context | None = None,
) -> None:
    """Call the action, the way an automation would."""
    data = {**target}
    if duration is not None:
        data["duration"] = (
            {"seconds": duration.total_seconds()}
            if isinstance(duration, timedelta)
            else duration
        )

    await hass.services.async_call(
        "homeassistant", "turn_on_for", data, blocking=True, context=context
    )
    await hass.async_block_till_done()


async def test_a_light_held_on_goes_off_at_the_deadline(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The whole point: on now, and off again without anybody remembering."""
    lights = await async_set_up_holding(hass)

    await _turn_on_for(hass, {"entity_id": PORCH})

    assert hass.states.get(PORCH).state == "on"
    assert register(hass).async_until(PORCH) is not None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(PORCH).state == "off", "it stayed on"
    assert register(hass).async_until(PORCH) is None
    assert lights[PORCH].calls == ["on", "off"]

    register(hass).async_stop()


async def test_it_leaves_the_lights_it_was_not_asked_about_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Holding the porch light is not holding the house."""
    lights = await async_set_up_holding(hass)

    await _turn_on_for(hass, {"entity_id": PORCH})
    await async_pass(hass, freezer, A_BIT_LONGER)

    assert not lights[BULB].calls
    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_the_caller_travels_with_the_switching_on(hass: HomeAssistant) -> None:
    """An automation watching the light can still tell who asked."""
    await async_set_up_holding(hass)

    asked = Context()
    await _turn_on_for(hass, {"entity_id": PORCH}, context=asked)

    assert hass.states.get(PORCH).context.id == asked.id

    register(hass).async_stop()


async def test_a_hold_survives_a_restart(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A light keeps its state across a restart, so the hold has to as well."""
    await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    await async_pass(hass, freezer, timedelta(minutes=5))
    await async_restart_the_register(hass)

    assert hass.states.get(PORCH).state == "on", "the restart put it back early"
    assert register(hass).async_until(PORCH) is not None

    await async_pass(hass, freezer, timedelta(minutes=11))

    assert hass.states.get(PORCH).state == "off", "it ran on past its time"

    register(hass).async_stop()


async def test_a_deadline_that_passed_while_down_is_caught_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Home Assistant was down when the time came, so it happens at the start.

    `freezegun` moves the clock without anything firing, which is exactly a
    register that was not running when its time came.
    """
    await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})
    register(hass).async_stop()

    freezer.tick(timedelta(hours=3))
    await async_restart_the_register(hass)

    assert hass.states.get(PORCH).state == "off", "it was left on for good"
    assert register(hass).async_until(PORCH) is None

    register(hass).async_stop()


async def test_a_report_while_still_off_does_not_end_the_hold(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Only a change of state is somebody putting it back.

    A light can report an attribute while it is still off, halfway through
    being turned on. That is an `off` to `off` state event, and read as a hand
    on the switch it ended the hold and turned the light straight back off.
    """
    lights = await async_set_up_holding(hass)
    porch = lights[PORCH]
    turn_on = porch.async_turn_on

    async def _warm_up_first(**kwargs: object) -> None:
        hass.states.async_set(PORCH, "off", {"warming_up": True})
        await turn_on(**kwargs)

    porch.async_turn_on = _warm_up_first  # type: ignore[method-assign]

    await _turn_on_for(hass, {"entity_id": PORCH})

    assert hass.states.get(PORCH).state == "on"
    assert register(hass).async_until(PORCH) is not None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(PORCH).state == "off"
    assert porch.calls == ["on", "off"]

    register(hass).async_stop()


async def test_switching_it_off_by_hand_ends_the_hold(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Somebody visibly overrode it, so the hold is over.

    Over for good: turned back on by hand afterwards, it stays on. Spook only
    puts back what it moved itself.
    """
    lights = await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    lights[PORCH].flip(on=False)
    await hass.async_block_till_done()

    assert register(hass).async_until(PORCH) is None, "it kept counting down"

    lights[PORCH].flip(on=True)
    await hass.async_block_till_done()
    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(PORCH).state == "on", "it switched off what a person lit"
    assert lights[PORCH].calls == ["on"]

    register(hass).async_stop()


@pytest.mark.parametrize(
    ("again", "off_by"),
    [
        pytest.param(timedelta(hours=1), timedelta(hours=1), id="longer"),
        pytest.param(timedelta(minutes=5), timedelta(minutes=5), id="shorter"),
    ],
)
async def test_asking_again_moves_the_time_it_goes_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    again: timedelta,
    off_by: timedelta,
) -> None:
    """The second ask is the newer word on it, in both directions."""
    await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    await async_pass(hass, freezer, timedelta(minutes=1))
    await _turn_on_for(hass, {"entity_id": PORCH}, again)

    assert register(hass).async_until(PORCH) == dt_util.utcnow() + again

    await async_pass(hass, freezer, off_by - timedelta(seconds=30))
    assert hass.states.get(PORCH).state == "on", "it went off early"

    await async_pass(hass, freezer, timedelta(minutes=1))
    assert hass.states.get(PORCH).state == "off"

    register(hass).async_stop()


async def test_a_light_already_on_is_left_alone(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Turning it off later would switch off something somebody switched on.

    The motion light on a porch that is already lit for the evening.
    """
    lights = await async_set_up_holding(hass)

    with caplog.at_level(logging.WARNING):
        await _turn_on_for(hass, {"entity_id": HALLWAY})

    assert register(hass).async_until(HALLWAY) is None
    assert f"left {HALLWAY} alone" in caplog.text

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(HALLWAY).state == "on"
    assert not lights[HALLWAY].calls

    register(hass).async_stop()


async def test_a_light_out_of_reach_at_the_deadline_goes_off_once_back(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A device can be away for hours, and is still owed its turning off."""
    lights = await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    lights[PORCH].reach(available=False)
    await hass.async_block_till_done()
    await async_pass(hass, freezer, timedelta(hours=3))

    assert register(hass).async_until(PORCH) is not None, "it gave up on it"

    lights[PORCH].reach(available=True)
    await hass.async_block_till_done()

    assert hass.states.get(PORCH).state == "off", "it never had another go"
    assert register(hass).async_until(PORCH) is None

    register(hass).async_stop()


async def test_a_light_that_comes_back_off_by_itself_is_left_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Back off already, by a hand or by the device: the hold is over."""
    lights = await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    lights[PORCH].reach(available=False)
    await hass.async_block_till_done()
    lights[PORCH].flip(on=False)
    lights[PORCH].reach(available=True)
    await hass.async_block_till_done()

    assert register(hass).async_until(PORCH) is None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert lights[PORCH].calls == ["on"], "it went at a light already off"

    register(hass).async_stop()


async def test_a_renamed_light_still_goes_off(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The record follows the light, not the name it happened to have."""
    await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    er.async_get(hass).async_update_entity(PORCH, new_entity_id="light.front_door")
    await hass.async_block_till_done()

    assert register(hass).async_until(PORCH) is None
    assert register(hass).async_until("light.front_door") is not None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get("light.front_door").state == "off"

    register(hass).async_stop()


async def test_a_removed_light_takes_its_hold_with_it(
    hass: HomeAssistant,
    hass_storage: dict,
) -> None:
    """Nothing left to put back, so nothing left to write down."""
    await async_set_up_holding(hass)
    await _turn_on_for(hass, {"entity_id": PORCH})

    er.async_get(hass).async_remove(PORCH)
    await hass.async_block_till_done()

    assert register(hass).async_until(PORCH) is None
    assert PORCH not in hass_storage[STORAGE_KEY]["data"]

    register(hass).async_stop()


async def test_an_area_holds_each_light_and_passes_over_the_rest(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A room has a thermostat and a sensor next to its lights.

    Refusing the room for those would make the action useless for rooms, so
    what cannot be held is passed over, and the rest each held on its own.
    """
    lights = await async_set_up_holding(hass)
    async_mock_service(hass, "climate", "turn_on")
    async_mock_service(hass, "climate", "turn_off")

    entities = er.async_get(hass)
    bedroom = ar.async_get(hass).async_create("Bedroom")
    for entity_id in (PORCH, BULB, HALLWAY):
        entities.async_update_entity(entity_id, area_id=bedroom.id)
    for domain in ("climate", "sensor"):
        entry = entities.async_get_or_create(
            domain, "test", domain, suggested_object_id="bedroom"
        )
        entities.async_update_entity(entry.entity_id, area_id=bedroom.id)
    hass.states.async_set("climate.bedroom", "heat")
    hass.states.async_set("sensor.bedroom", "21")

    await _turn_on_for(hass, {"area_id": bedroom.id})

    assert hass.states.get(PORCH).state == "on"
    assert hass.states.get(BULB).state == "on"
    assert register(hass).async_until(HALLWAY) is None, "it was on already"
    assert register(hass).async_until("climate.bedroom") is None
    assert hass.states.get("climate.bedroom").state == "heat"

    # Each on its own: one switched off by hand leaves the other's hold.
    lights[PORCH].flip(on=False)
    await hass.async_block_till_done()
    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(BULB).state == "off"
    assert lights[PORCH].calls == ["on"]
    assert hass.states.get(HALLWAY).state == "on"

    register(hass).async_stop()


async def test_a_group_is_held_member_by_member(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The way `homeassistant.turn_on` turns on a group: its members."""
    await async_set_up_holding(hass)
    assert await async_setup_component(
        hass, "group", {"group": {"outside": {"entities": [PORCH, BULB]}}}
    )
    await hass.async_block_till_done()

    await _turn_on_for(hass, {"entity_id": "group.outside"})

    assert hass.states.get(PORCH).state == "on"
    assert hass.states.get(BULB).state == "on"
    assert register(hass).async_until("group.outside") is None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(PORCH).state == "off"
    assert hass.states.get(BULB).state == "off"

    register(hass).async_stop()


async def test_an_old_style_group_passes_over_what_cannot_be_held(
    hass: HomeAssistant,
) -> None:
    """Its members were picked up, not named, the same as for a light group.

    Home Assistant itself would count them as named, and one out of reach
    would refuse the porch light along with it.
    """
    lights = await async_set_up_holding(hass)
    lights[BULB].reach(available=False)
    assert await async_setup_component(
        hass, "group", {"group": {"outside": {"entities": [PORCH, BULB]}}}
    )
    await hass.async_block_till_done()

    await _turn_on_for(hass, {"entity_id": "group.outside"})

    assert hass.states.get(PORCH).state == "on"
    assert register(hass).async_until(PORCH) is not None
    assert register(hass).async_until(BULB) is None

    register(hass).async_stop()


@pytest.mark.parametrize(
    ("entity_id", "state", "features", "reason"),
    [
        pytest.param(
            "climate.bedroom",
            "heat",
            CLIMATE_SWITCHES,
            "hold_not_on_or_off",
            id="heating",
        ),
        pytest.param(
            "climate.bedroom",
            "unknown",
            CLIMATE_SWITCHES,
            "hold_not_on_or_off",
            id="unknown",
        ),
        pytest.param("sensor.bedroom", "on", 0, "hold_cannot_switch", id="a-sensor"),
        pytest.param(
            "climate.bedroom", None, CLIMATE_SWITCHES, "hold_unavailable", id="missing"
        ),
        pytest.param(
            "climate.bedroom",
            "unavailable",
            CLIMATE_SWITCHES,
            "hold_unavailable",
            id="unavailable",
        ),
        pytest.param(
            "fan.bedroom",
            "off",
            FanEntityFeature.TURN_ON,
            "hold_cannot_switch",
            id="a-fan-that-cannot-be-turned-off",
        ),
        pytest.param(
            "media_player.bedroom",
            "off",
            MediaPlayerEntityFeature.TURN_ON,
            "hold_cannot_switch",
            id="a-player-that-cannot-be-turned-off",
        ),
        pytest.param(
            "climate.bedroom",
            "off",
            0,
            "hold_cannot_switch",
            id="a-thermostat-that-cannot-be-switched",
        ),
    ],
)
async def test_something_that_cannot_be_held_named_outright_is_refused(
    hass: HomeAssistant,
    entity_id: str,
    state: str | None,
    features: int,
    reason: str,
) -> None:
    """Named outright, the call says why, and nothing else moves either.

    A thermostat on `heat` turned off and back on comes back as whatever it
    decides, which is not putting it back. A fan that can be turned on but not
    off would be turned on with no way back: the domain has both actions, but
    Home Assistant only runs them for an entity that supports them.
    """
    lights = await async_set_up_holding(hass)
    domain = entity_id.split(".", maxsplit=1)[0]
    if domain != "sensor":
        # A sensor is the one that has no actions to switch it at all.
        async_mock_service(hass, domain, "turn_on")
        async_mock_service(hass, domain, "turn_off")
    if state is not None:
        hass.states.async_set(entity_id, state, {"supported_features": features})

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_on_for(hass, {"entity_id": [PORCH, entity_id]})

    assert refused.value.translation_key == reason
    assert refused.value.translation_placeholders["entity_id"] == entity_id
    assert not lights[PORCH].calls, "it held the one next to it anyway"
    assert register(hass).async_until(PORCH) is None

    register(hass).async_stop()


async def test_a_light_out_of_reach_is_refused(hass: HomeAssistant) -> None:
    """There is no telling where it stands, so no telling what back means."""
    lights = await async_set_up_holding(hass)
    lights[BULB].reach(available=False)
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_on_for(hass, {"entity_id": BULB})

    assert refused.value.translation_key == "hold_unavailable"
    assert register(hass).async_until(BULB) is None

    register(hass).async_stop()


async def test_everything_is_refused(hass: HomeAssistant) -> None:
    """Every light, switch and automation in the house, for a while: no."""
    lights = await async_set_up_holding(hass)

    with pytest.raises(ServiceValidationError) as refused:
        await _turn_on_for(hass, {"entity_id": "all"})

    assert refused.value.translation_key == "hold_everything"
    assert not lights[PORCH].calls

    register(hass).async_stop()


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """The action does not get anybody past what they may switch."""
    lights = await async_set_up_holding(hass)
    bedroom = ar.async_get(hass).async_create("Bedroom")
    er.async_get(hass).async_update_entity(PORCH, area_id=bedroom.id)

    for target in ({"entity_id": PORCH}, {"area_id": bedroom.id}):
        with pytest.raises(Unauthorized):
            await _turn_on_for(
                hass, target, context=Context(user_id=hass_read_only_user.id)
            )

    assert not lights[PORCH].calls
    assert register(hass).async_until(PORCH) is None

    register(hass).async_stop()


async def test_an_administrator_may(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
) -> None:
    """The check lets through who Home Assistant lets through."""
    await async_set_up_holding(hass)

    await _turn_on_for(
        hass, {"entity_id": PORCH}, context=Context(user_id=hass_admin_user.id)
    )

    assert hass.states.get(PORCH).state == "on"

    register(hass).async_stop()


async def test_an_automation_is_held_as_through_its_own_action(
    hass: HomeAssistant,
    hass_storage: dict,
    freezer: FrozenDateTimeFactory,
) -> None:
    """One register, one record, whichever action asked for it.

    Written down the way `automation.turn_on_for` writes it, so an older
    Spook still reads it back.
    """
    mock_restore_cache(hass, (State("automation.guest_mode", "off"),))
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "guest_mode",
                "alias": "Guest mode",
                "triggers": [{"trigger": "event", "event_type": "nothing"}],
                "actions": [],
            }
        },
    )
    await async_set_up_holding(hass)

    await _turn_on_for(hass, {"entity_id": "automation.guest_mode"})

    assert hass.states.get("automation.guest_mode").state == "on"
    assert set(hass_storage[STORAGE_KEY]["data"]["automation.guest_mode"]) == {
        "until",
        "state",
    }

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get("automation.guest_mode").state == "off"

    register(hass).async_stop()


async def test_a_run_of_nothing_is_refused(hass: HomeAssistant) -> None:
    """It would switch the light on and straight back off, for nothing."""
    lights = await async_set_up_holding(hass)

    with pytest.raises(vol.Invalid):
        await _turn_on_for(hass, {"entity_id": PORCH}, {"seconds": 0})

    assert not lights[PORCH].calls

    register(hass).async_stop()


async def test_a_duration_is_required(hass: HomeAssistant) -> None:
    """Without one there is no time limit, only an on switch."""
    lights = await async_set_up_holding(hass)

    with pytest.raises(vol.Invalid):
        await _turn_on_for(hass, {"entity_id": PORCH}, None)

    assert not lights[PORCH].calls

    register(hass).async_stop()

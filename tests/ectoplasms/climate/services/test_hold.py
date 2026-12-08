"""Tests for the climate set_hvac_mode_for, turn_on_for and turn_off_for actions.

What they share with every other hold is tested with
`homeassistant.turn_on_for`. What is theirs is the mode: put in one for a
while, and back in the one it had.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components.climate import ClimateEntityFeature, HVACMode
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.climate.services import (
    set_hvac_mode_for,
    turn_off_for,
    turn_on_for,
)
from tests.ectoplasms.homeassistant.services.conftest import (
    PORCH,
    async_pass,
    async_restart_the_register,
    async_set_up_lights,
    register,
)
from tests.controls.thermostat_helpers import (
    BEDROOM,
    LIVING_ROOM,
    Thermostat,
    async_set_up_thermostats,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

EIGHT_HOURS = {"hours": 8}
A_BIT_LONGER = timedelta(hours=8, minutes=1)


async def _async_set_up(
    hass: HomeAssistant, *thermostats: Thermostat
) -> dict[str, Thermostat]:
    """Set up the thermostats, the register and the three actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    found = await async_set_up_thermostats(hass, *thermostats)

    await async_restart_the_register(hass)
    for module in (set_hvac_mode_for, turn_on_for, turn_off_for):
        assert module.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return found


async def _call(hass: HomeAssistant, service: str, data: dict[str, Any]) -> None:
    """Call one of the actions for eight hours, the way an automation would."""
    await hass.services.async_call(
        "climate", service, {"duration": EIGHT_HOURS, **data}, blocking=True
    )
    await hass.async_block_till_done()


async def test_heat_for_a_while_goes_back_to_the_mode_it_had(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Heat for eight hours, then back on cool."""
    thermostats = await _async_set_up(hass, Thermostat("living room", HVACMode.COOL))

    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "heat"}
    )

    assert hass.states.get(LIVING_ROOM).state == "heat"
    assert register(hass).async_until(LIVING_ROOM) is not None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "cool", "it stayed on heat"
    assert thermostats[LIVING_ROOM].calls == ["heat", "cool"]

    register(hass).async_stop()


async def test_another_mode_asked_for_while_held_still_goes_back_to_the_first(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Heat for the evening, then cool for a bit: back to off, not to heat.

    The mode it is in when the second one arrives is the one the first hold
    put it in, which is no mode to go back to.
    """
    thermostats = await _async_set_up(hass, Thermostat("living room", HVACMode.OFF))

    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "heat"}
    )
    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "cool"}
    )

    assert hass.states.get(LIVING_ROOM).state == "cool"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "off", "it went back to heat"
    assert thermostats[LIVING_ROOM].calls == ["heat", "cool", "off"]

    register(hass).async_stop()


async def test_asking_for_the_mode_it_goes_back_to_puts_it_back_now(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Off for the evening, then heat, the mode it had: heat now, and it stays.

    Held in heat, it would go back to off at the end, a mode it never had of
    its own.
    """
    thermostats = await _async_set_up(hass, Thermostat("living room", HVACMode.HEAT))

    await _call(hass, "turn_off_for", {"entity_id": LIVING_ROOM})
    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "heat"}
    )

    assert hass.states.get(LIVING_ROOM).state == "heat"
    assert register(hass).async_until(LIVING_ROOM) is None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "heat", "it went off at the end"
    assert thermostats[LIVING_ROOM].calls == ["off", "heat"]

    register(hass).async_stop()


async def test_on_for_a_while_then_a_mode_still_goes_back_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Turned on for a while, then asked for cool: off at the end, as at first."""
    await _async_set_up(hass, Thermostat("living room", HVACMode.OFF))

    await _call(hass, "turn_on_for", {"entity_id": LIVING_ROOM})
    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "cool"}
    )

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "off"

    register(hass).async_stop()


class _SlowThermostat(Thermostat):
    """A thermostat that takes its time going to a mode, until let go."""

    def __init__(self, name: str, mode: HVACMode) -> None:
        """Initialize the thermostat, holding every move until let go."""
        super().__init__(name, mode)
        self.asked = asyncio.Event()
        self.let_go = asyncio.Event()

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Go to a mode, once let go."""
        self.asked.set()
        await self.let_go.wait()
        await super().async_set_hvac_mode(hvac_mode)


async def test_a_hand_during_a_slow_move_has_the_last_word(
    hass: HomeAssistant,
) -> None:
    """Put on auto while Spook was still putting it on heat: it stays on auto.

    The hand ends the hold, and the move landing after it is taken back. Back
    to where the hand put it, not to the mode it had before either of them.
    """
    slow = _SlowThermostat("living room", HVACMode.COOL)
    await _async_set_up(hass, slow)

    # In the background, because waiting for Home Assistant to be done would
    # wait for this very call, which is waiting to be let go.
    holding = hass.async_create_background_task(
        hass.services.async_call(
            "climate",
            "set_hvac_mode_for",
            {"entity_id": LIVING_ROOM, "hvac_mode": "heat", "duration": EIGHT_HOURS},
            blocking=True,
        ),
        "a slow hold",
    )
    async with asyncio.timeout(5):
        await slow.asked.wait()

    slow.flip(HVACMode.AUTO)
    await asyncio.sleep(0)
    slow.let_go.set()
    async with asyncio.timeout(5):
        await holding
    await hass.async_block_till_done()

    assert hass.states.get(LIVING_ROOM).state == "auto", "the hand was overruled"
    assert register(hass).async_until(LIVING_ROOM) is None

    register(hass).async_stop()


async def test_a_hold_that_does_nothing_keeps_the_hand_in_mind(
    hass: HomeAssistant,
) -> None:
    """Asked for the mode a hand just picked, mid-move: still that mode at the end.

    The call does nothing, as it is in that mode already, and the move still
    on its way is taken back to where the hand put it.
    """
    slow = _SlowThermostat("living room", HVACMode.COOL)
    await _async_set_up(hass, slow)

    holding = hass.async_create_background_task(
        hass.services.async_call(
            "climate",
            "set_hvac_mode_for",
            {"entity_id": LIVING_ROOM, "hvac_mode": "heat", "duration": EIGHT_HOURS},
            blocking=True,
        ),
        "a slow hold",
    )
    async with asyncio.timeout(5):
        await slow.asked.wait()

    slow.flip(HVACMode.AUTO)
    await asyncio.sleep(0)
    await register(hass).async_hold(LIVING_ROOM, timedelta(hours=1), "auto")
    slow.let_go.set()
    async with asyncio.timeout(5):
        await holding
    await hass.async_block_till_done()

    assert hass.states.get(LIVING_ROOM).state == "auto", "the hand was forgotten"

    register(hass).async_stop()


async def test_a_hand_while_putting_back_now_has_the_last_word(
    hass: HomeAssistant,
) -> None:
    """Off for a while, asked for heat, and put on auto meanwhile: auto it is."""
    slow = _SlowThermostat("living room", HVACMode.HEAT)
    slow.let_go.set()
    await _async_set_up(hass, slow)
    await _call(hass, "turn_off_for", {"entity_id": LIVING_ROOM})
    slow.asked.clear()
    slow.let_go.clear()

    putting_back = hass.async_create_background_task(
        hass.services.async_call(
            "climate",
            "set_hvac_mode_for",
            {"entity_id": LIVING_ROOM, "hvac_mode": "heat", "duration": EIGHT_HOURS},
            blocking=True,
        ),
        "putting it back now",
    )
    async with asyncio.timeout(5):
        await slow.asked.wait()

    slow.flip(HVACMode.AUTO)
    await asyncio.sleep(0)
    slow.let_go.set()
    async with asyncio.timeout(5):
        await putting_back
    await hass.async_block_till_done()

    assert hass.states.get(LIVING_ROOM).state == "auto", "the hand was overruled"
    assert register(hass).async_until(LIVING_ROOM) is None

    register(hass).async_stop()


async def test_a_refused_hold_keeps_the_hand_in_mind(
    hass: HomeAssistant,
) -> None:
    """A hold refused for a time past the calendar leaves the hand's mode standing."""
    slow = _SlowThermostat("living room", HVACMode.COOL)
    await _async_set_up(hass, slow)

    holding = hass.async_create_background_task(
        hass.services.async_call(
            "climate",
            "set_hvac_mode_for",
            {"entity_id": LIVING_ROOM, "hvac_mode": "heat", "duration": EIGHT_HOURS},
            blocking=True,
        ),
        "a slow hold",
    )
    async with asyncio.timeout(5):
        await slow.asked.wait()

    slow.flip(HVACMode.AUTO)
    await asyncio.sleep(0)
    with pytest.raises(ServiceValidationError):
        await register(hass).async_hold(LIVING_ROOM, timedelta(days=3_000_000), "dry")
    slow.let_go.set()
    async with asyncio.timeout(5):
        await holding
    await hass.async_block_till_done()

    assert hass.states.get(LIVING_ROOM).state == "auto", "the hand was forgotten"

    register(hass).async_stop()


class _DeafThermostat(Thermostat):
    """A thermostat that stops listening when told to, the way one out of reach does."""

    deaf = False

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Go to a mode, unless it has stopped listening."""
        if self.deaf:
            self.calls.append(f"missed {hvac_mode}")
            return
        await super().async_set_hvac_mode(hvac_mode)


async def test_putting_back_now_that_does_not_land_keeps_the_hold(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Asked for its own mode, but it does not get there: the hold stands.

    Let go regardless, it would stay off with nothing to put it back.
    """
    deaf = _DeafThermostat("living room", HVACMode.HEAT)
    await _async_set_up(hass, deaf)

    await _call(hass, "turn_off_for", {"entity_id": LIVING_ROOM})
    deaf.deaf = True
    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "heat"}
    )

    assert hass.states.get(LIVING_ROOM).state == "off"
    assert register(hass).async_until(LIVING_ROOM) is not None, "the hold was let go"

    deaf.deaf = False
    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "heat"

    register(hass).async_stop()


async def test_off_for_a_while_goes_back_to_the_mode_it_had(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Off for eight hours, then back on heat, not in a mode of its choosing."""
    thermostats = await _async_set_up(hass)

    await _call(hass, "turn_off_for", {"entity_id": LIVING_ROOM})

    assert hass.states.get(LIVING_ROOM).state == "off"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "heat"
    assert thermostats[LIVING_ROOM].calls == ["off", "heat"]

    register(hass).async_stop()


async def test_on_for_a_while_goes_back_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """On in whatever mode it picks, and turned off again."""
    thermostats = await _async_set_up(hass)

    await _call(hass, "turn_on_for", {"entity_id": BEDROOM})

    assert hass.states.get(BEDROOM).state == "auto"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(BEDROOM).state == "off"
    assert thermostats[BEDROOM].calls == ["turn_on", "turn_off"]

    register(hass).async_stop()


@pytest.mark.parametrize(
    ("service", "data", "entity_id"),
    [
        pytest.param(
            "set_hvac_mode_for", {"hvac_mode": "heat"}, LIVING_ROOM, id="mode"
        ),
        pytest.param("turn_off_for", {}, BEDROOM, id="off"),
        pytest.param("turn_on_for", {}, LIVING_ROOM, id="on"),
    ],
)
async def test_one_already_there_is_left_alone(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    service: str,
    data: dict[str, Any],
    entity_id: str,
) -> None:
    """Already heating, or off, or on: putting it back later would change it."""
    thermostats = await _async_set_up(hass)

    with caplog.at_level(logging.WARNING):
        await _call(hass, service, {"entity_id": entity_id, **data})

    assert register(hass).async_until(entity_id) is None
    assert not thermostats[entity_id].calls
    assert f"Spook left {entity_id} alone because it is already" in caplog.text

    register(hass).async_stop()


@pytest.mark.parametrize(
    ("service", "data", "thermostat", "reason"),
    [
        pytest.param(
            "set_hvac_mode_for",
            {"hvac_mode": "auto"},
            Thermostat(
                "living room", HVACMode.HEAT, modes=(HVACMode.OFF, HVACMode.HEAT)
            ),
            "hold_hvac_mode_unsupported",
            id="a-mode-it-does-not-have",
        ),
        pytest.param(
            "set_hvac_mode_for",
            {"hvac_mode": "heat"},
            Thermostat(
                "living room", HVACMode.DRY, modes=(HVACMode.OFF, HVACMode.HEAT)
            ),
            "hold_hvac_mode_unsupported",
            id="no-way-back-to-the-mode-it-is-in",
        ),
        pytest.param(
            "turn_off_for",
            {},
            Thermostat(
                "living room", HVACMode.HEAT, modes=(HVACMode.HEAT, HVACMode.COOL)
            ),
            "hold_hvac_mode_unsupported",
            id="no-off",
        ),
        pytest.param(
            "turn_on_for",
            {},
            Thermostat(
                "living room",
                HVACMode.OFF,
                features=ClimateEntityFeature.TURN_ON,
            ),
            "hold_cannot_switch",
            id="cannot-be-turned-back-off",
        ),
        pytest.param(
            "set_hvac_mode_for",
            {"hvac_mode": "heat"},
            Thermostat("living room", None),
            "hold_no_mode",
            id="in-no-mode",
        ),
        pytest.param(
            "turn_on_for",
            {},
            Thermostat("living room", None),
            "hold_no_mode",
            id="on-from-no-mode",
        ),
    ],
)
async def test_one_that_cannot_be_held_named_outright_is_refused(
    hass: HomeAssistant,
    service: str,
    data: dict[str, Any],
    thermostat: Thermostat,
    reason: str,
) -> None:
    """Named outright, the call says why, and the one next to it stays put."""
    thermostats = await _async_set_up(
        hass, thermostat, Thermostat("bedroom", HVACMode.COOL)
    )

    with pytest.raises(ServiceValidationError) as refused:
        await _call(hass, service, {"entity_id": [BEDROOM, LIVING_ROOM], **data})

    assert refused.value.translation_key == reason
    assert refused.value.translation_placeholders["entity_id"] == LIVING_ROOM
    assert not thermostats[BEDROOM].calls, "it held the one next to it anyway"
    assert not register(hass).async_held()

    register(hass).async_stop()


async def test_a_mode_it_does_not_have_says_which_it_has(hass: HomeAssistant) -> None:
    """The error lists the modes the thermostat does have."""
    await _async_set_up(
        hass,
        Thermostat("living room", HVACMode.HEAT, modes=(HVACMode.OFF, HVACMode.HEAT)),
    )

    with pytest.raises(ServiceValidationError) as refused:
        await _call(
            hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "cool"}
        )

    assert refused.value.translation_placeholders == {
        "entity_id": LIVING_ROOM,
        "hvac_mode": "cool",
        "hvac_modes": "off, heat",
    }

    register(hass).async_stop()


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("set_hvac_mode_for", {"hvac_mode": "heat"}),
        ("turn_off_for", {}),
        ("turn_on_for", {}),
    ],
)
async def test_one_out_of_reach_is_refused(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """There is no telling which mode it is in, so none to go back to."""
    thermostats = await _async_set_up(hass)
    thermostats[LIVING_ROOM].reach(available=False)
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as refused:
        await _call(hass, service, {"entity_id": LIVING_ROOM, **data})

    assert refused.value.translation_key == "hold_unavailable"

    register(hass).async_stop()


async def test_an_area_passes_over_what_cannot_be_held(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Picked up through an area: a thermostat without the mode is passed over.

    So is the light in the room. It is not a thermostat.
    """
    thermostats = await _async_set_up(
        hass,
        Thermostat("living room", HVACMode.COOL),
        Thermostat("bedroom", HVACMode.COOL, modes=(HVACMode.OFF, HVACMode.COOL)),
    )
    lights = await async_set_up_lights(hass)

    entities = er.async_get(hass)
    home = ar.async_get(hass).async_create("Home")
    for entity_id in (LIVING_ROOM, BEDROOM, PORCH):
        entities.async_update_entity(entity_id, area_id=home.id)

    await _call(hass, "set_hvac_mode_for", {"area_id": home.id, "hvac_mode": "heat"})

    assert set(register(hass).async_held()) == {LIVING_ROOM}
    assert not thermostats[BEDROOM].calls
    assert not lights[PORCH].calls

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(LIVING_ROOM).state == "cool"

    register(hass).async_stop()


@pytest.mark.parametrize(
    "service", ["set_hvac_mode_for", "turn_off_for", "turn_on_for"]
)
async def test_something_else_named_outright_is_refused(
    hass: HomeAssistant, service: str
) -> None:
    """A light named to a climate action is a mistake, and the call says so."""
    thermostats = await _async_set_up(hass)
    await async_set_up_lights(hass)

    with pytest.raises(ServiceValidationError) as refused:
        await _call(
            hass,
            service,
            {"entity_id": [BEDROOM, LIVING_ROOM, PORCH], "hvac_mode": "cool"}
            if service == "set_hvac_mode_for"
            else {"entity_id": [BEDROOM, LIVING_ROOM, PORCH]},
        )

    assert refused.value.translation_key == "hold_other_domain"
    assert refused.value.translation_placeholders == {
        "entity_id": PORCH,
        "domain": "climate",
    }
    assert not thermostats[LIVING_ROOM].calls
    assert not thermostats[BEDROOM].calls

    register(hass).async_stop()


@pytest.mark.parametrize("hvac_mode", ["sideways", None])
async def test_a_mode_that_is_no_mode_is_refused(
    hass: HomeAssistant, hvac_mode: str | None
) -> None:
    """The mode is required, and has to be one Home Assistant knows."""
    await _async_set_up(hass)
    data: dict[str, Any] = {"entity_id": LIVING_ROOM}
    if hvac_mode is not None:
        data["hvac_mode"] = hvac_mode

    with pytest.raises(vol.Invalid):
        await _call(hass, "set_hvac_mode_for", data)

    register(hass).async_stop()


async def test_a_hold_in_a_mode_survives_a_restart(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """A thermostat keeps its mode across a restart, so the hold has to as well."""
    thermostats = await _async_set_up(hass, Thermostat("living room", HVACMode.COOL))

    await _call(
        hass, "set_hvac_mode_for", {"entity_id": LIVING_ROOM, "hvac_mode": "heat"}
    )
    await async_pass(hass, freezer, timedelta(hours=1))
    await async_restart_the_register(hass)

    assert hass.states.get(LIVING_ROOM).state == "heat", "the restart put it back"

    await async_pass(hass, freezer, timedelta(hours=7, minutes=1))

    assert hass.states.get(LIVING_ROOM).state == "cool", "it ran on past its time"
    assert thermostats[LIVING_ROOM].calls == ["heat", "cool"]

    register(hass).async_stop()

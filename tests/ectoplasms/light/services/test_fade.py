"""Tests for the light.fade and light.stop_fade actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.light import LightEntityFeature
from homeassistant.const import EVENT_CALL_SERVICE, EVENT_STATE_CHANGED
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.light.fading import (
    DATA_LIGHT_FADES,
    async_get_light_fades,
    async_setup_light_fades,
)
from custom_components.spook.ectoplasms.light.services import fade, stop_fade
from tests.ectoplasms.homeassistant.services.conftest import (
    BULB,
    PORCH,
    SwitchedLight,
    WhiteLight,
    async_pass,
    async_set_up_lights,
)
from tests.ectoplasms.light.services.conftest import async_set_up_group

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant

LAMP = "light.lamp"
CANDLE = "light.candle"
SHELF = "light.shelf"
ATTIC = "light.attic"
GROUP = "light.kitchen"
HEATER = "input_boolean.heater"

FIVE_SECONDS = timedelta(seconds=5)

# Where the lamp starts, and the brightness every fade up to 100% ends at.
LAMP_BRIGHTNESS = 200
FULL = 255


def _nothing() -> None:
    """Do nothing, which is what a lamp does of its own until a test says."""


class _TouchyLight(WhiteLight):
    """A lamp that does something of its own while it takes the next step."""

    def __init__(self, name: str, **kwargs: Any) -> None:
        """Initialize the light, with nothing to do yet."""
        super().__init__(name, **kwargs)
        self.while_stepping: Callable[[], None] = _nothing
        self.gate: asyncio.Event | None = None

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Do what it was set to do once, then take the step."""
        while_stepping, self.while_stepping = self.while_stepping, _nothing
        while_stepping()

        if (gate := self.gate) is not None:
            self.gate = None
            await gate.wait()

        await super().async_turn_on(**kwargs)

    def drop_off(self) -> None:
        """Go out of reach, the way a bulb losing its connection mid-command does."""
        self._attr_available = False
        self.async_write_ha_state()


class _LateLight(WhiteLight):
    """A bulb that says where it is by itself, after the call that moved it."""

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Take the step without saying so, a report does that later."""
        self.asked.append(kwargs)
        self.calls.append("on")
        self._attr_is_on = True
        self._attr_brightness = kwargs.get("brightness", self._attr_brightness)
        self._attr_color_temp_kelvin = kwargs.get(
            "color_temp_kelvin", self._attr_color_temp_kelvin
        )


# Only a bag of the lights a test fades, so it has nothing to do of its own.
# pylint: disable-next=too-few-public-methods
class _Lights:
    """The lights the tests fade, and what stops every fade."""

    def __init__(self) -> None:
        """Make the lights, nothing set up yet."""
        self.lamp = _TouchyLight("lamp", brightness=LAMP_BRIGHTNESS, kelvin=3000)
        self.candle = WhiteLight(
            "candle", brightness=100, kelvin=None, transition=False
        )
        self.shelf = WhiteLight("shelf")
        self.attic = _LateLight("attic")
        self.switched: dict[str, SwitchedLight] = {}
        self.stop: Callable[[], None] = lambda: None


async def _async_set_up(hass: HomeAssistant) -> _Lights:
    """Set up a lamp, a candle without transitions, a shelf that is off, and both actions.

    The porch light that comes along only turns on and off.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"heater": {}}}
    )

    lights = _Lights()
    lights.switched = await async_set_up_lights(
        hass,
        {
            LAMP: lights.lamp,
            CANDLE: lights.candle,
            SHELF: lights.shelf,
            ATTIC: lights.attic,
        },
    )

    lights.stop = async_setup_light_fades(hass)
    assert fade.SpookService(hass).async_register()
    assert stop_fade.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return lights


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
        "light", "fade", data, blocking=True, context=context
    )
    await hass.async_block_till_done()


async def _stop_fade(
    hass: HomeAssistant, entity_id: str, context: Context | None = None
) -> None:
    """Stop the fades on a light."""
    await hass.services.async_call(
        "light", "stop_fade", {"entity_id": entity_id}, blocking=True, context=context
    )
    await hass.async_block_till_done()


async def _async_wait(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, steps: int
) -> None:
    """Let a number of five second intervals go by, one at a time."""
    for _ in range(steps):
        await async_pass(hass, freezer, FIVE_SECONDS)


def _brightnesses(light: WhiteLight) -> list[int | str | None]:
    """Return the brightness of every step a light was sent, off as "off"."""
    return [
        "off" if asked.get("off") else asked.get("brightness") for asked in light.asked
    ]


def _brightness(hass: HomeAssistant, entity_id: str) -> int | None:
    """Return the brightness a light says it is at."""
    state = hass.states.get(entity_id)
    assert state is not None
    return state.attributes.get("brightness")


async def test_a_fade_down_lands_on_the_target_in_even_steps(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a minute at the default interval is twelve steps, the last on target."""
    lights = await _async_set_up(hass)

    # 20% of 255, the way Home Assistant rounds it.
    target = 51
    expected = [
        round(LAMP_BRIGHTNESS + (target - LAMP_BRIGHTNESS) * (step / 12))
        for step in range(1, 12)
    ]

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=20)

    assert _brightnesses(lights.lamp) == expected[:1], "the first step waited"

    await _async_wait(hass, freezer, 11)

    assert _brightnesses(lights.lamp) == [*expected, target]
    assert _brightness(hass, LAMP) == target
    assert async_get_light_fades(hass).async_fading() == set()

    await _async_wait(hass, freezer, 3)
    assert len(lights.lamp.asked) == len(expected) + 1, "it kept going past the target"


async def test_a_fade_up_lands_on_the_target(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test fading up, at an interval of its own."""
    lights = await _async_set_up(hass)

    await _fade(hass, CANDLE, duration={"seconds": 30}, brightness_pct=100, interval=10)
    await _async_wait(hass, freezer, 6)

    assert _brightnesses(lights.candle) == [152, 203, 255]
    assert _brightness(hass, CANDLE) == FULL


async def test_a_fade_to_nothing_ends_with_the_light_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the last step of a fade to 0 is a `light.turn_off`."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 10}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)

    assert _brightnesses(lights.lamp) == [100, "off"]
    assert lights.lamp.asked[-1] == {"off": True, "transition": 5.0}
    state = hass.states.get(LAMP)
    assert state is not None
    assert state.state == "off"


async def test_a_fade_to_nothing_takes_its_color_temperature_before_going_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test off takes no color temperature, so the last of it goes just before."""
    lights = await _async_set_up(hass)

    await _fade(
        hass, LAMP, duration={"seconds": 10}, brightness_pct=0, color_temp_kelvin=4000
    )
    await _async_wait(hass, freezer, 1)

    assert lights.lamp.asked == [
        {"brightness": 100, "color_temp_kelvin": 3500, "transition": 5.0},
        {"color_temp_kelvin": 4000},
        {"off": True, "transition": 5.0},
    ]


async def test_a_single_step_to_nothing_takes_its_color_temperature_too(
    hass: HomeAssistant,
) -> None:
    """Test a fade of one step to 0 still ends on the color temperature asked for."""
    lights = await _async_set_up(hass)

    await _fade(
        hass, LAMP, duration={"seconds": 2}, brightness_pct=0, color_temp_kelvin=4000
    )

    assert lights.lamp.asked == [
        {"color_temp_kelvin": 4000},
        {"off": True, "transition": 2.0},
    ]


async def test_an_off_light_fading_to_nothing_is_not_turned_on_for_its_temperature(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an off light given 0% and a color temperature is sent nothing."""
    lights = await _async_set_up(hass)

    await _fade(
        hass, SHELF, duration={"seconds": 10}, brightness_pct=0, color_temp_kelvin=4000
    )
    await _async_wait(hass, freezer, 1)

    assert lights.shelf.asked == []


async def test_on_the_way_down_a_light_is_not_turned_off_early(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a step that rounds down to 0 before the end keeps the light at 1."""
    lights = await _async_set_up(hass)
    lights.lamp.report(brightness=3)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 10)

    assert _brightnesses(lights.lamp) == [2, 1]
    state = hass.states.get(LAMP)
    assert state is not None
    assert state.state == "on"

    await _async_wait(hass, freezer, 1)
    assert _brightnesses(lights.lamp) == [2, 1, "off"]


async def test_a_light_that_is_off_comes_on_at_the_first_step(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test fading up from off turns the light on low, not where it was last."""
    lights = await _async_set_up(hass)

    await _fade(hass, SHELF, duration={"seconds": 20}, brightness_pct=50)

    state = hass.states.get(SHELF)
    assert state is not None
    assert state.state == "on"
    assert _brightnesses(lights.shelf) == [_brightness(hass, SHELF)] == [32]

    await _async_wait(hass, freezer, 3)
    assert _brightnesses(lights.shelf) == [32, 64, 96, 128]


async def test_a_light_that_is_off_comes_on_at_the_lowest_it_goes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a first step that rounds down to 0 turns the light on at 1."""
    lights = await _async_set_up(hass)

    await _fade(hass, SHELF, duration={"minutes": 1}, brightness_pct=1)
    await _async_wait(hass, freezer, 11)

    assert _brightnesses(lights.shelf) == [1, 2, 3]


async def test_a_light_that_is_off_and_fades_to_nothing_is_left_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light already where it is going is sent nothing."""
    lights = await _async_set_up(hass)

    await _fade(hass, SHELF, duration={"seconds": 20}, brightness_pct=0)
    await _async_wait(hass, freezer, 4)

    assert lights.shelf.asked == []


async def test_a_color_temperature_fade_leaves_the_brightness_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test fading the color temperature in kelvin, nothing else sent."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 20}, color_temp_kelvin=4000)
    await _async_wait(hass, freezer, 3)

    assert [asked["color_temp_kelvin"] for asked in lights.lamp.asked] == [
        3250,
        3500,
        3750,
        4000,
    ]
    assert all("brightness" not in asked for asked in lights.lamp.asked)
    assert _brightness(hass, LAMP) == LAMP_BRIGHTNESS


async def test_brightness_and_color_temperature_fade_together(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test both in one step, the color temperature held to the light's range."""
    lights = await _async_set_up(hass)

    await _fade(
        hass,
        LAMP,
        duration={"seconds": 10},
        brightness_pct=100,
        color_temp_kelvin=10000,
    )
    await _async_wait(hass, freezer, 1)

    assert lights.lamp.asked == [
        {"brightness": 228, "color_temp_kelvin": 4750, "transition": 5.0},
        {"brightness": 255, "color_temp_kelvin": 6500, "transition": 5.0},
    ]


async def test_a_light_off_and_in_no_color_temperature_fades_to_it_directly(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light that does not say its color temperature goes there at once."""
    lights = await _async_set_up(hass)

    await _fade(
        hass,
        SHELF,
        duration={"seconds": 10},
        brightness_pct=100,
        color_temp_kelvin=4000,
    )
    await _async_wait(hass, freezer, 1)

    assert [asked["color_temp_kelvin"] for asked in lights.shelf.asked] == [
        4000,
        4000,
    ]


async def test_a_transition_goes_only_to_a_light_that_supports_one(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the lamp takes each step over the interval, the candle jumps."""
    lights = await _async_set_up(hass)

    sent: dict[str, list[dict[str, Any]]] = {LAMP: [], CANDLE: []}

    def _record(event: Event) -> None:
        data = event.data["service_data"]
        if event.data["service"] == "turn_on" and data["entity_id"] in (LAMP, CANDLE):
            sent[data["entity_id"]].append(data)

    hass.bus.async_listen(EVENT_CALL_SERVICE, _record)

    await _fade(hass, [LAMP, CANDLE], duration={"seconds": 10}, brightness_pct=60)
    await _async_wait(hass, freezer, 2)

    assert [asked.get("transition") for asked in lights.lamp.asked] == [5.0, 5.0]
    assert [asked.get("transition") for asked in lights.candle.asked] == [None, None]

    # Home Assistant drops a transition a light cannot do, so what the candle
    # was handed says nothing about what it was sent.
    assert len(sent[CANDLE]) == len(lights.candle.asked)
    assert all("transition" not in data for data in sent[CANDLE])


async def test_a_light_that_jumps_lands_when_the_fade_is_up(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the candle is sent each step at the end of its spacing.

    Sent the first one right away, it would be on the target a whole
    spacing before the fade is up. Thirty seconds at ten is three steps, the
    last at thirty, and seven at five lands at seven too.
    """
    lights = await _async_set_up(hass)

    await _fade(hass, CANDLE, duration={"seconds": 30}, brightness_pct=0, interval=10)
    for _ in range(29):
        await async_pass(hass, freezer, timedelta(seconds=1))

    assert "off" not in _brightnesses(lights.candle)

    await async_pass(hass, freezer, timedelta(seconds=1))

    assert _brightnesses(lights.candle)[-1] == "off"

    lights.candle.asked.clear()
    await _fade(hass, CANDLE, duration={"seconds": 7}, brightness_pct=60)
    for _ in range(6):
        await async_pass(hass, freezer, timedelta(seconds=1))

    assert not lights.candle.asked

    await async_pass(hass, freezer, timedelta(seconds=1))

    assert _brightnesses(lights.candle) == [153]


async def test_a_step_longer_than_a_transition_can_be_still_lands_on_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a spacing of hours is sent as long a transition as there is, late.

    Home Assistant clamps a transition to 6553 seconds. Sent right away, a
    single step of 7199 would land 646 seconds early.
    """
    lights = await _async_set_up(hass)

    await _fade(
        hass, LAMP, duration={"seconds": 7199}, brightness_pct=60, interval=3600
    )
    await async_pass(hass, freezer, timedelta(seconds=645))

    assert not lights.lamp.asked

    await async_pass(hass, freezer, timedelta(seconds=1))

    longest = 6553
    assert [asked.get("transition") for asked in lights.lamp.asked] == [longest]


async def test_a_light_in_a_color_is_sent_its_color_temperature(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light that says no color temperature still gets one.

    Taken as already on the target, every step would look like it changes
    nothing, and the light would never be sent one.
    """
    lights = await _async_set_up(hass)
    lights.lamp._attr_color_temp_kelvin = None  # noqa: SLF001  # pylint: disable=protected-access
    lights.lamp.async_write_ha_state()
    await hass.async_block_till_done()
    assert hass.states.get(LAMP).attributes.get("color_temp_kelvin") is None

    kelvin = 4000
    await _fade(hass, LAMP, duration={"seconds": 10}, color_temp_kelvin=kelvin)
    await _async_wait(hass, freezer, 2)

    assert lights.lamp.asked, "it was never sent a step"
    assert lights.lamp.asked[0].get("color_temp_kelvin") == kelvin


async def _async_hold_a_step(hass: HomeAssistant, lights: _Lights) -> asyncio.Event:
    """Start a fade on the lamp whose first step is held back, and return the gate."""
    gate = lights.lamp.gate = asyncio.Event()
    asked = asyncio.Event()
    lights.lamp.while_stepping = asked.set

    # Not waited for: its first step is held at the gate, on purpose.
    await hass.services.async_call(
        "light",
        "fade",
        {"entity_id": LAMP, "duration": {"seconds": 10}, "brightness_pct": 0},
        blocking=True,
    )
    async with asyncio.timeout(5):
        await asked.wait()

    return gate


def _start_fading(hass: HomeAssistant, brightness_pct: int) -> asyncio.Task[Any]:
    """Ask for a fade on the lamp in the background, for it may have to wait."""
    return hass.async_create_background_task(
        hass.services.async_call(
            "light",
            "fade",
            {
                "entity_id": LAMP,
                "duration": {"seconds": 10},
                "brightness_pct": brightness_pct,
            },
            blocking=True,
        ),
        f"a fade to {brightness_pct}%",
    )


async def test_a_fade_after_a_stop_waits_for_the_step_on_its_way(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a stopped fade's step still on its way is waited for, too."""
    lights = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, lights)

    # Not waited for after: the held step would keep that waiting.
    await hass.services.async_call(
        "light", "stop_fade", {"entity_id": LAMP}, blocking=True
    )
    fading = _start_fading(hass, 100)
    await asyncio.sleep(0)
    gate.set()
    async with asyncio.timeout(5):
        await fading
    await hass.async_block_till_done()

    assert async_get_light_fades(hass).async_fading() == {LAMP}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    full = 255
    assert _brightnesses(lights.lamp)[-1] == full


async def _async_hold_the_temperature_before_off(
    hass: HomeAssistant, lights: _Lights
) -> asyncio.Event:
    """Start a one step fade to 0% whose color temperature is held, return the gate."""
    gate = lights.lamp.gate = asyncio.Event()
    asked = asyncio.Event()
    lights.lamp.while_stepping = asked.set

    # Not waited for: its color temperature is held at the gate, on purpose.
    await hass.services.async_call(
        "light",
        "fade",
        {
            "entity_id": LAMP,
            "duration": {"seconds": 2},
            "brightness_pct": 0,
            "color_temp_kelvin": 4000,
        },
        blocking=True,
    )
    async with asyncio.timeout(5):
        await asked.wait()

    return gate


async def test_a_fade_stopped_before_its_off_does_not_turn_the_light_off(
    hass: HomeAssistant,
) -> None:
    """Test a stop while the color temperature goes ahead leaves out the off."""
    lights = await _async_set_up(hass)
    gate = await _async_hold_the_temperature_before_off(hass, lights)

    await hass.services.async_call(
        "light", "stop_fade", {"entity_id": LAMP}, blocking=True
    )
    gate.set()
    await hass.async_block_till_done()

    assert lights.lamp.asked == [{"color_temp_kelvin": 4000}]
    state = hass.states.get(LAMP)
    assert state is not None
    assert state.state == "on"


async def test_a_fade_replacing_one_before_its_off_is_not_turned_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a new fade taking over while the old one's temperature goes ahead."""
    lights = await _async_set_up(hass)
    gate = await _async_hold_the_temperature_before_off(hass, lights)

    fading = _start_fading(hass, 100)
    await asyncio.sleep(0)
    gate.set()
    async with asyncio.timeout(5):
        await fading
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 2)

    assert "off" not in _brightnesses(lights.lamp)
    assert _brightnesses(lights.lamp)[-1] == FULL


async def test_the_latest_of_two_waiting_fades_wins(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a request that waited gives way to one asked for after it.

    The older one waiting for a step to land, a newer one finding nothing to
    wait for starts at once. The older one, done waiting, does not start over
    it.
    """
    lights = await _async_set_up(hass)
    fades = async_get_light_fades(hass)
    older = fades.async_ask(LAMP)

    await _fade(hass, LAMP, duration={"seconds": 10}, brightness_pct=50)

    assert not fades.async_has_turn(LAMP, older), "the older one would go"

    await _async_wait(hass, freezer, 2)

    half = 128
    assert _brightnesses(lights.lamp)[-1] == half


async def test_an_older_request_leaves_a_newer_fade_on_its_next_light(
    hass: HomeAssistant,
) -> None:
    """Test a request that waited on the lamp does not stop the shelf's newer fade.

    Asked for after it, the shelf's fade is the newer word on the shelf.
    """
    lights = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, lights)

    older = hass.async_create_background_task(
        hass.services.async_call(
            "light",
            "fade",
            {
                "entity_id": [LAMP, SHELF],
                "duration": {"seconds": 10},
                "brightness_pct": 100,
            },
            blocking=True,
        ),
        "an older fade",
    )
    await asyncio.sleep(0)
    await hass.services.async_call(
        "light",
        "fade",
        {"entity_id": SHELF, "duration": {"seconds": 10}, "brightness_pct": 50},
        blocking=True,
    )
    gate.set()
    async with asyncio.timeout(5):
        await older
    await hass.async_block_till_done()

    assert SHELF in async_get_light_fades(hass).async_fading(), "it was stopped"

    lights.stop()


async def test_a_light_passed_over_keeps_the_fade_it_has(
    hass: HomeAssistant,
) -> None:
    """Test a color temperature for a group leaves the candle's brightness fade.

    The candle has no color temperature, so the new fade passes it over, and
    what it was doing before goes on.
    """
    lights = await _async_set_up(hass)
    await async_set_up_group(hass, [LAMP, CANDLE])

    await _fade(hass, CANDLE, duration={"seconds": 10}, brightness_pct=0)
    await _fade(hass, GROUP, duration={"seconds": 10}, color_temp_kelvin=4000)

    assert async_get_light_fades(hass).async_fading() == {LAMP, CANDLE}

    lights.stop()


async def test_a_fade_waiting_when_spook_goes_does_not_start(
    hass: HomeAssistant,
) -> None:
    """Test Spook going away while a fade waits leaves nothing fading after."""
    lights = await _async_set_up(hass)
    gate = await _async_hold_a_step(hass, lights)
    fades = async_get_light_fades(hass)

    waiting = _start_fading(hass, 100)
    await asyncio.sleep(0)
    lights.stop()
    gate.set()
    async with asyncio.timeout(5):
        await waiting
    await hass.async_block_till_done()

    assert not fades.async_fading(), "a fade started after Spook went"


async def test_a_fade_replacing_one_mid_step_is_not_stopped_by_its_landing(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the new fade reads the light after the old step landed.

    Started while the old step was still on its way, the old one landing in
    a context of its own, somewhere off the new course, read as somebody
    else moving the light and stopped the new fade.
    """
    lights = await _async_set_up(hass)
    gate = lights.lamp.gate = asyncio.Event()
    asked = asyncio.Event()
    lights.lamp.while_stepping = asked.set

    # Not waited for: its first step is held at the gate, on purpose.
    await hass.services.async_call(
        "light",
        "fade",
        {"entity_id": LAMP, "duration": {"seconds": 10}, "brightness_pct": 0},
        blocking=True,
    )
    async with asyncio.timeout(5):
        await asked.wait()

    replacing = hass.async_create_background_task(
        hass.services.async_call(
            "light",
            "fade",
            {"entity_id": LAMP, "duration": {"seconds": 10}, "brightness_pct": 100},
            blocking=True,
        ),
        "a replacing fade",
    )
    await asyncio.sleep(0)
    gate.set()
    async with asyncio.timeout(5):
        await replacing
    await hass.async_block_till_done()

    assert async_get_light_fades(hass).async_fading() == {LAMP}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    full = 255
    assert _brightnesses(lights.lamp)[-1] == full


async def test_a_duration_shorter_than_the_interval_is_one_step(
    hass: HomeAssistant,
) -> None:
    """Test two seconds at an interval of five is a single step, over two seconds."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 2}, brightness_pct=0)

    assert lights.lamp.asked == [{"off": True, "transition": 2.0}]


async def test_a_step_that_changes_nothing_is_not_sent(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a fade from 200 to 201 over a minute is one call, not twelve."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=79)
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [201]


async def test_somebody_else_moving_the_light_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a hand on the dimmer wins, and the light stays where it put it."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)

    await hass.services.async_call(
        "light", "turn_on", {"entity_id": LAMP, "brightness": 255}, blocking=True
    )
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183, 167, 255]
    assert _brightness(hass, LAMP) == FULL
    assert async_get_light_fades(hass).async_fading() == set()


async def test_the_callers_script_moving_the_light_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the same context is not enough to pass for one of Spook's steps.

    A script that starts a fade carries its context into whatever it does
    next, the light it turns up after a wait for motion included.
    """
    lights = await _async_set_up(hass)
    context = Context()

    await _fade(hass, LAMP, context=context, duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)

    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": LAMP, "brightness": 255},
        blocking=True,
        context=context,
    )
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183, 167, 255]


async def test_a_light_reporting_on_its_way_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a report between the step before and the latest is the light on course."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 15}, brightness_pct=0)

    lights.lamp.report(brightness=190)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 2)

    assert _brightnesses(lights.lamp) == [133, 67, "off"]


async def test_a_light_that_came_on_keeps_fading_in_its_own_color_temperature(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test what a light says about itself on Spook's step counts as on course.

    Off, it says no color temperature. Turned on by the first step, it says
    the one it remembers, and a report after that still has it.
    """
    lights = await _async_set_up(hass)

    await _fade(hass, SHELF, duration={"seconds": 20}, brightness_pct=50)

    lights.shelf.report(brightness=20)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 3)

    assert _brightnesses(lights.shelf) == [32, 64, 96, 128]


async def test_a_light_that_came_on_and_says_its_color_temperature_late_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light turned on by the fade may say where it is after the step.

    Off, it said no color temperature, so the first one it says is where it
    is, not somebody's hand.
    """
    lights = await _async_set_up(hass)

    await _fade(hass, ATTIC, duration={"seconds": 20}, brightness_pct=50)

    lights.attic.report()
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 3)

    assert _brightnesses(lights.attic) == [32, 64, 96, 128]


async def test_a_light_that_came_on_and_is_turned_up_by_hand_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test only what the fade leaves alone is taken from a light that came on."""
    lights = await _async_set_up(hass)

    await _fade(hass, ATTIC, duration={"seconds": 20}, brightness_pct=50)

    lights.attic.report(brightness=200)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 3)

    assert _brightnesses(lights.attic) == [32]


async def test_a_late_light_put_back_near_the_start_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test where a late light was at the start does not stay on course.

    The attic never says where it is on Spook's own steps, only after them.
    A hand putting it back near where the fade began is not on its way.
    """
    lights = await _async_set_up(hass)
    lights.attic.flip(on=True)
    await hass.async_block_till_done()

    await _fade(hass, ATTIC, duration={"seconds": 20}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)

    lights.attic.report(brightness=FULL - 1)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 3)

    assert _brightnesses(lights.attic) == [191, 128]


async def test_a_light_reporting_somewhere_else_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a report away from where Spook put it stops the fade."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 15}, color_temp_kelvin=4500)

    lights.lamp.report(kelvin=2200)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 2)

    assert len(lights.lamp.asked) == 1


async def test_a_light_turned_up_a_little_at_a_time_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test reports that are each a rounding from the last do not add up unseen."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 15}, color_temp_kelvin=4500)

    for brightness in (LAMP_BRIGHTNESS + 2, LAMP_BRIGHTNESS + 4):
        lights.lamp.report(brightness=brightness)
        await hass.async_block_till_done()
    await _async_wait(hass, freezer, 2)

    assert len(lights.lamp.asked) == 1


async def test_a_light_rounding_its_color_temperature_keeps_fading(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light reporting 3508 K when told 3500 K, rounded in mireds, is on course."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 15}, color_temp_kelvin=4500)

    lights.lamp.report(kelvin=3508)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 2)

    assert [asked["color_temp_kelvin"] for asked in lights.lamp.asked] == [
        3500,
        4000,
        4500,
    ]


async def test_somebody_turning_the_light_off_stops_the_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light turned off stays off."""
    lights = await _async_set_up(hass)

    await _fade(hass, SHELF, duration={"minutes": 1}, brightness_pct=100)
    await hass.services.async_call(
        "light", "turn_off", {"entity_id": SHELF}, blocking=True
    )
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.shelf) == [21, "off"]
    state = hass.states.get(SHELF)
    assert state is not None
    assert state.state == "off"


async def test_a_new_fade_replaces_the_one_running(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a second fade starts from where the first got to, and the first stops."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)
    await _fade(hass, LAMP, duration={"seconds": 10}, brightness_pct=100)
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183, 167, 211, 255]
    assert _brightness(hass, LAMP) == FULL


async def test_stop_fade_leaves_the_light_where_it_is(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test `light.stop_fade` stops the steps, and sends none of its own."""
    lights = await _async_set_up(hass)

    await _fade(hass, [LAMP, CANDLE], duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)
    await _stop_fade(hass, LAMP)
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183, 167]
    assert _brightness(hass, LAMP) == _brightnesses(lights.lamp)[-1]
    assert _brightnesses(lights.candle)[-1] == "off", "the other light stopped too"


async def test_a_light_going_unavailable_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light that drops off is not picked up again when it comes back."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    lights.lamp.reach(available=False)
    await hass.async_block_till_done()
    lights.lamp.reach(available=True)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183]


async def test_a_light_dropping_off_during_a_step_stops_its_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light gone while it was told a step is not counted as Spook's doing."""
    lights = await _async_set_up(hass)
    lights.lamp.while_stepping = lights.lamp.drop_off

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)

    assert async_get_light_fades(hass).async_fading() == set()

    lights.lamp.reach(available=True)
    await hass.async_block_till_done()
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183]


async def test_a_step_the_light_refuses_stops_its_fade(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a light that raises on a step is not sent the rest of them."""
    lights = await _async_set_up(hass)

    def _refuse() -> None:
        msg = "The bridge did not answer"
        raise HomeAssistantError(msg)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    lights.lamp.while_stepping = _refuse
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183]
    assert async_get_light_fades(hass).async_fading() == set()
    assert "Spook stopped fading light.lamp" in caplog.text


async def test_a_fade_stopped_during_a_step_sends_no_more(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test `light.stop_fade` while a step is on its way lets that one land, no more."""
    lights = await _async_set_up(hass)
    lights.lamp.while_stepping = lambda: async_get_light_fades(hass).async_stop(LAMP)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    await _async_wait(hass, freezer, 12)

    assert _brightnesses(lights.lamp) == [183]


async def test_a_fade_replaced_during_a_step_that_fails_leaves_the_new_one(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the old fade stopping over its failed step does not take the new one along."""
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)

    def _replace_and_fail() -> None:
        hass.async_create_task(
            hass.services.async_call(
                "light",
                "fade",
                {"entity_id": LAMP, "duration": {"seconds": 10}, "brightness_pct": 100},
                blocking=True,
            )
        )
        msg = "The bridge did not answer"
        raise HomeAssistantError(msg)

    lights.lamp.while_stepping = _replace_and_fail
    await _async_wait(hass, freezer, 1)

    assert async_get_light_fades(hass).async_fading() == {LAMP}

    await _async_wait(hass, freezer, 2)
    assert _brightness(hass, LAMP) == FULL


async def test_a_slow_light_is_not_sent_two_steps_in_a_row(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a step that comes late leaves the interval before the next one.

    The first step takes seven seconds. The second was due after five, so it
    goes right away, and the third waits for the interval after that.
    """
    lights = await _async_set_up(hass)
    lights.lamp.while_stepping = lambda: freezer.tick(timedelta(seconds=7))

    await _fade(hass, LAMP, duration={"minutes": 1}, brightness_pct=0)
    await async_pass(hass, freezer, timedelta(0))

    assert _brightnesses(lights.lamp) == [183, 167]

    await async_pass(hass, freezer, timedelta(seconds=3))
    assert _brightnesses(lights.lamp) == [183, 167], "sent too soon after the last"

    await async_pass(hass, freezer, timedelta(seconds=2))
    assert _brightnesses(lights.lamp) == [183, 167, 150]

    lights.stop()


async def test_an_interval_past_an_hour_is_refused_and_leaves_the_fade_alone(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test an interval too long to work out a step for refuses the call.

    Let through, it would stop the fade running, and then fail to start its
    own: the time of its first step is past what a date can hold.
    """
    lights = await _async_set_up(hass)

    await _fade(hass, LAMP, duration={"seconds": 10}, brightness_pct=0)

    with pytest.raises(vol.Invalid):
        await _fade(
            hass, LAMP, duration={"seconds": 10}, brightness_pct=100, interval=1e20
        )

    assert async_get_light_fades(hass).async_fading() == {LAMP}

    await _async_wait(hass, freezer, 2)

    assert _brightnesses(lights.lamp)[-1] == "off"


async def test_a_late_report_of_the_replaced_step_keeps_the_new_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the old fade's step, said late, is not somebody else's hand.

    The attic takes a step without saying so, and without a transition, so
    the new fade has no step of its own out yet when the attic says where
    the old one put it.
    """
    lights = await _async_set_up(hass)
    lights.attic.flip(on=True)
    lights.attic._attr_supported_features = LightEntityFeature(0)  # noqa: SLF001  # pylint: disable=protected-access
    lights.attic.async_write_ha_state()
    await hass.async_block_till_done()

    await _fade(hass, ATTIC, duration={"seconds": 20}, brightness_pct=0)
    await _async_wait(hass, freezer, 1)
    await _fade(hass, ATTIC, duration={"seconds": 10}, brightness_pct=50)

    lights.attic.report()
    await hass.async_block_till_done()

    assert async_get_light_fades(hass).async_fading() == {ATTIC}, "it was stopped"

    await _async_wait(hass, freezer, 2)

    assert _brightnesses(lights.attic) == [191, 192, 128]


async def test_unloading_spook_stops_every_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test nothing fades on after Spook is gone."""
    lights = await _async_set_up(hass)

    await _fade(hass, [LAMP, SHELF], duration={"minutes": 1}, brightness_pct=50)
    lights.stop()
    await _async_wait(hass, freezer, 12)

    assert len(lights.lamp.asked) == 1
    assert len(lights.shelf.asked) == 1
    assert DATA_LIGHT_FADES not in hass.data


@pytest.mark.parametrize(
    ("data", "translation_key"),
    [
        ({"entity_id": HEATER, "brightness_pct": 50}, "fade_not_a_light"),
        ({"entity_id": PORCH, "brightness_pct": 50}, "fade_no_brightness"),
        ({"entity_id": CANDLE, "color_temp_kelvin": 3000}, "fade_no_color_temperature"),
        ({"entity_id": BULB, "brightness_pct": 50}, "fade_unavailable"),
        ({"entity_id": "all", "brightness_pct": 50}, "fade_everything"),
        ({"entity_id": LAMP}, "fade_nothing_asked"),
        (
            {"entity_id": SHELF, "color_temp_kelvin": 3000},
            "fade_off_color_temperature_only",
        ),
        # One that cannot fade spoils the call for the one that can.
        ({"entity_id": [LAMP, PORCH], "brightness_pct": 50}, "fade_no_brightness"),
    ],
)
async def test_what_cannot_fade_is_refused(
    hass: HomeAssistant, data: dict[str, Any], translation_key: str
) -> None:
    """Test a light named outright that cannot fade refuses the call, before any step."""
    lights = await _async_set_up(hass)
    lights.switched[BULB].reach(available=False)
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as raised:
        await _fade(hass, duration={"minutes": 1}, **data)

    assert raised.value.translation_key == translation_key
    assert lights.lamp.asked == []
    assert async_get_light_fades(hass).async_fading() == set()


@pytest.mark.parametrize(
    "data",
    [
        {"brightness_pct": 50, "interval": 0.5},
        {"brightness_pct": 50, "duration": 0},
        {"brightness_pct": 101},
        {"color_temp_kelvin": 0},
    ],
)
async def test_what_makes_no_sense_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Test an interval under a second, or no duration at all, does not pass."""
    await _async_set_up(hass)

    with pytest.raises(vol.Invalid):
        await _fade(hass, LAMP, **{"duration": {"minutes": 1}, **data})


@pytest.mark.parametrize(
    ("entity_id", "translation_key"),
    [(HEATER, "fade_not_a_light"), ("all", "fade_everything")],
)
async def test_what_stop_fade_refuses(
    hass: HomeAssistant, entity_id: str, translation_key: str
) -> None:
    """Test `light.stop_fade` refuses what `light.fade` refuses about its target."""
    await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _stop_fade(hass, entity_id)

    assert raised.value.translation_key == translation_key


async def test_an_area_passes_over_what_cannot_fade(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a room fades what can, and leaves the rest of it be."""
    lights = await _async_set_up(hass)
    area = ar.async_get(hass).async_create("Living room")
    entities = er.async_get(hass)
    for entity_id in (LAMP, CANDLE, SHELF, PORCH):
        entities.async_update_entity(entity_id, area_id=area.id)

    await _fade(hass, area_id=area.id, duration={"seconds": 5}, color_temp_kelvin=4000)
    await _async_wait(hass, freezer, 1)

    assert lights.lamp.asked == [{"color_temp_kelvin": 4000, "transition": 5.0}]
    assert lights.candle.asked == []
    assert lights.shelf.asked == []


async def test_a_light_group_fades_member_by_member(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test each member fades from its own level, not from the group's average."""
    lights = await _async_set_up(hass)
    await async_set_up_group(hass, [LAMP, CANDLE])

    await _fade(hass, GROUP, duration={"seconds": 10}, brightness_pct=50)

    assert async_get_light_fades(hass).async_fading() == {LAMP, CANDLE}

    await _async_wait(hass, freezer, 2)

    assert _brightnesses(lights.lamp) == [164, 128]
    assert _brightnesses(lights.candle) == [114, 128]


async def test_an_old_style_group_fades_its_lights_and_passes_over_the_rest(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a group is not refused for being a group, nor for what is not a light.

    Its input boolean is none of this action's business, its permissions
    included.
    """
    lights = await _async_set_up(hass)
    assert await async_setup_component(
        hass, "group", {"group": {"downstairs": {"entities": [LAMP, PORCH, HEATER]}}}
    )
    await hass.async_block_till_done()
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {LAMP: True, PORCH: True}}}
    )

    await _fade(
        hass,
        "group.downstairs",
        context=Context(user_id=hass_read_only_user.id),
        duration={"seconds": 5},
        brightness_pct=50,
    )

    assert lights.lamp.asked == [{"brightness": 128, "transition": 5.0}]


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a light the caller may not control refuses the call, the rest included."""
    lights = await _async_set_up(hass)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {LAMP: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _fade(
            hass,
            [LAMP, CANDLE],
            context=context,
            duration={"minutes": 1},
            brightness_pct=0,
        )

    assert lights.lamp.asked == []

    await _fade(hass, LAMP, context=context, duration={"minutes": 1}, brightness_pct=0)
    assert len(lights.lamp.asked) == 1

    with pytest.raises(Unauthorized):
        await _stop_fade(hass, CANDLE, context=context)

    await _stop_fade(hass, LAMP, context=context)
    assert async_get_light_fades(hass).async_fading() == set()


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
        if event.data["entity_id"] == LAMP:
            seen.append(event.context)

    hass.bus.async_listen(EVENT_STATE_CHANGED, _record)

    await _fade(hass, LAMP, context=context, duration={"seconds": 15}, brightness_pct=0)
    await _async_wait(hass, freezer, 2)

    assert [step.id for step in seen] == [context.id] * 3
    assert all(step.user_id == hass_admin_user.id for step in seen)

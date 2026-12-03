"""Tests for the light colour temperature stepping actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers.entity_platform import async_get_platforms
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.light.services.decrease_color_temperature import (
    SpookService as DecreaseService,
)
from custom_components.spook.ectoplasms.light.services.increase_color_temperature import (
    SpookService as IncreaseService,
)

from .conftest import (
    COLOUR,
    DIM,
    GROUP,
    WHITES,
    ColourTemperatureLight,
    async_set_up_group,
    async_set_up_lights,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# A second white light, warmer than the first, with the same range.
CANDLE = "light.candle"

# Where the white lights start, and the range both of them have.
_WHITES = 3000
_CANDLE = 2400
_WARMEST = 2202
_COOLEST = 4000
_STEP = 500


async def _setup(hass: HomeAssistant, *, candle_on: bool = True) -> None:
    """Set up the lights, a second white one, and both stepping actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    await async_set_up_lights(hass)

    candle = ColourTemperatureLight("candle", _CANDLE, on=candle_on)
    (platform,) = async_get_platforms(hass, "fake")
    await platform.async_add_entities([candle])

    IncreaseService(hass).async_register()
    DecreaseService(hass).async_register()
    await hass.async_block_till_done()


def _light(hass: HomeAssistant, entity_id: str) -> Any:
    """Return the entity object behind an entity ID."""
    return hass.data["entity_components"]["light"].get_entity(entity_id)


def _kelvin(hass: HomeAssistant, entity_id: str) -> int | None:
    """Return the colour temperature a light shows right now."""
    return hass.states.get(entity_id).attributes.get("color_temp_kelvin")


async def _step(hass: HomeAssistant, service: str, **data: Any) -> None:
    """Call one of the stepping actions, and wait for it to land."""
    await hass.services.async_call("light", service, data, blocking=True)
    await hass.async_block_till_done()


async def test_each_light_steps_from_its_own_temperature(
    hass: HomeAssistant,
) -> None:
    """A group keeps its spread rather than levelling out.

    Stepping the group entity has Home Assistant step the average of its
    members and set all of them to that.
    """
    await _setup(hass)
    await async_set_up_group(hass, [WHITES, CANDLE])

    await _step(hass, "increase_color_temperature", entity_id=GROUP, step_kelvin=_STEP)

    assert _kelvin(hass, WHITES) == _WHITES + _STEP
    assert _kelvin(hass, CANDLE) == _CANDLE + _STEP


async def test_decreasing_goes_warmer(hass: HomeAssistant) -> None:
    """Down is fewer kelvin, which is more orange."""
    await _setup(hass)

    await _step(hass, "decrease_color_temperature", entity_id=WHITES, step_kelvin=_STEP)

    assert _kelvin(hass, WHITES) == _WHITES - _STEP


async def test_increasing_stops_at_the_coolest_a_light_goes(
    hass: HomeAssistant,
) -> None:
    """Each light is held to its own range, not one for the whole room."""
    await _setup(hass)

    await _step(hass, "increase_color_temperature", entity_id=WHITES, step_kelvin=4000)

    assert _kelvin(hass, WHITES) == _COOLEST


async def test_decreasing_stops_at_the_warmest_a_light_goes(
    hass: HomeAssistant,
) -> None:
    """Warm white on one lamp is a number another one cannot reach."""
    await _setup(hass)

    await _step(hass, "decrease_color_temperature", entity_id=WHITES, step_kelvin=4000)

    assert _kelvin(hass, WHITES) == _WARMEST


async def test_a_light_at_the_end_of_its_range_is_sent_nothing(
    hass: HomeAssistant,
) -> None:
    """There is nowhere to go, so there is no call to make.

    Pressing "cooler" again on a light that is as cool as it goes would
    otherwise send it the same number over and over.
    """
    await _setup(hass)
    await _step(hass, "increase_color_temperature", entity_id=WHITES, step_kelvin=4000)
    _light(hass, WHITES).calls.clear()

    await _step(hass, "increase_color_temperature", entity_id=WHITES, step_kelvin=_STEP)

    assert not _light(hass, WHITES).calls


@pytest.mark.parametrize(
    "service", ["increase_color_temperature", "decrease_color_temperature"]
)
async def test_a_light_past_the_end_of_its_range_is_left_alone(
    hass: HomeAssistant, service: str
) -> None:
    """Some lights report a temperature just outside the range they give.

    Pulled back inside, "cooler" would make such a light warmer, or jump it
    further than the step that was asked for.
    """
    await _setup(hass)
    state = hass.states.get(WHITES)
    hass.states.async_set(
        WHITES, "on", {**state.attributes, "color_temp_kelvin": _COOLEST + 100}
    )
    await hass.async_block_till_done()

    await _step(hass, service, entity_id=WHITES, step_kelvin=_STEP)

    assert not _light(hass, WHITES).calls


async def test_a_light_showing_a_colour_is_left_alone(hass: HomeAssistant) -> None:
    """A light that does white and colour, showing a colour, has no temperature.

    Home Assistant reports none for it. Stepping it anyway would swap the
    colour for white, which is a different change than the one asked for.
    """
    await _setup(hass)
    state = hass.states.get(WHITES)
    hass.states.async_set(
        WHITES,
        "on",
        {
            **state.attributes,
            "supported_color_modes": ["color_temp", "hs"],
            "color_mode": "hs",
            "hs_color": (30.0, 80.0),
            "color_temp_kelvin": None,
        },
    )
    await hass.async_block_till_done()

    await _step(hass, "increase_color_temperature", entity_id=WHITES, step_kelvin=_STEP)

    assert not _light(hass, WHITES).calls


async def test_a_light_that_is_off_is_left_alone(hass: HomeAssistant) -> None:
    """The same promise as the rest of these: adjust, do not switch."""
    await _setup(hass, candle_on=False)
    await async_set_up_group(hass, [WHITES, CANDLE])

    await _step(hass, "increase_color_temperature", entity_id=GROUP, step_kelvin=_STEP)

    assert hass.states.get(CANDLE).state == "off"
    assert not _light(hass, CANDLE).calls
    assert _kelvin(hass, WHITES) == _WHITES + _STEP


async def test_a_light_that_is_off_but_still_reports_a_temperature_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Being off is what settles it, not whether a temperature is on record.

    A restored state or a template can carry both.
    """
    await _setup(hass)
    state = hass.states.get(WHITES)
    hass.states.async_set(WHITES, "off", dict(state.attributes))
    await hass.async_block_till_done()

    await _step(hass, "increase_color_temperature", entity_id=WHITES, step_kelvin=_STEP)

    assert not _light(hass, WHITES).calls, "it turned on a light that was off"


async def test_lights_without_a_white_range_are_left_alone(
    hass: HomeAssistant,
) -> None:
    """A colour-only light and a dimmer land in a group like any other light.

    Neither has a temperature to step, and `light.turn_on` with one would
    turn the colour light white.
    """
    await _setup(hass)
    await async_set_up_group(hass, [WHITES, COLOUR, DIM])

    await _step(hass, "increase_color_temperature", entity_id=GROUP, step_kelvin=_STEP)

    assert not _light(hass, COLOUR).calls
    assert _light(hass, DIM).transitions == []
    assert _kelvin(hass, WHITES) == _WHITES + _STEP


async def test_a_transition_is_passed_along(hass: HomeAssistant) -> None:
    """A jump to another white is not what anybody wants to watch."""
    await _setup(hass)

    await _step(
        hass,
        "decrease_color_temperature",
        entity_id=WHITES,
        step_kelvin=_STEP,
        transition=2,
    )

    assert _light(hass, WHITES).transitions == [2.0]


@pytest.mark.parametrize("data", [{}, {"step_kelvin": 0}, {"step_kelvin": -500}])
async def test_a_step_is_required_and_goes_one_way(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Without a step there is nothing to do, and the direction is the action's."""
    await _setup(hass)

    with pytest.raises(vol.Invalid):
        await hass.services.async_call(
            "light",
            "increase_color_temperature",
            {"entity_id": WHITES, **data},
            blocking=True,
        )

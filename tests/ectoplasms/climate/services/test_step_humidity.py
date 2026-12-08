"""Tests for the climate increase and decrease humidity actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.components.climate import ClimateEntityFeature, HVACMode
from homeassistant.exceptions import ServiceNotSupported
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.climate.services.decrease_humidity import (
    SpookService as DecreaseService,
)
from custom_components.spook.ectoplasms.climate.services.increase_humidity import (
    SpookService as IncreaseService,
)

from tests.controls.thermostat_helpers import (
    SWITCHES,
    Thermostat,
    async_set_up_thermostats,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


class HumidThermostat(Thermostat):
    """A thermostat that keeps the air in a range as well, from 30 to 70 by default."""

    _attr_min_humidity = 30

    def __init__(
        self,
        name: str,
        target: float | None,
        step: int | None = None,
        *,
        mode: HVACMode = HVACMode.HEAT,
        highest: float = 70,
    ) -> None:
        """Initialize the thermostat."""
        super().__init__(
            name, mode, features=SWITCHES | ClimateEntityFeature.TARGET_HUMIDITY
        )
        self._attr_target_humidity = target
        self._attr_target_humidity_step = step
        self._attr_max_humidity = highest
        self.told: list[int] = []

    async def async_set_humidity(self, humidity: int) -> None:
        """Take the new target."""
        self.told.append(humidity)
        self._attr_target_humidity = humidity
        self.async_write_ha_state()


async def _setup(
    hass: HomeAssistant, *thermostats: Thermostat, parallel_updates: int = 0
) -> None:
    """Set up these thermostats and both actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    await async_set_up_thermostats(
        hass, *thermostats, parallel_updates=parallel_updates
    )

    IncreaseService(hass).async_register()
    DecreaseService(hass).async_register()
    await hass.async_block_till_done()


async def _step(hass: HomeAssistant, service: str, entity_id: str, **data: Any) -> None:
    """Step a thermostat."""
    await hass.services.async_call(
        "climate", service, {"entity_id": entity_id, **data}, blocking=True
    )


async def test_one_percent_without_a_step_of_its_own(hass: HomeAssistant) -> None:
    """Test the fallback, one percent, the same as a humidifier's."""
    bedroom = HumidThermostat("bedroom", 45)
    await _setup(hass, bedroom)

    await _step(hass, "increase_humidity", "climate.bedroom")

    assert bedroom.told == [46]


async def test_its_own_step_and_a_given_one(hass: HomeAssistant) -> None:
    """Test the thermostat's own step, and a given one winning over it."""
    bedroom = HumidThermostat("bedroom", 45, step=5)
    await _setup(hass, bedroom)

    await _step(hass, "decrease_humidity", "climate.bedroom")
    await _step(hass, "decrease_humidity", "climate.bedroom", step=2)

    assert bedroom.told == [40, 38]


async def test_the_limits_are_kept(hass: HomeAssistant) -> None:
    """Test a step stops at the limit, and one at the limit does nothing."""
    almost = HumidThermostat("almost", 32, step=5)
    bottomed = HumidThermostat("bottomed", 30, step=5)
    await _setup(hass, almost, bottomed)

    await _step(hass, "decrease_humidity", "climate.almost")
    await _step(hass, "decrease_humidity", "climate.bottomed")

    assert almost.told == [30]
    assert not bottomed.told


async def test_past_a_limit_it_is_left_alone(hass: HomeAssistant) -> None:
    """Test a target already past a limit is not jumped back inside."""
    beyond = HumidThermostat("beyond", 80, step=5)
    await _setup(hass, beyond)

    await _step(hass, "decrease_humidity", "climate.beyond")

    assert not beyond.told


async def test_without_a_target_nothing_happens(hass: HomeAssistant) -> None:
    """Test a thermostat with no target humidity reported yet is left alone."""
    unknown = HumidThermostat("unknown", None)
    await _setup(hass, unknown)

    await _step(hass, "increase_humidity", "climate.unknown")

    assert not unknown.told


async def test_one_that_is_off_moves_and_stays_off(hass: HomeAssistant) -> None:
    """Test an off thermostat gets its target moved, like a temperature step."""
    resting = HumidThermostat("resting", 45, mode=HVACMode.OFF)
    await _setup(hass, resting)

    await _step(hass, "increase_humidity", "climate.resting")

    assert resting.told == [46]
    assert not resting.calls
    assert hass.states.get("climate.resting").state == HVACMode.OFF


async def test_a_thermostat_without_a_humidity_target_refuses(
    hass: HomeAssistant,
) -> None:
    """Test a thermostat that only does temperature says so."""
    await _setup(hass, Thermostat("plain", HVACMode.HEAT))

    with pytest.raises(ServiceNotSupported):
        await _step(hass, "increase_humidity", "climate.plain")


async def test_one_at_a_time_platforms_are_not_held_up(hass: HomeAssistant) -> None:
    """Test a platform that does one call at a time still gets the step."""
    bedroom = HumidThermostat("bedroom", 45)
    await _setup(hass, bedroom, parallel_updates=1)

    async with asyncio.timeout(5):
        await _step(hass, "increase_humidity", "climate.bedroom")

    assert bedroom.told == [46]


async def test_a_step_with_a_fraction_is_refused(hass: HomeAssistant) -> None:
    """Test 5.9 is refused, rather than quietly taken as 5."""
    await _setup(hass, HumidThermostat("bedroom", 45))

    with pytest.raises(vol.Invalid):
        await _step(hass, "increase_humidity", "climate.bedroom", step=5.9)


async def test_a_fractional_limit_is_not_rounded_past(hass: HomeAssistant) -> None:
    """Test a step stops at the last whole percentage inside the limit.

    Stopped at 69.5 and then rounded, it would land on 70, which the
    thermostat does not take.
    """
    almost = HumidThermostat("almost", 68, step=5, highest=69.5)
    maxed = HumidThermostat("maxed", 69, step=5, highest=69.5)
    await _setup(hass, almost, maxed)

    await _step(hass, "increase_humidity", "climate.almost")
    await _step(hass, "increase_humidity", "climate.maxed")

    assert almost.told == [69]
    assert not maxed.told


async def test_a_target_just_past_a_limit_is_left_alone(hass: HomeAssistant) -> None:
    """Test 70.4 against a maximum of 70 counts as past it, not as 70."""
    beyond = HumidThermostat("beyond", 70.4)
    await _setup(hass, beyond)

    await _step(hass, "decrease_humidity", "climate.beyond")

    assert not beyond.told

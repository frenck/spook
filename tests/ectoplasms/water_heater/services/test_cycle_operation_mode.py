"""Tests for stepping a water heater to its next or previous operation mode."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.water_heater import (
    STATE_ECO,
    STATE_HEAT_PUMP,
    STATE_PERFORMANCE,
    WaterHeaterEntity,
    WaterHeaterEntityFeature,
)
from homeassistant.const import STATE_OFF, Platform, UnitOfTemperature

from tests.controls.cycling_helpers import (
    CycleContract,
    Kind,
    Remembering,
    async_set_up,
    async_step,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

OPERATION_MODE = Kind(
    platform=Platform.WATER_HEATER,
    action="operation_mode",
    current="current_operation",
    values="operation_list",
    method="async_handle_set_operation_mode",
    feature=WaterHeaterEntityFeature.OPERATION_MODE,
    own=(STATE_ECO, STATE_HEAT_PUMP, STATE_PERFORMANCE),
)


class Boiler(Remembering, WaterHeaterEntity):
    """A water heater with operation modes, that remembers which it was told."""

    kind = OPERATION_MODE
    _attr_temperature_unit = UnitOfTemperature.CELSIUS

    async def async_set_operation_mode(self, operation_mode: str) -> None:
        """Go to an operation mode."""
        self.take(operation_mode)


class TestOperationMode(CycleContract):
    """Every rule, for a water heater's operation modes."""

    kind = OPERATION_MODE
    entity = Boiler


async def test_off_is_an_operation_mode_like_any_other(hass: HomeAssistant) -> None:
    """Test `off` is on the way round, and options are the way around it.

    Plenty of water heaters list `off`, Home Assistant's own demo one too.
    """
    own = [STATE_OFF, STATE_ECO, STATE_PERFORMANCE]
    living = Boiler("living room", STATE_PERFORMANCE, own)
    bedroom = Boiler("bedroom", STATE_PERFORMANCE, own)
    await async_set_up(hass, OPERATION_MODE, living, bedroom)

    await async_step(hass, OPERATION_MODE, "next", OPERATION_MODE.living_room)
    await async_step(
        hass,
        OPERATION_MODE,
        "next",
        OPERATION_MODE.bedroom,
        options=[STATE_ECO, STATE_PERFORMANCE],
    )

    assert living.told == [STATE_OFF]
    assert bedroom.told == [STATE_ECO]

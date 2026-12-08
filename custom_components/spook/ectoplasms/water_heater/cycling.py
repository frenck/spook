"""Spook - Your homie. Stepping a water heater to its next or previous mode."""

from __future__ import annotations

from homeassistant.components.water_heater import (
    DOMAIN,
    WaterHeaterEntity,
    WaterHeaterEntityFeature,
)

from ...controls.cycling import AbstractCycleService, Setting

OPERATION_MODE = Setting(
    current="current_operation",
    values="operation_list",
    method="async_handle_set_operation_mode",
    argument="operation_mode",
    features=(WaterHeaterEntityFeature.OPERATION_MODE,),
)


class AbstractWaterHeaterCycleService(AbstractCycleService[WaterHeaterEntity]):
    """Shared half of stepping a water heater through its operation modes."""

    domain = DOMAIN
    setting = OPERATION_MODE

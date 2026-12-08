"""Spook - Your homie. Stepping a thermostat to its next or previous mode."""

from __future__ import annotations

from homeassistant.components.climate import (
    DOMAIN,
    ClimateEntity,
    ClimateEntityFeature,
)

from ...controls.cycling import AbstractCycleService, Setting

HVAC_MODE = Setting(
    current="hvac_mode",
    values="hvac_modes",
    method="async_handle_set_hvac_mode_service",
    argument="hvac_mode",
)
PRESET_MODE = Setting(
    current="preset_mode",
    values="preset_modes",
    method="async_handle_set_preset_mode_service",
    argument="preset_mode",
    features=(ClimateEntityFeature.PRESET_MODE,),
)
FAN_MODE = Setting(
    current="fan_mode",
    values="fan_modes",
    method="async_handle_set_fan_mode_service",
    argument="fan_mode",
    features=(ClimateEntityFeature.FAN_MODE,),
)
SWING_MODE = Setting(
    current="swing_mode",
    values="swing_modes",
    method="async_handle_set_swing_mode_service",
    argument="swing_mode",
    features=(ClimateEntityFeature.SWING_MODE,),
)
SWING_HORIZONTAL_MODE = Setting(
    current="swing_horizontal_mode",
    values="swing_horizontal_modes",
    method="async_handle_set_swing_horizontal_mode_service",
    argument="swing_horizontal_mode",
    features=(ClimateEntityFeature.SWING_HORIZONTAL_MODE,),
)


class AbstractClimateCycleService(AbstractCycleService[ClimateEntity]):
    """Shared half of stepping a thermostat through one of its modes."""

    domain = DOMAIN

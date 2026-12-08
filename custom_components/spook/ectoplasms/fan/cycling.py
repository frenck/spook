"""Spook - Your homie. Stepping a fan to its next or previous preset."""

from __future__ import annotations

from homeassistant.components.fan import DOMAIN, FanEntity, FanEntityFeature

from ...controls.cycling import AbstractCycleService, Setting

# Home Assistant's own `fan.set_preset_mode` takes a fan with either of the
# two: presets came along with speeds, before they had a feature of their
# own. A fan with speeds and no presets is in, and has nothing to step.
PRESET_MODE = Setting(
    current="preset_mode",
    values="preset_modes",
    method="async_handle_set_preset_mode_service",
    argument="preset_mode",
    features=(FanEntityFeature.SET_SPEED, FanEntityFeature.PRESET_MODE),
)


class AbstractFanCycleService(AbstractCycleService[FanEntity]):
    """Shared half of stepping a fan through its presets."""

    domain = DOMAIN
    setting = PRESET_MODE

"""Spook - Your homie. Stepping a humidifier to its next or previous mode."""

from __future__ import annotations

from homeassistant.components.humidifier import (
    DOMAIN,
    HumidifierEntity,
    HumidifierEntityFeature,
)

from ...controls.cycling import AbstractCycleService, Setting

# Home Assistant's own `humidifier.set_mode` hands the mode straight to the
# humidifier, without a look at its list. The check on the options is the
# only one a mode gets on the way.
MODE = Setting(
    current="mode",
    values="available_modes",
    method="async_set_mode",
    argument="mode",
    features=(HumidifierEntityFeature.MODES,),
)


class AbstractHumidifierCycleService(AbstractCycleService[HumidifierEntity]):
    """Shared half of stepping a humidifier through its modes."""

    domain = DOMAIN
    setting = MODE

"""Spook - Your homie. Stepping a vacuum to its next or previous fan speed."""

from __future__ import annotations

from homeassistant.components.vacuum import (
    DOMAIN,
    StateVacuumEntity,
    VacuumEntityFeature,
)

from ...controls.cycling import AbstractCycleService, Setting

# Home Assistant's own `vacuum.set_fan_speed` hands the speed straight to the
# vacuum, without a look at its list. The check on the options is the only
# one a speed gets on the way.
FAN_SPEED = Setting(
    current="fan_speed",
    values="fan_speed_list",
    method="async_set_fan_speed",
    argument="fan_speed",
    features=(VacuumEntityFeature.FAN_SPEED,),
)


class AbstractVacuumCycleService(AbstractCycleService[StateVacuumEntity]):
    """Shared half of stepping a vacuum through its fan speeds."""

    domain = DOMAIN
    setting = FAN_SPEED

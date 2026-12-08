"""Tests for stepping a vacuum to its next or previous fan speed."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.vacuum import StateVacuumEntity, VacuumEntityFeature
from homeassistant.const import Platform
from homeassistant.exceptions import ServiceValidationError
import pytest

from tests.controls.cycling_helpers import (
    CycleContract,
    Kind,
    Remembering,
    async_set_up,
    async_step,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

FAN_SPEED = Kind(
    platform=Platform.VACUUM,
    action="fan_speed",
    current="fan_speed",
    values="fan_speed_list",
    method="async_set_fan_speed",
    feature=VacuumEntityFeature.FAN_SPEED,
    own=("quiet", "balanced", "turbo"),
)


class Robot(Remembering, StateVacuumEntity):
    """A robot vacuum with fan speeds, that remembers which it was told."""

    kind = FAN_SPEED

    async def async_set_fan_speed(self, fan_speed: str, **_kwargs: Any) -> None:
        """Go to a fan speed."""
        self.take(fan_speed)


class TestFanSpeed(CycleContract):
    """Every rule, for a vacuum's fan speeds."""

    kind = FAN_SPEED
    entity = Robot


async def test_only_the_options_check_stops_a_speed_it_does_not_have(
    hass: HomeAssistant,
) -> None:
    """Test Spook refuses a speed Home Assistant's own action lets through.

    `vacuum.set_fan_speed` hands any speed to the vacuum, listed or not.
    Stepping, the check against the vacuum's own list is the only one.
    """
    living = Robot("living room", "quiet")
    await async_set_up(hass, FAN_SPEED, living)

    with pytest.raises(ServiceValidationError):
        await async_step(
            hass, FAN_SPEED, "next", FAN_SPEED.living_room, options=["quiet", "max"]
        )
    assert not living.told

    await hass.services.async_call(
        "vacuum",
        "set_fan_speed",
        {"entity_id": FAN_SPEED.living_room, "fan_speed": "max"},
        blocking=True,
    )
    assert living.told == ["max"]

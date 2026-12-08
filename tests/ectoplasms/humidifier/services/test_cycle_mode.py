"""Tests for stepping a humidifier to its next or previous mode."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.humidifier import (
    HumidifierEntity,
    HumidifierEntityFeature,
)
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

MODE = Kind(
    platform=Platform.HUMIDIFIER,
    action="mode",
    current="mode",
    values="available_modes",
    method="async_set_mode",
    feature=HumidifierEntityFeature.MODES,
    own=("normal", "eco", "boost"),
)


class Humidifier(Remembering, HumidifierEntity):
    """A humidifier with modes, that remembers which it was told."""

    kind = MODE
    _attr_is_on = True

    async def async_set_mode(self, mode: str) -> None:
        """Go to a mode."""
        self.take(mode)


class TestMode(CycleContract):
    """Every rule, for a humidifier's modes."""

    kind = MODE
    entity = Humidifier


async def test_only_the_options_check_stops_a_mode_it_does_not_have(
    hass: HomeAssistant,
) -> None:
    """Test Spook refuses a mode Home Assistant's own action lets through.

    `humidifier.set_mode` hands any mode to the humidifier, listed or not.
    Stepping, the check against the humidifier's own list is the only one.
    """
    living = Humidifier("living room", "normal")
    await async_set_up(hass, MODE, living)

    with pytest.raises(ServiceValidationError):
        await async_step(
            hass, MODE, "next", MODE.living_room, options=["normal", "turbo"]
        )
    assert not living.told

    await hass.services.async_call(
        "humidifier",
        "set_mode",
        {"entity_id": MODE.living_room, "mode": "turbo"},
        blocking=True,
    )
    assert living.told == ["turbo"]

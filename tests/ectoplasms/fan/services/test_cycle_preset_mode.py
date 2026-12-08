"""Tests for stepping a fan to its next or previous preset mode."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.fan import (
    FanEntity,
    FanEntityFeature,
    NotValidPresetModeError,
)
from homeassistant.const import Platform
from homeassistant.helpers import area_registry as ar, entity_registry as er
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

PRESET_MODE = Kind(
    platform=Platform.FAN,
    action="preset_mode",
    current="preset_mode",
    values="preset_modes",
    method="async_handle_set_preset_mode_service",
    feature=FanEntityFeature.PRESET_MODE,
    own=("sleep", "natural", "turbo"),
)


class Purifier(Remembering, FanEntity):
    """A fan with presets, that remembers which it was told."""

    kind = PRESET_MODE

    async def async_set_preset_mode(self, preset_mode: str) -> None:
        """Go to a preset."""
        self.take(preset_mode)


class TestPresetMode(CycleContract):
    """Every rule, for a fan's presets."""

    kind = PRESET_MODE
    entity = Purifier


async def test_presets_that_came_with_speeds(hass: HomeAssistant) -> None:
    """Test a fan with speeds and presets, without the preset feature.

    Presets came along with speeds, before they had a feature of their own.
    Home Assistant's own `fan.set_preset_mode` takes such a fan, so this does.
    """
    living = Purifier("living room", "sleep", features=FanEntityFeature.SET_SPEED)
    await async_set_up(hass, PRESET_MODE, living)

    await async_step(hass, PRESET_MODE, "next", PRESET_MODE.living_room)

    assert living.told == ["natural"]


@pytest.mark.parametrize("options", [None, ["sleep"]])
async def test_speeds_without_presets(
    hass: HomeAssistant, options: list[str] | None
) -> None:
    """Test a fan with speeds and no presets at all, the most common kind.

    It is part of the call, as it is of `fan.set_preset_mode`, which
    refuses any preset for it. There is nothing to step it to, so this
    sends it nothing, options or not, and says nothing about it.
    """
    living = Purifier("living room", None, features=FanEntityFeature.SET_SPEED)
    living.unlist()
    await async_set_up(hass, PRESET_MODE, living)

    data = {} if options is None else {"options": options}
    await async_step(hass, PRESET_MODE, "next", PRESET_MODE.living_room, **data)
    with pytest.raises(NotValidPresetModeError):
        await hass.services.async_call(
            "fan",
            "set_preset_mode",
            {"entity_id": PRESET_MODE.living_room, "preset_mode": "sleep"},
            blocking=True,
        )

    assert not living.told


async def test_an_area_with_a_fan_without_presets(hass: HomeAssistant) -> None:
    """Test a fan without presets in an area does not hold up the one with.

    The bedroom's ceiling fan has speeds only. The purifier next to it is
    stepped through the options all the same.
    """
    living = Purifier("living room", "sleep")
    bedroom = Purifier("bedroom", None, features=FanEntityFeature.SET_SPEED)
    bedroom.unlist()
    await async_set_up(hass, PRESET_MODE, living, bedroom)

    entities = er.async_get(hass)
    home = ar.async_get(hass).async_create("Home")
    for entity_id in (PRESET_MODE.living_room, PRESET_MODE.bedroom):
        entities.async_update_entity(entity_id, area_id=home.id)

    await async_step(
        hass, PRESET_MODE, "next", {"area_id": home.id}, options=["sleep", "turbo"]
    )

    assert living.told == ["turbo"]
    assert not bedroom.told

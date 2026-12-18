"""Tests for the cover increase and decrease position and tilt actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.components.cover import (
    CoverEntity,
    CoverEntityFeature,
    CoverServiceArgument,
)
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.exceptions import ServiceNotSupported
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.cover.services import (
    decrease_position,
    decrease_tilt_position,
    increase_position,
    increase_tilt_position,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )


class FakeBlind(CoverEntity):
    """A blind that remembers where it was told to go."""

    _attr_should_poll = False
    _attr_supported_features = (
        CoverEntityFeature.OPEN
        | CoverEntityFeature.CLOSE
        | CoverEntityFeature.SET_POSITION
    )

    def __init__(self, name: str, position: int | None) -> None:
        """Initialize the blind."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_current_cover_position = position
        self._attr_is_closed = position == 0
        self.told: list[int] = []

    async def async_set_cover_position(self, **kwargs: Any) -> None:
        """Go to the new position."""
        self.told.append(kwargs[CoverServiceArgument.POSITION])
        self._attr_current_cover_position = kwargs[CoverServiceArgument.POSITION]
        self._attr_is_closed = kwargs[CoverServiceArgument.POSITION] == 0
        self.async_write_ha_state()


class FakeVenetianBlind(FakeBlind):
    """A blind whose slats tilt, and that remembers where they were told to go."""

    _attr_supported_features = (
        CoverEntityFeature.OPEN
        | CoverEntityFeature.CLOSE
        | CoverEntityFeature.SET_POSITION
        | CoverEntityFeature.SET_TILT_POSITION
    )

    def __init__(self, name: str, tilt: int | None) -> None:
        """Initialize the blind, half way down, with its slats at a tilt."""
        super().__init__(name, 50)
        self._attr_current_cover_tilt_position = tilt
        self.tilted: list[int] = []

    async def async_set_cover_tilt_position(self, **kwargs: Any) -> None:
        """Turn the slats to the new tilt."""
        self.tilted.append(kwargs[CoverServiceArgument.TILT_POSITION])
        self._attr_current_cover_tilt_position = kwargs[
            CoverServiceArgument.TILT_POSITION
        ]
        self.async_write_ha_state()


class FakeGarageDoor(FakeBlind):
    """A garage door that only knows open and closed."""

    _attr_supported_features = CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE


async def _setup(
    hass: HomeAssistant, *covers: CoverEntity, parallel_updates: int = 0
) -> None:
    """Set up these covers and both actions."""
    assert await async_setup_component(hass, "homeassistant", {})

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [Platform.COVER])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(covers))

    mock_integration(hass, MockModule("fake", async_setup_entry=_setup_entry))
    mock_platform(hass, "fake.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, "fake.cover", platform)

    class _Flow(ConfigFlow, domain="fake"):
        """A config flow that does nothing."""

    with mock_config_flow("fake", _Flow):
        entry = MockConfigEntry(domain="fake")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

    for action in (
        increase_position,
        decrease_position,
        increase_tilt_position,
        decrease_tilt_position,
    ):
        action.SpookService(hass).async_register()
    await hass.async_block_till_done()


async def _step(hass: HomeAssistant, service: str, entity_id: str, **data: Any) -> None:
    """Step a cover."""
    await hass.services.async_call(
        "cover", service, {"entity_id": entity_id, **data}, blocking=True
    )


async def test_ten_percent_unless_told_otherwise(hass: HomeAssistant) -> None:
    """Test the default step, and a given one."""
    blind = FakeBlind("blind", 50)
    await _setup(hass, blind)

    await _step(hass, "increase_position", "cover.blind")
    await _step(hass, "decrease_position", "cover.blind", step=25)

    assert blind.told == [60, 35]


async def test_open_and_closed_are_the_limits(hass: HomeAssistant) -> None:
    """Test a step stops at fully open or closed, and one there does nothing."""
    almost = FakeBlind("almost", 95)
    shut = FakeBlind("shut", 0)
    await _setup(hass, almost, shut)

    await _step(hass, "increase_position", "cover.almost")
    await _step(hass, "decrease_position", "cover.shut")

    assert almost.told == [100]
    assert not shut.told


async def test_without_a_position_nothing_happens(hass: HomeAssistant) -> None:
    """Test a cover that has not reported a position is left alone."""
    unknown = FakeBlind("unknown", None)
    await _setup(hass, unknown)

    await _step(hass, "increase_position", "cover.unknown")

    assert not unknown.told


async def test_a_cover_without_positions_refuses(hass: HomeAssistant) -> None:
    """Test a cover that only opens and closes says so."""
    await _setup(hass, FakeGarageDoor("garage", 0))

    with pytest.raises(ServiceNotSupported):
        await _step(hass, "increase_position", "cover.garage")


async def test_one_at_a_time_platforms_are_not_held_up(hass: HomeAssistant) -> None:
    """Test a platform that does one call at a time still gets the step."""
    blind = FakeBlind("blind", 50)
    await _setup(hass, blind, parallel_updates=1)

    async with asyncio.timeout(5):
        await _step(hass, "increase_position", "cover.blind")

    assert blind.told == [60]


async def test_a_step_with_a_fraction_is_refused(hass: HomeAssistant) -> None:
    """Test 5.9 is refused, rather than quietly taken as 5."""
    await _setup(hass, FakeBlind("blind", 50))

    with pytest.raises(vol.Invalid):
        await _step(hass, "increase_position", "cover.blind", step=5.9)


async def test_tilt_steps_ten_percent_unless_told_otherwise(
    hass: HomeAssistant,
) -> None:
    """Test the slats step by the default, and by a given step."""
    blind = FakeVenetianBlind("blind", 50)
    await _setup(hass, blind)

    await _step(hass, "increase_tilt_position", "cover.blind")
    await _step(hass, "decrease_tilt_position", "cover.blind", step=25)

    assert blind.tilted == [60, 35]
    assert not blind.told, "it moved the blind instead of its slats"


async def test_tilt_stops_at_either_end(hass: HomeAssistant) -> None:
    """Test a step stops at 0 or 100, and one already there does nothing."""
    almost = FakeVenetianBlind("almost", 95)
    flat = FakeVenetianBlind("flat", 0)
    await _setup(hass, almost, flat)

    await _step(hass, "increase_tilt_position", "cover.almost")
    await _step(hass, "decrease_tilt_position", "cover.flat")

    assert almost.tilted == [100]
    assert not flat.tilted


async def test_without_a_tilt_nothing_happens(hass: HomeAssistant) -> None:
    """Test slats that have not reported a tilt are left alone."""
    unknown = FakeVenetianBlind("unknown", None)
    await _setup(hass, unknown)

    await _step(hass, "increase_tilt_position", "cover.unknown")

    assert not unknown.tilted


async def test_a_cover_without_tilt_refuses(hass: HomeAssistant) -> None:
    """Test a blind that moves but has no slats to turn says so."""
    await _setup(hass, FakeBlind("roller", 50))

    with pytest.raises(ServiceNotSupported):
        await _step(hass, "increase_tilt_position", "cover.roller")


async def test_tilt_on_one_at_a_time_platforms_is_not_held_up(
    hass: HomeAssistant,
) -> None:
    """Test a platform that does one call at a time still gets the tilt step."""
    blind = FakeVenetianBlind("blind", 50)
    await _setup(hass, blind, parallel_updates=1)

    async with asyncio.timeout(5):
        await _step(hass, "decrease_tilt_position", "cover.blind")

    assert blind.tilted == [40]


async def test_a_tilt_step_with_a_fraction_is_refused(hass: HomeAssistant) -> None:
    """Test 5.9 is refused, rather than quietly taken as 5."""
    await _setup(hass, FakeVenetianBlind("blind", 50))

    with pytest.raises(vol.Invalid):
        await _step(hass, "increase_tilt_position", "cover.blind", step=5.9)

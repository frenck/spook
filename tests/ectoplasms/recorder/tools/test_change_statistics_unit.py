"""Tests for the spook__change_statistics_unit tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from homeassistant.helpers.recorder import get_instance

from custom_components.spook.recorder_database.database import async_statistics_held
from custom_components.spook.recorder_database.statistics_fixing import (
    NOT_WHAT_WAS_SHOWN,
)
import pytest
from tests.ectoplasms.recorder.tools.conftest import HOURS, async_add_statistics

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

_NAME = "spook__change_statistics_unit"
_FEEDER = "sensor.bird_feeder"


@pytest.fixture
async def unit_changed(hass: HomeAssistant) -> str:
    """Return a statistic in a unit its sensor no longer reports.

    Units Home Assistant cannot convert, so its check reports the change.
    """
    await async_add_statistics(hass, _FEEDER, "seeds")
    hass.states.async_set(
        _FEEDER, "40", {"unit_of_measurement": "grains", "state_class": "measurement"}
    )
    return _FEEDER


async def test_the_preview_shows_the_old_and_the_new_unit(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, unit_changed: str
) -> None:
    """Test without confirm the change is shown, and nothing changes."""
    result = await call(_NAME, hass_admin_user, statistic_id=unit_changed)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_changed"
    assert data["from_unit"] == "seeds"
    assert data["to_unit"] == "grains"
    assert data["confirm"]
    assert data["statistics"][0]["hours"] == HOURS
    assert data["statistics"][0]["problems"][0]["kind"] == "units_changed"

    held = await async_statistics_held(hass, [unit_changed])
    assert held[unit_changed]["unit"] == "seeds"


async def test_a_confirmed_preview_changes_the_unit(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, unit_changed: str
) -> None:
    """Test the statistics take the sensor's unit, and keep their history."""
    result = await call(_NAME, hass_admin_user, statistic_id=unit_changed, confirm=True)

    assert not result.error
    assert result.data["action"] == "changed"

    held = await async_statistics_held(hass, [unit_changed])
    assert held[unit_changed]["unit"] == "grains"
    assert held[unit_changed]["hours"] == HOURS

    # Fixed, so a second go has nothing left to fix.
    again = await call(_NAME, hass_admin_user, statistic_id=unit_changed)
    assert again.error
    assert "finds no problem" in again.data["error"]


async def test_a_token_of_another_preview_changes_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, unit_changed: str
) -> None:
    """Test a confirm token that is not of this preview is refused."""
    result = await call(_NAME, hass_admin_user, statistic_id=unit_changed, confirm="x")

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    held = await async_statistics_held(hass, [unit_changed])
    assert held[unit_changed]["unit"] == "seeds"


async def test_a_sensor_that_changed_its_unit_again_changes_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, unit_changed: str
) -> None:
    """Test a unit that changed again since the preview is not the one shown."""
    preview = await call(_NAME, hass_admin_user, statistic_id=unit_changed)

    hass.states.async_set(
        unit_changed,
        "40",
        {"unit_of_measurement": "kernels", "state_class": "measurement"},
    )
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=unit_changed,
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN


async def test_a_statistic_with_another_problem_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a statistic without its sensor gets pointed at clearing instead."""
    await async_add_statistics(hass, "sensor.old_meter", "kWh")

    result = await call(_NAME, hass_admin_user, statistic_id="sensor.old_meter")

    assert result.error
    assert "no_state" in result.data["error"]
    assert "spook__clear_statistics" in result.data["error"]


async def test_a_problem_clearing_does_not_fix_is_not_pointed_at_clearing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a sensor excluded from recording is not sent to clearing.

    It has no statistics to clear: recording it again is the fix.
    """
    hass.states.async_set(
        _FEEDER, "40", {"unit_of_measurement": "grains", "state_class": "measurement"}
    )

    with patch.object(
        get_instance(hass),
        "entity_filter",
        lambda recorded: recorded != _FEEDER,
    ):
        result = await call(_NAME, hass_admin_user, statistic_id=_FEEDER)

    assert result.error
    assert "entity_not_recorded" in result.data["error"]
    assert "spook__clear_statistics" not in result.data["error"]


async def test_someone_who_is_not_an_administrator_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_read_only_user: MockUser,
    unit_changed: str,
) -> None:
    """Test only an administrator changes the unit."""
    for user in (hass_read_only_user, None):
        result = await call(_NAME, user, statistic_id=unit_changed, confirm=True)

        assert result.error
    held = await async_statistics_held(hass, [unit_changed])
    assert held[unit_changed]["unit"] == "seeds"

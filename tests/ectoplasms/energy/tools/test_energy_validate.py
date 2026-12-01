"""Tests for the spook__energy_validate tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.components.energy.validate import (
    EnergyPreferencesValidation,
    ValidationIssues,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.energy.tools import energy_validate
import pytest
from tests.ectoplasms.energy.tools.conftest import ENERGY, set_sensor

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__energy_validate"


async def test_energy_validate(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test each item with its issues, the way the energy settings show them.

    The database of a test has no statistics, so every meter is new to it.
    A fridge that is gone is reported as it is on the settings page, with
    the fridge and not with the device next to it.
    """
    await energy.async_update(
        {
            "device_consumption": [
                *(energy.data or {})["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy", "name": "Desk"},
            ]
        }
    )
    hass.states.async_remove("sensor.fridge_energy")

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["checked"] == 3  # noqa: PLR2004
    assert result.data["total"] == 3  # noqa: PLR2004
    grid, fridge, desk = result.data["with_issues"]

    assert grid["part"] == "energy_sources"
    assert grid["kind"] == "grid"
    assert grid["statistics"] == ["sensor.grid_import", "sensor.grid_power"]
    (no_statistics,) = grid["issues"]
    assert no_statistics["type"] == "statistics_not_defined"
    assert no_statistics["title"] == "Statistics not defined"
    assert "up to 5 minutes" in no_statistics["description"]
    assert no_statistics["goes_away_by_itself"] is True
    assert no_statistics["entities"] == [
        {"entity_id": "sensor.grid_import", "detail": None},
        {"entity_id": "sensor.grid_power", "detail": None},
    ]

    assert fridge["part"] == "device_consumption"
    assert fridge["kind"] == "device"
    assert fridge["name"] == "Fridge"
    gone = next(
        issue for issue in fridge["issues"] if issue["type"] == "entity_not_defined"
    )
    assert gone["title"] == "Entity not defined"
    assert gone["goes_away_by_itself"] is False
    assert gone["entities"] == [{"entity_id": "sensor.fridge_energy", "detail": None}]

    assert desk["name"] == "Desk"
    assert desk["statistics"] == ["sensor.smart_plug_energy"]
    assert [issue["type"] for issue in desk["issues"]] == ["statistics_not_defined"]


@pytest.mark.usefixtures("energy")
async def test_limit(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the list is cut to the limit, and says how many there are."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["total"] == 2  # noqa: PLR2004
    assert len(result.data["with_issues"]) == 1


@pytest.mark.usefixtures("recorder_mock", "sensors")
async def test_nothing_on_the_dashboard(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an energy dashboard that was never set up says so."""
    assert await async_setup_component(hass, "energy", {})

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["checked"] == 0
    assert result.data["with_issues"] == []
    assert "spook__energy_gaps" in result.data["note"]


async def test_not_while_migrating(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the recorder is not asked while it upgrades its database."""
    _ = energy
    monkeypatch.setattr(
        energy_validate, "async_migration_in_progress", lambda _hass: True
    )

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "upgrading its database" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_validate_without_a_user(call: CallTool) -> None:
    """Test reading needs no user, as other read-only tools."""
    result = await call(_NAME, None)

    assert not result.error


@pytest.mark.usefixtures("energy")
async def test_validate_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is told no."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]


async def test_a_check_the_recorder_does_not_answer_in_time(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the tool stops waiting for a slow recorder, and says so."""
    _ = energy
    held = asyncio.Event()
    asked = 0

    async def _async_validate(_hass: HomeAssistant) -> None:
        nonlocal asked
        asked += 1
        await held.wait()

    monkeypatch.setattr(energy_validate, "async_validate", _async_validate)
    monkeypatch.setattr(energy_validate, "RECORDER_ANSWERS_WITHIN", 0.01)

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "did not answer in time" in result.data["error"]

    # Asked again while the first is still running: it waits for that one,
    # rather than asking the recorder once more.
    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert asked == 1

    held.set()
    await hass.async_block_till_done()


async def test_a_value_that_is_not_a_number_goes_away_by_itself(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the issues the add tools take as passing are told so here too."""
    _ = energy
    set_sensor(hass, "fridge_energy", "abc", "kWh", ENERGY)

    result = await call(_NAME, hass_admin_user)

    issues = {
        issue["type"]: issue["goes_away_by_itself"]
        for item in result.data["with_issues"]
        for issue in item["issues"]
    }
    assert issues["entity_state_non_numeric"] is True


async def test_a_check_waited_for_is_about_the_settings_it_checked(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a check that started before the settings changed is told as that.

    A call can wait for a check an earlier call gave up on. Its answer is
    about the settings that check read, not the ones there are now.
    """
    held = asyncio.Event()

    async def _async_validate(_hass: HomeAssistant) -> EnergyPreferencesValidation:
        read = dict(energy.data or {})
        await held.wait()
        return EnergyPreferencesValidation(
            energy_sources=[ValidationIssues() for _ in read["energy_sources"]],
            device_consumption=[ValidationIssues() for _ in read["device_consumption"]],
            device_consumption_water=[],
        )

    monkeypatch.setattr(energy_validate, "async_validate", _async_validate)
    monkeypatch.setattr(energy_validate, "RECORDER_ANSWERS_WITHIN", 0.01)
    result = await call(_NAME, hass_admin_user)
    assert result.error

    await energy.async_update(
        {
            "device_consumption": [
                *(energy.data or {})["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        }
    )
    monkeypatch.setattr(energy_validate, "RECORDER_ANSWERS_WITHIN", 5)
    hass.loop.call_soon(held.set)

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    # The grid and the fridge: what was there when the check started.
    assert result.data["checked"] == 2  # noqa: PLR2004

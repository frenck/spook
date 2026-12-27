"""Tests for the spook__energy_validate tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.energy.validate import (
    EnergyPreferencesValidation,
    ValidationIssues,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.energy_dashboard import findings as energy_findings
from custom_components.spook.ectoplasms.energy.tools import energy_validate
import pytest
from tests.ectoplasms.energy.tools.conftest import (
    ENERGY,
    add_powercalc_energy,
    set_sensor,
)
from tests.energy_settings_helpers import (
    async_save_energy,
    energy_lists,
    validation_of,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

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
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy", "name": "Desk"},
            ]
        },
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

    monkeypatch.setattr(energy_findings, "async_validate", _async_validate)
    monkeypatch.setattr(energy_findings, "RECORDER_ANSWERS_WITHIN", 0.01)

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
    """Test a check waited for pairs its results with the settings it checked.

    A call can wait for a check an earlier call gave up on. The settings
    changed while it ran, so it is run again, and the answer is about the
    settings as they are, each result with its own item.
    """
    held = asyncio.Event()

    async def _async_validate(_hass: HomeAssistant) -> EnergyPreferencesValidation:
        read = validation_of(energy, lambda _item: ValidationIssues())
        await held.wait()
        return read

    monkeypatch.setattr(energy_findings, "async_validate", _async_validate)
    monkeypatch.setattr(energy_findings, "RECORDER_ANSWERS_WITHIN", 0.01)
    result = await call(_NAME, hass_admin_user)
    assert result.error

    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )
    monkeypatch.setattr(energy_findings, "RECORDER_ANSWERS_WITHIN", 5)
    hass.loop.call_soon(held.set)

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    # The grid, the fridge and the smart plug: the settings as saved.
    assert result.data["checked"] == 3  # noqa: PLR2004


async def test_settings_that_change_during_the_check_are_checked_again(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test settings saved while the check runs are checked again.

    The check reads the settings itself, a moment after the tool does. Saved
    in between, the results would be about other settings than the tool's.
    """
    real_validate = energy_findings.async_validate
    runs = 0

    async def _async_validate(hass: HomeAssistant) -> EnergyPreferencesValidation:
        nonlocal runs
        runs += 1
        if runs == 1:
            await async_save_energy(
                energy,
                {
                    "device_consumption": [
                        *energy_lists(energy)["device_consumption"],
                        {"stat_consumption": "sensor.smart_plug_energy"},
                    ]
                },
            )
        return await real_validate(hass)

    monkeypatch.setattr(energy_findings, "async_validate", _async_validate)

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert runs == 2  # noqa: PLR2004
    # The grid, the fridge and the smart plug: the settings as saved.
    assert result.data["checked"] == 3  # noqa: PLR2004


def _on_device(
    hass: HomeAssistant, device_name: str, *sensors: tuple[str, str, dict[str, Any]]
) -> None:
    """Put sensors on a device of their own: object ID, unit and attributes."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", device_name)},
        name=device_name,
    )
    for object_id, unit, attributes in sensors:
        er.async_get(hass).async_get_or_create(
            "sensor",
            "test",
            object_id,
            suggested_object_id=object_id,
            config_entry=entry,
            device_id=device.id,
        )
        set_sensor(hass, object_id, "1", unit, attributes)


def _findings(result: ToolResult, kind: str) -> list[dict[str, Any]]:
    """Return the findings of one kind."""
    return [finding for finding in result.data["findings"] if finding["kind"] == kind]


_SOC = {"device_class": "battery", "state_class": "measurement"}


async def test_a_battery_with_the_charge_of_another(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a battery that shows the state of charge of another battery.

    Battery 2 uses the state of charge of battery 1. Each sensor passes Home
    Assistant's check, the pair does not.
    """
    for number in (1, 2):
        _on_device(
            hass,
            f"Battery {number}",
            (f"battery_{number}_in", "kWh", ENERGY),
            (f"battery_{number}_out", "kWh", ENERGY),
            (f"battery_{number}_charge", "%", _SOC),
        )
    await async_save_energy(
        energy,
        {
            "energy_sources": [
                *energy_lists(energy)["energy_sources"],
                {
                    "type": "battery",
                    "stat_energy_from": "sensor.battery_1_out",
                    "stat_energy_to": "sensor.battery_1_in",
                    "stat_soc": "sensor.battery_1_charge",
                },
                {
                    "type": "battery",
                    "stat_energy_from": "sensor.battery_2_out",
                    "stat_energy_to": "sensor.battery_2_in",
                    "stat_soc": "sensor.battery_1_charge",
                },
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    (finding,) = _findings(result, "battery_sensor_of_another_device")
    assert finding["entity_id"] == "sensor.battery_1_charge"
    assert finding["part"] == "battery"
    assert finding["others"] == ["sensor.battery_2_in", "sensor.battery_2_out"]
    assert "state of charge" in finding["why"]
    assert "Battery 1" in finding["why"]
    assert "Battery 2" in finding["why"]


async def test_solar_counted_as_a_device(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the energy of an inverter that is a solar source, on as a device."""
    _on_device(
        hass,
        "Inverter",
        ("inverter_yield", "kWh", ENERGY),
        ("inverter_today", "kWh", ENERGY),
    )
    await async_save_energy(
        energy,
        {
            "energy_sources": [
                *energy_lists(energy)["energy_sources"],
                {"type": "solar", "stat_energy_from": "sensor.inverter_yield"},
            ],
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.inverter_today"},
            ],
        },
    )

    result = await call(_NAME, hass_admin_user)

    (finding,) = _findings(result, "production_counted_as_consumption")
    assert finding["entity_id"] == "sensor.inverter_today"
    assert finding["others"] == ["sensor.inverter_yield"]


async def test_names_on_the_dashboard(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test devices with the same name, and a device without one.

    The fridge is 'Fridge', and so is the smart plug, by its sensor's name.
    The dishwasher's sensor has no name, so the dashboard shows its ID.
    """
    set_sensor(
        hass, "smart_plug_energy", "3", "kWh", {**ENERGY, "friendly_name": "fridge"}
    )
    hass.states.async_set(
        "sensor.dishwasher_energy",
        "1",
        {**ENERGY, "unit_of_measurement": "kWh"},
    )
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
                {"stat_consumption": "sensor.dishwasher_energy"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    duplicates = _findings(result, "duplicate_name")
    assert {finding["entity_id"]: finding["others"] for finding in duplicates} == {
        "sensor.fridge_energy": ["sensor.smart_plug_energy"],
        "sensor.smart_plug_energy": ["sensor.fridge_energy"],
    }
    (unnamed,) = _findings(result, "device_without_a_name")
    assert unnamed["entity_id"] == "sensor.dishwasher_energy"
    assert "entity ID" in unnamed["why"]


async def test_an_estimate_next_to_a_meter(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an estimate on the dashboard next to a meter of the same device."""
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy", "name": "Plug"},
                {"stat_consumption": estimate, "name": "Plug estimate"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    (finding,) = _findings(result, "estimate_next_to_meter")
    assert finding["entity_id"] == estimate
    assert "sensor.smart_plug_energy" in finding["why"]


async def test_nothing_off(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a dashboard that makes sense has no findings."""
    _ = energy

    result = await call(_NAME, hass_admin_user)

    assert result.data["findings_total"] == 0
    assert result.data["findings"] == []

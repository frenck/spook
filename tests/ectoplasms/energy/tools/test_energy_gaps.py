"""Tests for the spook__energy_gaps tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.recorder import get_instance
from homeassistant.helpers import entity_registry as er

import pytest
from tests.ectoplasms.energy.tools.conftest import (
    ENERGY,
    ENERGY_TOOLS,
    POWER,
    add_powercalc_energy,
    offered,
    set_sensor,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__energy_gaps"


def _ids(rows: list[dict[str, object]]) -> list[object]:
    """Return the entity IDs of the rows, in their order."""
    return [row["entity_id"] for row in rows]


@pytest.mark.usefixtures("recorder_mock")
def test_no_energy_integration_no_tools(hass: HomeAssistant) -> None:
    """Test no energy tool is handed out without the energy integration."""
    assert not offered(hass) & ENERGY_TOOLS


@pytest.mark.usefixtures("energy")
def test_energy_integration_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every energy tool is handed out once it is set up."""
    assert offered(hass) >= ENERGY_TOOLS


@pytest.mark.usefixtures("energy")
async def test_energy_gaps(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test what could be on the dashboard, by name, with device and area.

    Not what is on it in any way: the grid's meter and power sensor, and the
    fridge. Not a power sensor in a unit that makes no energy unit either.
    """
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["power_sensors_total"] == 3  # noqa: PLR2004
    assert result.data["power_sensors"] == [
        {
            "entity_id": "sensor.dishwasher_power",
            "name": "Dishwasher power",
            "device": "Dishwasher",
            "area": "Kitchen",
            "unit": "kW",
            "energy_sensors_on_device": [],
        },
        {
            "entity_id": "sensor.smart_plug_power",
            "name": "Smart plug power",
            "device": "Smart plug",
            "area": "Office",
            "unit": "W",
            "energy_sensors_on_device": ["sensor.smart_plug_energy"],
        },
        {
            "entity_id": "sensor.washing_machine_power",
            "name": "Washing machine power",
            "device": "Washing machine",
            "area": "Laundry",
            "unit": "W",
            "energy_sensors_on_device": [],
        },
    ]
    assert result.data["energy_sensors_total"] == 2  # noqa: PLR2004
    assert result.data["energy_sensors"] == [
        {
            "entity_id": "sensor.smart_plug_energy",
            "name": "Smart plug energy",
            "device": "Smart plug",
            "area": "Office",
            "made_from": None,
            "estimate": False,
        },
        {
            "entity_id": "sensor.solar_production",
            "name": "Solar production",
            "device": None,
            "area": None,
            "made_from": None,
            "estimate": False,
        },
    ]


@pytest.mark.usefixtures("energy")
async def test_a_power_sensor_with_an_energy_sensor_is_no_gap(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a power sensor an energy sensor is made from moves to the other list."""
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )

    result = await call(_NAME, hass_admin_user)

    assert "sensor.washing_machine_power" not in _ids(result.data["power_sensors"])
    (row,) = (
        row
        for row in result.data["energy_sensors"]
        if row["entity_id"] == made.data["entity_id"]
    )
    assert row["made_from"] == "sensor.washing_machine_power"
    assert row["device"] == "Washing machine"


async def test_an_energy_sensor_on_the_dashboard_is_no_gap(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a sensor that went on the dashboard is no longer listed."""
    await energy.async_update(
        {
            "device_consumption": [
                *(energy.data or {})["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        }
    )

    result = await call(_NAME, hass_admin_user)

    assert _ids(result.data["energy_sensors"]) == ["sensor.solar_production"]


@pytest.mark.usefixtures("energy")
async def test_what_the_dashboard_would_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test energy sensors the dashboard would refuse are not offered."""
    # Measured without a last reset, and in a unit that is no energy.
    set_sensor(
        hass, "smart_plug_energy", "3", "kWh", {**ENERGY, "state_class": "measurement"}
    )
    set_sensor(hass, "solar_production", "3", "W", ENERGY)
    set_sensor(hass, "attic_energy", "3", "kWh", ENERGY)
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.attic_energy"
    )

    result = await call(_NAME, hass_admin_user)

    assert result.data["energy_sensors_total"] == 0


@pytest.mark.usefixtures("energy")
async def test_the_dashboards_own_power_sensors_are_no_gap(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the power sensors the energy dashboard made itself are left out."""
    er.async_get(hass).async_get_or_create(
        "sensor", "energy", "grid_power_inverted", suggested_object_id="inverted"
    )
    set_sensor(hass, "inverted", "-800", "W", POWER)

    result = await call(_NAME, hass_admin_user)

    assert "sensor.inverted" not in _ids(result.data["power_sensors"])


@pytest.mark.usefixtures("energy")
async def test_limit(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test each list is cut to the limit, and says how many there are."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["power_sensors_total"] == 3  # noqa: PLR2004
    assert _ids(result.data["power_sensors"]) == ["sensor.dishwasher_power"]
    assert result.data["energy_sensors_total"] == 2  # noqa: PLR2004
    assert len(result.data["energy_sensors"]) == 1


@pytest.mark.usefixtures("energy")
async def test_gaps_without_a_user(call: CallTool) -> None:
    """Test reading needs no user, as other read-only tools."""
    result = await call(_NAME, None)

    assert not result.error


@pytest.mark.usefixtures("energy")
async def test_gaps_are_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is told no."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_an_estimate_says_what_measures_its_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an estimate of PowerCalc says so, with the meters of its device.

    Not the estimate itself, and no other PowerCalc sensor: energy from a
    real power sensor or a group is neither an estimate nor a meter.
    """
    plug_estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    real_power = add_powercalc_energy(
        hass, "smart_plug_real_power", "Smart plug", "real_power"
    )
    group = add_powercalc_energy(hass, "smart_plug_group", "Smart plug", "group")
    washer_estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")

    result = await call(_NAME, hass_admin_user)
    rows = {row["entity_id"]: row for row in result.data["energy_sensors"]}

    assert rows[plug_estimate]["estimate"] is True
    assert rows[plug_estimate]["measured_on_device"] == ["sensor.smart_plug_energy"]
    assert rows[washer_estimate]["estimate"] is True
    assert rows[washer_estimate]["measured_on_device"] == []
    assert rows["sensor.smart_plug_energy"]["estimate"] is False
    assert rows[real_power]["estimate"] is False
    assert rows[group]["estimate"] is False
    assert "measured_on_device" not in rows["sensor.smart_plug_energy"]

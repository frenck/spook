"""Tests for the spook__add_to_energy tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import copy
from typing import TYPE_CHECKING

from homeassistant.components.energy.data import EnergyManager
from homeassistant.components.recorder import get_instance
from homeassistant.helpers import entity_registry as er

from custom_components.spook.energy_dashboard import core_format
from custom_components.spook.energy_dashboard import tools as energy_tools
from custom_components.spook.ectoplasms.energy.tools import add_to_energy

import pytest
from tests.ectoplasms.energy.tools.conftest import (
    ENERGY,
    PREFERENCES,
    add_powercalc_energy,
    before,
    set_sensor,
)
from tests.energy_settings_helpers import async_save_energy, energy_lists, hold_energy

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__add_to_energy"


async def test_add_a_device(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test an energy sensor goes on as a device, after what was there."""
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error, result.data
    assert result.data["action"] == "added"
    assert result.data["changed"] is True
    assert result.data["as"] == "device"
    assert result.data["power_entity_id"] is None
    assert "fills in over the next hours" in result.data["note"]
    # No statistics yet in a database made for the test.
    assert any("no statistics" in warning for warning in result.data["warnings"])

    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == [
        *preferences["device_consumption"],
        {"stat_consumption": "sensor.smart_plug_energy"},
    ]
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]
    assert energy_lists(energy)["device_consumption_water"] == []


async def test_add_with_a_name(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test the name the dashboard shows can be given."""
    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.smart_plug_energy", name="Desk"
    )

    assert not result.error, result.data
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-1] == {
        "stat_consumption": "sensor.smart_plug_energy",
        "name": "Desk",
    }


async def test_add_a_made_sensor_with_its_power(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an energy sensor made from a power sensor brings its power along.

    Made seconds ago, it has no value yet. It goes on all the same, and the
    answer says why the energy settings warn about it for now.
    """
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )
    entity_id = made.data["entity_id"]
    assert hass.states.get(entity_id).state == "unknown"  # type: ignore[union-attr]

    result = await call(_NAME, hass_admin_user, entity_id=entity_id)

    assert not result.error, result.data
    assert result.data["power_entity_id"] == "sensor.washing_machine_power"
    assert any("no value yet" in warning for warning in result.data["warnings"])
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-1] == {
        "stat_consumption": entity_id,
        "stat_rate": "sensor.washing_machine_power",
    }


@pytest.mark.parametrize(
    ("entity_id", "place", "item"),
    [
        (
            "sensor.solar_production",
            "solar",
            {
                "type": "solar",
                "stat_energy_from": "sensor.solar_production",
                "config_entry_solar_forecast": None,
            },
        ),
        (
            "sensor.gas_meter",
            "gas",
            {
                "type": "gas",
                "stat_energy_from": "sensor.gas_meter",
                "stat_cost": None,
                "entity_energy_price": None,
                "number_energy_price": None,
            },
        ),
        (
            "sensor.water_meter",
            "water",
            {
                "type": "water",
                "stat_energy_from": "sensor.water_meter",
                "stat_cost": None,
                "entity_energy_price": None,
                "number_energy_price": None,
            },
        ),
    ],
)
async def test_add_a_source(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    entity_id: str,
    place: str,
    item: dict[str, object],
) -> None:
    """Test a single meter goes on as a source, after the grid connection."""
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id=entity_id, **{"as": place})

    assert not result.error, result.data
    assert result.data["as"] == place
    assert energy.data is not None
    assert energy_lists(energy)["energy_sources"] == [
        *preferences["energy_sources"],
        item,
    ]
    assert (
        energy_lists(energy)["device_consumption"] == preferences["device_consumption"]
    )


@pytest.mark.parametrize(
    ("place", "key", "attributes", "unit"),
    [
        (
            "water_device",
            "device_consumption_water",
            {**ENERGY, "device_class": "water"},
            "L",
        ),
        (
            "gas_device",
            "device_consumption_gas",
            {**ENERGY, "device_class": "gas"},
            "m³",
        ),
        # A gas device takes energy too, like a boiler metered in kWh.
        ("gas_device", "device_consumption_gas", ENERGY, "kWh"),
    ],
)
async def test_add_a_water_or_gas_device(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    place: str,
    key: str,
    attributes: dict[str, object],
    unit: str,
) -> None:
    """Test the meter of one appliance goes on its own list, part of another."""
    set_sensor(hass, "shower_meter", "12", unit, attributes)
    set_sensor(hass, "bathroom_meter", "40", unit, attributes)
    preferences = before(energy)

    parent = await call(
        _NAME, hass_admin_user, entity_id="sensor.bathroom_meter", **{"as": place}
    )
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="sensor.shower_meter",
        name="Shower",
        included_in="sensor.bathroom_meter",
        **{"as": place},
    )

    assert not parent.error, parent.data
    assert not result.error, result.data
    assert result.data["as"] == place
    assert result.data["included_in"] == "sensor.bathroom_meter"
    assert energy.data is not None
    assert energy_lists(energy)[key] == [
        {"stat_consumption": "sensor.bathroom_meter"},
        {
            "stat_consumption": "sensor.shower_meter",
            "name": "Shower",
            "included_in_stat": "sensor.bathroom_meter",
        },
    ]
    assert (
        energy_lists(energy)["device_consumption"] == preferences["device_consumption"]
    )
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]


@pytest.mark.parametrize(
    ("place", "key", "attributes", "unit"),
    [
        (
            "water_device",
            "device_consumption_water",
            {**ENERGY, "device_class": "water"},
            "L",
        ),
        (
            "gas_device",
            "device_consumption_gas",
            {**ENERGY, "device_class": "gas"},
            "m³",
        ),
    ],
)
async def test_remove_a_water_or_gas_device(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    place: str,
    key: str,
    attributes: dict[str, object],
    unit: str,
) -> None:
    """Test a water or gas device comes off again, and what was part of it stays.

    The shower stays on, and no longer says it is part of the bathroom.
    """
    set_sensor(hass, "shower_meter", "12", unit, attributes)
    set_sensor(hass, "bathroom_meter", "40", unit, attributes)
    await call(
        _NAME, hass_admin_user, entity_id="sensor.bathroom_meter", **{"as": place}
    )
    await call(
        _NAME,
        hass_admin_user,
        entity_id="sensor.shower_meter",
        included_in="sensor.bathroom_meter",
        **{"as": place},
    )
    preferences = before(energy)

    result = await call(
        "spook__remove_energy_device",
        hass_admin_user,
        entity_id="sensor.bathroom_meter",
    )

    assert not result.error, result.data
    assert result.data["action"] == "removed"
    assert result.data["no_longer_part_of"] == ["sensor.shower_meter"]
    assert energy.data is not None
    assert energy_lists(energy)[key] == [{"stat_consumption": "sensor.shower_meter"}]
    assert (
        energy_lists(energy)["device_consumption"] == preferences["device_consumption"]
    )
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]


@pytest.mark.skipif(
    core_format.BY_RESOURCE, reason="Home Assistant keeps the settings by resource"
)
async def test_no_gas_devices_before_home_assistant_has_them(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a gas device is refused on Home Assistant 2026.11.

    Its energy manager knows no list of gas devices, and drops one it is
    handed without a word: the tool would say added for nothing.
    """
    set_sensor(hass, "shower_meter", "12", "m³", {**ENERGY, "device_class": "gas"})
    monkeypatch.setattr(
        EnergyManager,
        "default_preferences",
        staticmethod(
            lambda: {
                "energy_sources": [],
                "device_consumption": [],
                "device_consumption_water": [],
            }
        ),
    )
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="sensor.shower_meter",
        **{"as": "gas_device"},
    )

    assert result.error
    assert "came with Home Assistant 2026.12" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_a_water_device_takes_no_energy(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a water device takes water, the way the dashboard's own check says."""
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="sensor.smart_plug_energy",
        **{"as": "water_device"},
    )

    assert result.error
    assert "device class water" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_a_name_on_the_dashboard_already_gets_its_area(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a sensor named like a device on the dashboard gets its area along.

    The fridge is on it as 'Fridge'. A second sensor called 'Fridge', in the
    office, shows as 'Fridge (Office)'. A third one there is said to clash.
    """
    set_sensor(
        hass, "smart_plug_energy", "3.2", "kWh", {**ENERGY, "friendly_name": "fridge"}
    )

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error, result.data
    assert result.data["name"] == "fridge (Office)"
    assert not any("Ask the person" in warning for warning in result.data["warnings"])
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-1] == {
        "stat_consumption": "sensor.smart_plug_energy",
        "name": "fridge (Office)",
    }

    plug = er.async_get(hass).async_get("sensor.smart_plug_energy")
    assert plug is not None
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "office_fridge_energy",
        suggested_object_id="office_fridge_energy",
        device_id=plug.device_id,
    )
    set_sensor(
        hass, "office_fridge_energy", "1", "kWh", {**ENERGY, "friendly_name": "Fridge"}
    )

    result = await call(_NAME, hass_admin_user, entity_id="sensor.office_fridge_energy")

    assert not result.error, result.data
    assert result.data["name"] == "Fridge"
    assert any(
        "Ask the person for a name" in warning for warning in result.data["warnings"]
    )
    assert energy_lists(energy)["device_consumption"][-1] == {
        "stat_consumption": "sensor.office_fridge_energy"
    }


async def test_twice_adds_once(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a sensor on the dashboard already is said to be, and not added again."""
    await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error
    assert result.data["action"] == "already_on_dashboard"
    assert result.data["changed"] is False
    assert energy_lists(energy) == preferences


async def test_on_the_dashboard_elsewhere(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a meter of the grid is not counted again as a device."""
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.grid_import")

    assert result.error
    assert "part of a grid connection" in result.data["error"]
    assert "count the same energy twice" in result.data["error"]
    assert energy_lists(energy) == preferences


@pytest.mark.parametrize(
    ("entity_id", "place", "message"),
    [
        ("not an entity", "device", "is not an entity ID"),
        ("light.kitchen", "device", "is a light entity"),
        ("sensor.nothing_here", "device", "There is no sensor"),
        ("sensor.washing_machine_power", "device", "spook__create_energy_sensor"),
        ("sensor.living_room_temperature", "device", "device class none"),
        ("sensor.gas_meter", "device", "has device class gas"),
        ("sensor.solar_production", "water", "takes a sensor with device class water"),
    ],
)
async def test_refusals(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    entity_id: str,
    place: str,
    message: str,
) -> None:
    """Test what does not fit is refused, and the dashboard is left alone."""
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id=entity_id, **{"as": place})

    assert result.error
    assert message in result.data["error"]
    assert energy_lists(energy) == preferences


@pytest.mark.parametrize(
    ("attributes", "unit", "message"),
    [
        (
            {**ENERGY, "state_class": "measurement"},
            "kWh",
            "measurement without a last reset",
        ),
        ({"device_class": "energy"}, "kWh", "its state class is not set"),
        (ENERGY, "W", "its unit W is not one"),
    ],
)
async def test_the_dashboards_own_check(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    attributes: dict[str, str],
    unit: str,
    message: str,
) -> None:
    """Test what the energy dashboard would complain about is refused up front."""
    set_sensor(hass, "smart_plug_energy", "3.2", unit, attributes)
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert result.error
    assert "does not take sensor.smart_plug_energy" in result.data["error"]
    assert message in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_not_recorded(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a sensor the recorder leaves out is refused, with what to do."""
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.smart_plug_energy"
    )
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert result.error
    assert "recorder's exclude" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_unavailable(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a sensor that is unavailable is not judged, and not added."""
    hass.states.async_set("sensor.smart_plug_energy", "unavailable")
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert result.error
    assert "unavailable right now" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_home_assistant_refuses(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test settings Home Assistant does not take are not saved at all.

    Its own save checks the whole list, so a list that was broken before
    is told, rather than written back broken with one more on it.
    """
    broken = copy.deepcopy(PREFERENCES)
    home = {"type": "home", "stat_energy_to": "sensor.grid_import"}
    broken["energy_sources"] = [*broken["energy_sources"], home, home]
    hold_energy(energy, broken)
    preferences = before(energy)

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.solar_production", **{"as": "solar"}
    )

    assert result.error
    assert "nothing was saved" in result.data["error"]
    assert "Only one home source" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_add_is_for_administrators(
    hass_read_only_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a user who is not an administrator adds nothing."""
    preferences = before(energy)

    result = await call(
        _NAME, hass_read_only_user, entity_id="sensor.smart_plug_energy"
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_add_needs_a_user(energy: EnergyManager, call: CallTool) -> None:
    """Test a request without a user adds nothing."""
    preferences = before(energy)

    result = await call(_NAME, None, entity_id="sensor.smart_plug_energy")

    assert result.error
    assert "no user" in result.data["error"]
    assert energy_lists(energy) == preferences


async def test_energy_made_from_a_power_sensor_counted_already(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an energy sensor whose power is counted on the dashboard is refused.

    The grid's power sensor is on the dashboard, next to the grid's meter.
    An energy sensor made from it, by hand, would count that energy again.
    """
    grid_power = hass.states.get("sensor.grid_power")
    assert grid_power is not None
    made = await energy_tools.async_make_integral(hass, grid_power, "Grid energy")
    assert isinstance(made, str)
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id=made)

    assert result.error
    assert "sensor.grid_power" in result.data["error"]
    assert "twice" in result.data["error"]
    assert before(energy) == preferences


async def test_a_meter_put_on_by_another_request_meanwhile(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test a meter that went on the dashboard after the check is not saved twice.

    The check awaits the recorder, and a request close by can add the same
    meter in between. What counts is the list at the moment of saving.
    """
    preferences = before(energy)

    refusal = await energy_tools.async_add(
        hass,
        "device",
        [energy_tools.new_item("sensor.fridge_energy", "device", None)],
    )

    assert refusal is not None
    assert "sensor.fridge_energy" in refusal
    assert before(energy) == preferences


async def test_an_energy_sensor_without_a_value_and_the_wrong_unit(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test what the dashboard's check skips without a value is checked here.

    It stops at a meter that has no number yet, and would take it on, wrong
    unit and all.
    """
    set_sensor(hass, "smart_plug_energy", "unknown", "°C", ENERGY)
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert result.error
    assert "°C" in result.data["error"]
    assert before(energy) == preferences


async def test_a_second_energy_sensor_of_the_same_power_sensor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a second energy sensor of a power sensor on the dashboard is refused."""
    washer = hass.states.get("sensor.washing_machine_power")
    assert washer is not None
    first = await energy_tools.async_make_integral(hass, washer, "Washer one")
    # A second one, the way the helper dialog makes it: no tool makes two.
    # pylint: disable-next=protected-access
    second = await energy_tools._async_run_integral_flow(  # noqa: SLF001
        hass, washer, "Washer two"
    )
    assert isinstance(first, str)
    assert isinstance(second, str)
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": first},
            ]
        },
    )
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id=second)

    assert result.error
    assert first in result.data["error"]
    assert before(energy) == preferences


async def test_a_power_sensor_put_on_by_another_request_meanwhile(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test a power sensor counted by another request meanwhile is not saved again."""
    preferences = before(energy)

    refusal = await energy_tools.async_add(
        hass,
        "device",
        [
            energy_tools.new_item(
                "sensor.washing_machine_energy", "device", None, "sensor.grid_power"
            )
        ],
    )

    assert refusal is not None
    assert "sensor.grid_power" in refusal
    assert before(energy) == preferences


async def test_a_second_energy_sensor_of_a_power_sensor_put_on_meanwhile(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test energy put on by another request meanwhile is not counted twice.

    Two energy sensors of one power sensor, each added as solar production
    by a request of its own. A source carries no power sensor, so the meter
    is what is looked at, at the moment of saving.
    """
    washer = hass.states.get("sensor.washing_machine_power")
    assert washer is not None
    first = await energy_tools.async_make_integral(hass, washer, "Washer one")
    # A second one, the way the helper dialog makes it: no tool makes two.
    # pylint: disable-next=protected-access
    second = await energy_tools._async_run_integral_flow(  # noqa: SLF001
        hass, washer, "Washer two"
    )
    assert isinstance(first, str)
    assert isinstance(second, str)

    assert (
        await energy_tools.async_add(
            hass, "solar", [energy_tools.new_item(first, "solar", None)]
        )
        is None
    )
    preferences = before(energy)

    refusal = await energy_tools.async_add(
        hass, "solar", [energy_tools.new_item(second, "solar", None)]
    )

    assert refusal is not None
    assert first in refusal
    assert before(energy) == preferences


@pytest.mark.parametrize("sensor_type", ["virtual_power", "daily_energy"])
async def test_an_estimate_next_to_a_meter_of_its_device_is_warned(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    sensor_type: str,
) -> None:
    """Test an estimate next to a meter of the same device is added, with a warning.

    Not refused: PowerCalc also estimates what a smart plug uses itself,
    which the plug's meter does not count.
    """
    estimate = add_powercalc_energy(
        hass, "smart_plug_estimate", "Smart plug", sensor_type
    )
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=estimate)

    assert not result.error, result.data
    assert result.data["action"] == "added"
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert f"{estimate} is an estimate by PowerCalc" in warning
    assert "sensor.smart_plug_energy is another meter of the same device" in warning
    assert f"keep PowerCalc's, {estimate}" in warning


async def test_a_meter_next_to_an_estimate_of_its_device_is_warned(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a meter added next to an estimate of the same device gets the warning."""
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": estimate},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error, result.data
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert f"{estimate} is on the energy dashboard already" in warning


@pytest.mark.usefixtures("energy")
async def test_an_estimate_without_a_meter_on_the_dashboard_is_not_warned(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an estimate is not warned about while the meter of its device is off it.

    And an estimate of a device that measures nothing, never.
    """
    plug_estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    washer_estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")

    for estimate in (plug_estimate, washer_estimate):
        result = await call(_NAME, hass_admin_user, entity_id=estimate)

        assert not result.error, result.data
        assert not any("PowerCalc" in warning for warning in result.data["warnings"])


@pytest.mark.usefixtures("energy")
async def test_a_meter_of_a_device_with_powercalc_names_powercalc(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a meter of a device with PowerCalc's energy is added, naming PowerCalc's.

    Said, not refused, and not swapped: the person asked for this one.
    """
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error, result.data
    assert result.data["entity_id"] == "sensor.smart_plug_energy"
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert f"{estimate}, and Spook picks PowerCalc" in warning
    assert "measur" not in warning


@pytest.mark.usefixtures("energy")
async def test_an_integral_of_powercalc_power_is_warned(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an integral of PowerCalc's power, added by name, names PowerCalc's energy.

    It counts the same energy as PowerCalc's own energy sensor.
    """
    estimate = add_powercalc_energy(
        hass, "washer_estimate", "Washing machine", power="washer_powercalc_power"
    )
    power = hass.states.get("sensor.washer_powercalc_power")
    assert power is not None
    integral = await energy_tools.async_make_integral(hass, power, "Washer energy")
    assert isinstance(integral, str)

    result = await call(_NAME, hass_admin_user, entity_id=integral)

    assert not result.error, result.data
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert estimate in warning
    assert "counts the same energy" in warning


@pytest.mark.parametrize("sensor_type", ["real_power", "group", None])
async def test_powercalc_that_is_no_estimate_is_not_warned(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    sensor_type: str | None,
) -> None:
    """Test PowerCalc energy that may measure is not called an estimate.

    Energy from a real power sensor, a group of other sensors, and one set
    up in YAML, of which PowerCalc keeps no config entry to tell.
    """
    powercalc = add_powercalc_energy(
        hass, "smart_plug_powercalc", "Smart plug", sensor_type
    )
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=powercalc)

    assert not result.error, result.data
    assert not any("PowerCalc" in warning for warning in result.data["warnings"])


async def test_an_integral_next_to_an_estimate_is_no_meter(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an integral helper is not called a meter next to an estimate.

    It works energy out from a power sensor, which may be an estimate too.
    Its device has PowerCalc's energy sensor, which is the one Spook picks.
    """
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": estimate},
            ]
        },
    )
    plug = hass.states.get("sensor.smart_plug_power")
    assert plug is not None
    integral = await energy_tools.async_make_integral(hass, plug, "Plug energy")
    assert isinstance(integral, str)

    result = await call(_NAME, hass_admin_user, entity_id=integral)

    assert not result.error, result.data
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert "another meter" not in warning
    assert f"{estimate}, and Spook picks PowerCalc over {integral}" in warning


async def test_a_utility_meter_next_to_an_estimate_is_no_meter(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a utility meter is not called a meter next to an estimate.

    It counts another sensor up per cycle, which may be the estimate itself,
    and joins that sensor's device. That device has PowerCalc's energy
    sensor, which is the one Spook picks.
    """
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": estimate},
            ]
        },
    )
    estimate_entry = er.async_get(hass).async_get(estimate)
    assert estimate_entry is not None
    daily = er.async_get(hass).async_get_or_create(
        "sensor",
        "utility_meter",
        "smart_plug_daily",
        suggested_object_id="smart_plug_daily",
        device_id=estimate_entry.device_id,
    )
    set_sensor(hass, "smart_plug_daily", "0.4", "kWh", ENERGY)

    result = await call(_NAME, hass_admin_user, entity_id=daily.entity_id)

    assert not result.error, result.data
    (warning,) = (
        warning for warning in result.data["warnings"] if "PowerCalc" in warning
    )
    assert "another meter" not in warning
    assert f"Spook picks PowerCalc over {daily.entity_id}" in warning


async def test_an_estimate_put_on_while_the_recorder_is_asked(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the warning reads the settings after the recorder answered.

    Another request puts the estimate on while the energy dashboard's own
    check waits for the recorder.
    """
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    check = add_to_energy.async_check

    async def _check_while_estimate_goes_on(
        hass: HomeAssistant, entity_ids: list[str], place: str
    ) -> dict[str, energy_tools.Checked]:
        checked = await check(hass, entity_ids, place)
        await async_save_energy(
            energy,
            {
                "device_consumption": [
                    *energy_lists(energy)["device_consumption"],
                    {"stat_consumption": estimate},
                ]
            },
        )
        return checked

    monkeypatch.setattr(add_to_energy, "async_check", _check_while_estimate_goes_on)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_energy")

    assert not result.error, result.data
    assert any(
        f"{estimate} is on the energy dashboard already" in warning
        for warning in result.data["warnings"]
    )

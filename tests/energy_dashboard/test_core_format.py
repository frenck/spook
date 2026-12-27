"""Tests for the energy settings in the one format Spook works with.

Home Assistant Core 2027.1 keeps the energy settings by resource. Spook reads
and saves them as lists, and a save writes people's real settings: whatever
the lists have no place for, and whatever Spook did not change, must come
back exactly as it was, in the same place.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.energy.validate import ValidationIssues
from homeassistant.setup import async_setup_component

from custom_components.spook.energy_dashboard import core_format
from custom_components.spook.energy_dashboard.preferences import (
    async_unknown_energy_entities,
    energy_preferences_without,
)
import pytest
from tests.energy_settings_helpers import async_save_energy, energy_lists, hold_energy

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


by_resource = pytest.mark.skipif(
    not core_format.BY_RESOURCE,
    reason="Home Assistant keeps the energy settings in a list for each",
)
in_lists = pytest.mark.skipif(
    core_format.BY_RESOURCE,
    reason="Home Assistant keeps the energy settings by resource",
)

# Energy settings the way Home Assistant 2027.1 holds them, with what only
# that can hold: heat, fixed costs by resource, and a source and a device of
# a resource no list of the older format has a place for. The devices of the
# resources are mixed, the way the new settings page can order them.
_BY_RESOURCE: dict[str, Any] = {
    "sources": [
        {
            "resource": "electricity",
            "type": "meter",
            "stat_energy_from": "sensor.grid_import",
            "stat_energy_to": "sensor.grid_export",
            "stat_cost": None,
            "entity_energy_price": "sensor.price",
            "number_energy_price": None,
            "stat_compensation": None,
            "entity_energy_price_export": None,
            "number_energy_price_export": 0.07,
            "stat_rate": "sensor.grid_power_inverted",
            "rate_config": {"stat_rate_inverted": "sensor.grid_power"},
            "name": "Grid",
        },
        {"resource": "hydrogen", "type": "meter", "stat_energy_from": "sensor.h2"},
        {
            "resource": "electricity",
            "type": "production",
            "stat_energy_from": "sensor.solar",
            "config_entry_solar_forecast": ["forecast_entry"],
        },
        {
            "resource": "electricity",
            "type": "storage",
            "stat_energy_from_grid": "sensor.battery_from_grid",
            "stat_energy_to_home": "sensor.battery_to_home",
            "rate_config": {
                "stat_rate_from_grid": "sensor.battery_power_from_grid",
                "stat_rate_to_home": "sensor.battery_power_to_home",
            },
            "stat_soc": "sensor.battery_soc",
            "capacity": 10.0,
        },
        {
            "resource": "heat",
            "type": "meter",
            "stat_energy_from": "sensor.district_heat",
            "stat_cost": None,
            "entity_energy_price": None,
            "number_energy_price": 0.12,
        },
        {
            "resource": "gas",
            "type": "meter",
            "stat_energy_from": "sensor.gas",
            "stat_cost": None,
            "entity_energy_price": None,
            "number_energy_price": None,
        },
        {"resource": "electricity", "type": "home", "stat_energy_to": "sensor.home"},
    ],
    "devices": [
        {"resource": "electricity", "stat_consumption": "sensor.fridge"},
        {"resource": "heat", "stat_consumption": "sensor.radiator", "name": "Hall"},
        {"resource": "hydrogen", "stat_consumption": "sensor.h2_boiler"},
        {
            "resource": "electricity",
            "stat_consumption": "sensor.compressor",
            "included_in_stat": "sensor.fridge",
        },
        {"resource": "water", "stat_consumption": "sensor.shower"},
        {"resource": "electricity", "stat_consumption": "sensor.washer"},
        {"resource": "gas", "stat_consumption": "sensor.stove"},
    ],
    "fixed_costs": [
        {
            "id": "standing_charge",
            "resource": "electricity",
            "name": "Standing charge",
            "number_amount": 0.5,
            "entity_amount": None,
            "period": "day",
        },
        {
            "id": "heat_connection",
            "resource": "heat",
            "name": "Connection",
            "number_amount": None,
            "entity_amount": "sensor.heat_connection_fee",
            "period": "month",
        },
    ],
}


def _hold(manager: Any, data: dict[str, Any]) -> None:
    """Have the energy manager hold these settings, as Home Assistant loads them."""
    manager.data = copy.deepcopy(data)


async def _async_saved_by_home_assistant(manager: Any) -> dict[str, Any]:
    """Return the settings as Home Assistant's own save of them holds them.

    It works out the power sensor of every power setting while it saves, and
    the energy settings page saves through it.
    """
    await manager.async_update(copy.deepcopy(_BY_RESOURCE))
    return copy.deepcopy(manager.data)


@by_resource
async def test_the_lists_hold_what_has_a_place_in_them(hass: HomeAssistant) -> None:
    """Test the lists show every source and device that has one, in its order."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    lists = energy_lists(manager)

    assert [source["type"] for source in lists["energy_sources"]] == [
        "grid",
        "solar",
        "battery",
        "heat",
        "gas",
        "home",
    ]
    grid = lists["energy_sources"][0]
    assert "resource" not in grid
    assert grid["power_config"] == {"stat_rate_inverted": "sensor.grid_power"}
    assert "rate_config" not in grid
    assert lists["device_consumption"] == [
        {"stat_consumption": "sensor.fridge"},
        {"stat_consumption": "sensor.compressor", "included_in_stat": "sensor.fridge"},
        {"stat_consumption": "sensor.washer"},
    ]
    assert lists["device_consumption_heat"] == [
        {"stat_consumption": "sensor.radiator", "name": "Hall"}
    ]
    assert lists["device_consumption_water"] == [{"stat_consumption": "sensor.shower"}]
    assert lists["device_consumption_gas"] == [{"stat_consumption": "sensor.stove"}]
    assert lists["fixed_costs"] == _BY_RESOURCE["fixed_costs"]
    assert "sources" not in lists
    assert "devices" not in lists


@by_resource
async def test_saving_every_list_unchanged_changes_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a save of the lists as they were gives back what was held, exactly.

    Including what the lists have no place for, the fixed costs, and the
    order of the devices of different resources among each other.
    """
    manager = await async_get_manager(hass)
    saved = await _async_saved_by_home_assistant(manager)

    lists = energy_lists(manager)
    await async_save_energy(manager, {key: lists[key] for key in core_format.LISTS})

    assert manager.data == saved
    assert [list(source) for source in manager.data["sources"]] == [
        list(source) for source in saved["sources"]
    ]


@by_resource
async def test_a_device_taken_off_leaves_the_others_where_they_are(
    hass: HomeAssistant,
) -> None:
    """Test taking an electricity device off moves no device of another resource."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    devices = energy_lists(manager)["device_consumption"]
    await async_save_energy(manager, {"device_consumption": devices[1:]})

    assert manager.data is not None
    assert manager.data["devices"] == _BY_RESOURCE["devices"][1:]
    assert manager.data["sources"] == _BY_RESOURCE["sources"]
    assert manager.data["fixed_costs"] == _BY_RESOURCE["fixed_costs"]


@by_resource
async def test_a_changed_device_stays_where_it_was(hass: HomeAssistant) -> None:
    """Test a device that changed, and one that went, move nothing else."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    fridge, _compressor, washer = energy_lists(manager)["device_consumption"]
    await async_save_energy(
        manager, {"device_consumption": [fridge, {**washer, "name": "Washer"}]}
    )

    assert manager.data is not None
    assert manager.data["devices"] == [
        _BY_RESOURCE["devices"][0],
        _BY_RESOURCE["devices"][1],
        _BY_RESOURCE["devices"][2],
        _BY_RESOURCE["devices"][4],
        {**_BY_RESOURCE["devices"][5], "name": "Washer"},
        _BY_RESOURCE["devices"][6],
    ]


@by_resource
async def test_a_device_added_goes_after_the_others(hass: HomeAssistant) -> None:
    """Test a new device goes at the end, and changes nothing else."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    water = energy_lists(manager)["device_consumption_water"]
    await async_save_energy(
        manager,
        {"device_consumption_water": [*water, {"stat_consumption": "sensor.tap"}]},
    )

    assert manager.data is not None
    assert manager.data["devices"] == [
        *_BY_RESOURCE["devices"],
        {"resource": "water", "stat_consumption": "sensor.tap"},
    ]


@by_resource
async def test_a_source_taken_off_leaves_the_rest_as_it_was(
    hass: HomeAssistant,
) -> None:
    """Test taking the gas source off keeps every other source, in its place."""
    manager = await async_get_manager(hass)
    saved = await _async_saved_by_home_assistant(manager)

    sources = energy_lists(manager)["energy_sources"]
    await async_save_energy(
        manager,
        {"energy_sources": [source for source in sources if source["type"] != "gas"]},
    )

    assert manager.data is not None
    assert manager.data["sources"] == [
        source for source in saved["sources"] if source["resource"] != "gas"
    ]
    assert manager.data["devices"] == _BY_RESOURCE["devices"]
    assert manager.data["fixed_costs"] == _BY_RESOURCE["fixed_costs"]


@by_resource
async def test_a_change_to_a_source_is_saved_by_resource(
    hass: HomeAssistant,
) -> None:
    """Test a changed power setting is saved the way Home Assistant holds it."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    sources = energy_lists(manager)["energy_sources"]
    battery = sources[2]
    del battery["power_config"]["stat_rate_to_home"]
    await async_save_energy(manager, {"energy_sources": sources})

    assert manager.data is not None
    assert manager.data["sources"][3]["rate_config"] == {
        "stat_rate_from_grid": "sensor.battery_power_from_grid"
    }
    assert "power_config" not in manager.data["sources"][3]
    assert manager.data["sources"][3]["resource"] == "electricity"
    assert manager.data["sources"][3]["type"] == "storage"
    assert manager.data["sources"][1] == _BY_RESOURCE["sources"][1]


@by_resource
async def test_what_is_saved_is_not_shared_with_the_caller(
    hass: HomeAssistant,
) -> None:
    """Test changing a list after saving it changes nothing that was saved."""
    manager = await async_get_manager(hass)
    _hold(manager, _BY_RESOURCE)

    devices = energy_lists(manager)["device_consumption"]
    await async_save_energy(manager, {"device_consumption": devices})
    devices[0]["name"] = "Changed afterwards"

    assert manager.data == _BY_RESOURCE


@by_resource
async def test_settings_never_saved_get_a_first_save(hass: HomeAssistant) -> None:
    """Test a first save, with nothing held yet, holds only what was saved."""
    manager = await async_get_manager(hass)
    hold_energy(manager, None)

    assert energy_lists(manager) == {}

    await async_save_energy(
        manager, {"device_consumption": [{"stat_consumption": "sensor.fridge"}]}
    )

    assert manager.data == {
        "sources": [],
        "devices": [{"resource": "electricity", "stat_consumption": "sensor.fridge"}],
        "fixed_costs": [],
    }


@by_resource
def test_the_check_is_paired_with_the_list_of_its_item() -> None:
    """Test each result of the check goes with its own item in the lists."""
    issues = {
        name: ValidationIssues()
        for name in ("grid", "h2", "fridge", "radiator", "h2_boiler", "shower")
    }
    validation = type(
        "Validation",
        (),
        {
            "sources": [issues["grid"], issues["h2"]],
            "devices": [
                issues["fridge"],
                issues["radiator"],
                issues["h2_boiler"],
                issues["shower"],
            ],
        },
    )()
    data = {
        "sources": _BY_RESOURCE["sources"][:2],
        "devices": [*_BY_RESOURCE["devices"][:3], _BY_RESOURCE["devices"][4]],
    }

    found = core_format.issues_by_list(data, validation)  # type: ignore[arg-type]

    assert found["energy_sources"] == [issues["grid"]]
    assert found["device_consumption"] == [issues["fridge"]]
    assert found["device_consumption_heat"] == [issues["radiator"]]
    assert found["device_consumption_water"] == [issues["shower"]]
    assert found["device_consumption_gas"] == []


@by_resource
def test_a_list_is_checked_the_way_home_assistant_checks_it() -> None:
    """Test the check turns down what Home Assistant would, and hands back lists."""
    checked = core_format.checked_list(
        "energy_sources",
        [{"type": "solar", "stat_energy_from": "sensor.solar"}],
    )

    assert checked == [{"type": "solar", "stat_energy_from": "sensor.solar"}]
    with pytest.raises(Exception, match="Only one home source"):
        core_format.checked_list(
            "energy_sources",
            [
                {"type": "home", "stat_energy_to": "sensor.home"},
                {"type": "home", "stat_energy_to": "sensor.home"},
            ],
        )
    with pytest.raises(Exception, match="Source type"):
        core_format.checked_list("energy_sources", [{"type": "nuclear"}])

    assert core_format.checked_list(
        "device_consumption_heat", [{"stat_consumption": "sensor.radiator"}]
    ) == [{"stat_consumption": "sensor.radiator"}]


@in_lists
async def test_a_save_in_lists_is_handed_on_as_it_is(hass: HomeAssistant) -> None:
    """Test a Home Assistant that keeps lists gets the lists, and nothing else."""
    manager = await async_get_manager(hass)
    held = {
        "energy_sources": [{"type": "solar", "stat_energy_from": "sensor.solar"}],
        "device_consumption": [{"stat_consumption": "sensor.fridge"}],
        "device_consumption_water": [],
        "device_consumption_gas": [],
    }
    _hold(manager, held)

    assert energy_lists(manager) == held

    await async_save_energy(manager, {"device_consumption": []})

    assert manager.data == {**held, "device_consumption": []}


async def test_the_repair_takes_out_only_what_is_unknown(
    recorder_mock: Any, hass: HomeAssistant
) -> None:
    """Test a meter and a device that are gone come out, and nothing else changes.

    Through Home Assistant's own check of the energy settings, the way the
    repair finds them, and saved the way its fix saves them.
    """
    _ = recorder_mock
    assert await async_setup_component(hass, "energy", {})
    await hass.async_block_till_done()
    for entity_id in ("sensor.solar", "sensor.fridge"):
        hass.states.async_set(
            entity_id,
            "1",
            {
                "device_class": "energy",
                "state_class": "total_increasing",
                "unit_of_measurement": "kWh",
            },
        )

    manager = await async_get_manager(hass)
    await async_save_energy(
        manager,
        {
            "energy_sources": [
                {"type": "solar", "stat_energy_from": "sensor.solar"},
                {
                    "type": "gas",
                    "stat_energy_from": "sensor.gone_gas",
                    "stat_cost": None,
                    "entity_energy_price": None,
                    "number_energy_price": None,
                },
            ],
            "device_consumption": [
                {"stat_consumption": "sensor.fridge"},
                {"stat_consumption": "sensor.gone_plug"},
            ],
        },
    )
    held_before = copy.deepcopy(manager.data)

    unknown = await async_unknown_energy_entities(hass)

    assert unknown == {"sensor.gone_gas", "sensor.gone_plug"}

    preferences = energy_lists(manager)
    await async_save_energy(manager, energy_preferences_without(preferences, unknown))

    assert energy_lists(manager)["energy_sources"] == [
        {"type": "solar", "stat_energy_from": "sensor.solar"}
    ]
    assert energy_lists(manager)["device_consumption"] == [
        {"stat_consumption": "sensor.fridge"}
    ]
    assert held_before is not None
    assert manager.data is not None
    for key, value in held_before.items():
        if key not in ("sources", "devices", "energy_sources", "device_consumption"):
            assert manager.data[key] == value


@by_resource
async def test_a_source_that_lost_a_meter_stays_where_it_was(
    hass: HomeAssistant,
) -> None:
    """Test a grid connection without its export is still the same one.

    The gas source before it went in the same save. The grid connection stays
    after the source the lists have no place for, where it was.
    """
    grid = _BY_RESOURCE["sources"][0]
    hydrogen = _BY_RESOURCE["sources"][1]
    gas = _BY_RESOURCE["sources"][5]
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "sources": [gas, hydrogen, grid]})

    (_gas, changed) = energy_lists(manager)["energy_sources"]
    changed.update(stat_energy_to=None, number_energy_price_export=None)
    await async_save_energy(manager, {"energy_sources": [changed]})

    assert manager.data is not None
    assert manager.data["sources"] == [
        hydrogen,
        {**grid, "stat_energy_to": None, "number_energy_price_export": None},
    ]


@by_resource
async def test_a_device_put_first_moves_no_device_that_stayed(
    hass: HomeAssistant,
) -> None:
    """Test a new device put before the others leaves them where they were."""
    first = {"resource": "electricity", "stat_consumption": "sensor.first"}
    shower = {"resource": "water", "stat_consumption": "sensor.shower"}
    second = {"resource": "electricity", "stat_consumption": "sensor.second"}
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "devices": [first, shower, second]})

    await async_save_energy(
        manager,
        {
            "device_consumption": [
                {"stat_consumption": "sensor.new"},
                {"stat_consumption": "sensor.first"},
                {"stat_consumption": "sensor.second"},
            ]
        },
    )

    assert manager.data is not None
    assert manager.data["devices"] == [
        {"resource": "electricity", "stat_consumption": "sensor.new"},
        first,
        shower,
        second,
    ]


@by_resource
async def test_a_grid_left_with_its_power_sensor_stays_where_it_was(
    hass: HomeAssistant,
) -> None:
    """Test a grid connection that lost its last meter, and kept its power sensor."""
    grid = {
        "resource": "electricity",
        "type": "meter",
        "stat_energy_from": "sensor.grid_import",
        "stat_energy_to": None,
        "stat_cost": None,
        "entity_energy_price": None,
        "number_energy_price": None,
        "stat_compensation": None,
        "entity_energy_price_export": None,
        "number_energy_price_export": None,
        "stat_rate": "sensor.grid_power",
    }
    hydrogen = _BY_RESOURCE["sources"][1]
    solar = _BY_RESOURCE["sources"][2]
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "sources": [grid, hydrogen, solar]})

    changed, kept_solar = energy_lists(manager)["energy_sources"]
    changed["stat_energy_from"] = None
    await async_save_energy(manager, {"energy_sources": [changed, kept_solar]})

    assert manager.data is not None
    assert manager.data["sources"] == [
        {**grid, "stat_energy_from": None},
        hydrogen,
        solar,
    ]


@by_resource
async def test_settings_keep_the_order_they_were_written_in(
    hass: HomeAssistant,
) -> None:
    """Test an item that stays keeps the order of its settings, its resource too."""
    fridge = {"stat_consumption": "sensor.fridge", "resource": "electricity"}
    washer = {"name": "Washer", "resource": "electricity", "stat_consumption": "w"}
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "devices": [fridge, washer]})

    _fridge, kept = energy_lists(manager)["device_consumption"]
    await async_save_energy(manager, {"device_consumption": [kept]})

    assert manager.data is not None
    assert manager.data["devices"] == [washer]
    assert list(manager.data["devices"][0]) == list(washer)


@by_resource
async def test_batteries_sharing_a_power_sensor_are_not_mistaken(
    hass: HomeAssistant,
) -> None:
    """Test taking one battery off leaves the other where it was.

    Measured in total, two batteries can share a power sensor. The one that
    stays is not the one that went.
    """
    first = {
        "resource": "electricity",
        "type": "storage",
        "stat_energy_from": "sensor.first_out",
        "stat_energy_to": "sensor.first_in",
        "stat_rate": "sensor.batteries_power",
    }
    second = {
        "stat_energy_to": "sensor.second_in",
        "resource": "electricity",
        "type": "storage",
        "stat_energy_from": "sensor.second_out",
        "stat_rate": "sensor.batteries_power",
    }
    hydrogen = _BY_RESOURCE["sources"][1]
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "sources": [first, hydrogen, second]})

    _first, kept = energy_lists(manager)["energy_sources"]
    await async_save_energy(manager, {"energy_sources": [kept]})

    assert manager.data is not None
    assert manager.data["sources"] == [hydrogen, second]
    assert list(manager.data["sources"][1]) == list(second)


@by_resource
async def test_batteries_sharing_a_meter_are_not_mistaken(
    hass: HomeAssistant,
) -> None:
    """Test taking one battery off leaves the other where it was.

    Measured in total, two batteries can share a meter of energy too. The
    one that stays is not the one that went.
    """
    first = {
        "resource": "electricity",
        "type": "storage",
        "stat_energy_from": "sensor.batteries_out",
        "stat_energy_to": "sensor.first_in",
    }
    second = {
        "stat_energy_to": "sensor.second_in",
        "resource": "electricity",
        "type": "storage",
        "stat_energy_from": "sensor.batteries_out",
    }
    hydrogen = _BY_RESOURCE["sources"][1]
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "sources": [first, hydrogen, second]})

    _first, kept = energy_lists(manager)["energy_sources"]
    await async_save_energy(manager, {"energy_sources": [kept]})

    assert manager.data is not None
    assert manager.data["sources"] == [hydrogen, second]
    assert list(manager.data["sources"][1]) == list(second)


@by_resource
async def test_a_changed_battery_keeps_its_place_next_to_its_twin(
    hass: HomeAssistant,
) -> None:
    """Test a battery that lost a sensor stays first, its twin last.

    Taking the charge sensor off the first of two batteries that share their
    meters makes it the same as the second. Each stays where it was.
    """
    second = {
        "resource": "electricity",
        "type": "storage",
        "stat_energy_from": "sensor.batteries_out",
        "stat_energy_to": "sensor.batteries_in",
    }
    first = {**second, "stat_soc": "sensor.removed"}
    hydrogen = _BY_RESOURCE["sources"][1]
    solar = {
        "resource": "electricity",
        "type": "production",
        "stat_energy_from": "sensor.solar",
    }
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "sources": [first, hydrogen, second, solar]})

    sources = energy_lists(manager)["energy_sources"]
    sources[0] = {key: value for key, value in sources[0].items() if key != "stat_soc"}
    await async_save_energy(manager, {"energy_sources": sources})

    assert manager.data is not None
    assert manager.data["sources"] == [second, hydrogen, second, solar]


@by_resource
async def test_many_devices_are_looked_up_by_their_meter(
    hass: HomeAssistant,
) -> None:
    """Test a home with very many devices saves one more without a wait.

    Each saved device is looked up by its meter, not compared with every
    one there was: comparing them all is a million and a half comparisons.
    Every comparison of a meter is counted, however it is made.
    """
    comparisons = 0

    class _CountedMeter(str):
        """A meter that counts how often it is compared."""

        __slots__ = ()

        def __eq__(self, other: object) -> bool:
            nonlocal comparisons
            comparisons += 1
            return str.__eq__(self, other)

        __hash__ = str.__hash__

    devices = [
        {
            "resource": "electricity",
            "stat_consumption": _CountedMeter(f"sensor.device_{index}"),
        }
        for index in range(1200)
    ]
    manager = await async_get_manager(hass)
    _hold(manager, {**_BY_RESOURCE, "devices": devices})
    saved = [
        *energy_lists(manager)["device_consumption"],
        {"stat_consumption": "sensor.new_device"},
    ]

    comparisons = 0
    await async_save_energy(manager, {"device_consumption": saved})

    assert comparisons < 10 * len(devices)
    assert manager.data is not None
    assert manager.data["devices"] == [
        *devices,
        {"resource": "electricity", "stat_consumption": "sensor.new_device"},
    ]

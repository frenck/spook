"""Tests for what spook__adjust_statistic says explains a jump, before an undo.

A jump in the grid meter is often real: the car charged. Each jump is put
next to what the devices on the energy dashboard, and the other meters of
the house, counted in the same hours.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util

from custom_components.spook.recorder_database.statistics_explaining import (
    EXPLAINED,
    LOOKS_LIKE_A_GLITCH,
    UNCLEAR,
    WITHIN_TYPICAL,
    _devices,
    _explain,
    _glitch,
    _Other,
    _others,
)
import pytest
from tests.energy_settings_helpers import async_save_energy

if TYPE_CHECKING:
    from collections.abc import Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

_NAME = "spook__adjust_statistic"
_GRID = "sensor.grid_import"
_GRID_TOTAL = "sensor.grid_import_total"
_CHARGER = "sensor.ev_charger_energy"
_HEAT_PUMP = "sensor.heat_pump_energy"

_HOURS = 48
_TYPICAL = 1.0

#: Hours back from now, and what the grid meter did then.
_CHARGED = 10
_CHARGE = 12.0
_HEATED = 15
_HEAT = 6.0
_UNKNOWN = 5
_SOMETHING = 8.0
_DROPPED = 30
_DROP = -20.0


def _hour(hours_ago: int) -> datetime:
    """Return the start of the hour this many hours ago, in UTC."""
    top = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    return top - timedelta(hours=hours_ago)


async def _async_import(
    hass: HomeAssistant, statistic_id: str, change: Callable[[int], float]
) -> None:
    """Put a kWh meter in, with this change for each hour this many hours ago."""
    rows = []
    total = 0.0
    for hours_ago in range(_HOURS, 0, -1):
        total += change(hours_ago)
        rows.append({"start": _hour(hours_ago), "state": total, "sum": total})

    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        rows,
    )


def _grid(hours_ago: int) -> float:
    """Return what the grid meter counted in an hour."""
    return {
        _CHARGED: _CHARGE,
        _HEATED: _HEAT,
        _UNKNOWN: _SOMETHING,
        _DROPPED: _DROP,
    }.get(hours_ago, _TYPICAL)


@pytest.fixture
async def house(hass: HomeAssistant) -> None:
    """Set up a grid meter, a charger on the dashboard, and a heat pump off it.

    The grid meter has a second meter on its device, a total that moves
    with it: that one explains nothing.
    """
    entry = MockConfigEntry(domain="p1")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("p1", "meter")}
    )
    entity_registry = er.async_get(hass)
    for key in ("grid_import", "grid_import_total"):
        entity_registry.async_get_or_create(
            "sensor",
            "p1",
            key,
            config_entry=entry,
            device_id=device.id,
            suggested_object_id=key,
        )

    attributes = {
        "unit_of_measurement": "kWh",
        "device_class": "energy",
        "state_class": "total_increasing",
    }
    hass.states.async_set(_GRID, "1000", attributes)
    hass.states.async_set(_GRID_TOTAL, "1000", attributes)
    hass.states.async_set(
        _HEAT_PUMP, "10", {**attributes, "friendly_name": "Heat pump energy"}
    )
    hass.states.async_set(_CHARGER, "10", attributes)

    await _async_import(hass, _GRID, _grid)
    await _async_import(hass, _GRID_TOTAL, _grid)
    await _async_import(
        hass, _CHARGER, lambda hours_ago: 11.5 if hours_ago == _CHARGED else 0.0
    )
    await _async_import(
        hass, _HEAT_PUMP, lambda hours_ago: 5.0 if hours_ago == _HEATED else 0.1
    )
    await async_wait_recording_done(hass)

    hass.config.components.add("energy")
    manager = await async_get_manager(hass)
    await async_save_energy(
        manager,
        {
            "energy_sources": [
                {
                    "type": "grid",
                    "stat_energy_from": _GRID,
                    "stat_energy_to": None,
                    "stat_cost": None,
                    "entity_energy_price": None,
                    "number_energy_price": None,
                    "stat_compensation": None,
                    "entity_energy_price_export": None,
                    "number_energy_price_export": None,
                }
            ],
            "device_consumption": [
                {"stat_consumption": _CHARGER, "name": "EV charger"}
            ],
            "device_consumption_water": [],
        },  # type: ignore[typeddict-item]
    )


@pytest.mark.usefixtures("house")
async def test_each_jump_is_put_next_to_what_else_counted(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test charging and heating are explained, and only the drop gets an undo."""
    result = await call(_NAME, hass_admin_user, statistic_id=_GRID)

    assert not result.error
    data = result.data
    assert data["compared_with"] == {
        "energy_dashboard_devices": 1,
        "other_meters": 1,
    }
    jumps = {jump["start"]: jump for jump in data["jumps"]}

    charged = jumps[_hour(_CHARGED).isoformat()]
    assert charged["verdict"] == EXPLAINED
    assert charged["why"].startswith("Explained by EV charger")
    assert charged["counted_too"] == [
        {
            "statistic_id": _CHARGER,
            "name": "EV charger",
            "change": 11.5,
            "on_energy_dashboard": True,
        }
    ]
    assert "suggested_adjustment" not in charged

    heated = jumps[_hour(_HEATED).isoformat()]
    assert heated["verdict"] == EXPLAINED
    assert heated["counted_too"] == [
        {
            "statistic_id": _HEAT_PUMP,
            "name": "Heat pump energy",
            "change": 5.0,
            "on_energy_dashboard": False,
        }
    ]
    assert "suggested_adjustment" not in heated

    # The total on the device of the grid meter moved as much: it explains
    # nothing, it is the same meter.
    unknown = jumps[_hour(_UNKNOWN).isoformat()]
    assert unknown["verdict"] == UNCLEAR
    assert "counted_too" not in unknown
    assert "suggested_adjustment" not in unknown

    dropped = jumps[_hour(_DROPPED).isoformat()]
    assert dropped["verdict"] == LOOKS_LIKE_A_GLITCH
    assert "went down" in dropped["why"]
    assert dropped["suggested_adjustment"] == "undo_jump"

    ordinary = [
        jump
        for start, jump in jumps.items()
        if start
        not in {
            _hour(hours).isoformat()
            for hours in (_CHARGED, _HEATED, _UNKNOWN, _DROPPED)
        }
    ]
    assert ordinary
    assert all(jump["verdict"] == WITHIN_TYPICAL for jump in ordinary)

    assert "Never undo one that is explained" in data["next"]


def _jump(start: datetime, change: float, **more: Any) -> dict[str, Any]:
    """Return a jump the way the tool lists it."""
    return {
        "start": start.isoformat(),
        "change": change,
        "typical_change_in_window": _TYPICAL,
        **more,
    }


def test_a_jump_all_in_five_minutes_looks_like_a_glitch() -> None:
    """Test a leap that came in one five minutes is a misread, a kettle is not."""
    start = _hour(3)

    leap = _jump(start, 500.0, five_minute_change=499.0)
    assert "one five minutes" in (_glitch(leap, [leap]) or "")

    # Spread over the hour, like a car charging: nothing says it is wrong.
    spread = _jump(start, 500.0, five_minute_change=45.0)
    assert _glitch(spread, [spread]) is None

    # Most of a quiet hour in five minutes, like a kettle.
    kettle = _jump(start, 4.0, five_minute_change=3.8)
    assert _glitch(kettle, [kettle]) is None


def test_a_drop_and_a_leap_of_the_same_size_look_like_a_glitch() -> None:
    """Test a meter that fell back and came back is a glitch, both ways."""
    dropped = _jump(_hour(6), -300.0)
    back = _jump(_hour(4), 301.0)
    far_away = _jump(_hour(40), 300.0)

    assert "fell back and came back" in (_glitch(back, [dropped, back]) or "")
    assert _glitch(far_away, [dropped, far_away]) is None


@pytest.mark.usefixtures("house")
async def test_a_meter_with_a_gap_explains_nothing_it_did_not_count_then(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a meter without the hour before the jump is not put next to it.

    Its first row in the window would change from whatever row came before,
    hours earlier: all it counted over the gap, not in the jump's hour.
    """
    rows = []
    total = 0.0
    for hours_ago in range(_HOURS, 0, -1):
        # Counted all along, but recorded nothing for the hours before.
        total += 1.5
        if _UNKNOWN < hours_ago <= _UNKNOWN + 6:
            continue
        rows.append({"start": _hour(hours_ago), "state": total, "sum": total})
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.boiler_energy",
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        rows,
    )
    await async_wait_recording_done(hass)

    result = await call(_NAME, hass_admin_user, statistic_id=_GRID)

    assert not result.error
    jumps = {jump["start"]: jump for jump in result.data["jumps"]}
    unknown = jumps[_hour(_UNKNOWN).isoformat()]
    assert unknown["verdict"] == UNCLEAR
    assert "counted_too" not in unknown


@pytest.mark.usefixtures("house")
async def test_a_meter_that_can_go_down_is_not_called_a_glitch_for_it(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a drop of a meter with a state class of total is left to the person.

    A net meter goes down for real while the sun shines.
    """
    hass.states.async_set(
        _GRID,
        "1000",
        {
            "unit_of_measurement": "kWh",
            "device_class": "energy",
            "state_class": "total",
        },
    )

    result = await call(_NAME, hass_admin_user, statistic_id=_GRID)

    assert not result.error
    jumps = {jump["start"]: jump for jump in result.data["jumps"]}
    dropped = jumps[_hour(_DROPPED).isoformat()]
    assert dropped["verdict"] == UNCLEAR
    assert "suggested_adjustment" not in dropped

    drop = _jump(_hour(3), -20.0)
    assert _glitch(drop, [drop], only_rises=False) is None

    # An hour that goes down as much as a typical one is nothing to fix.
    ordinary = {**_jump(_hour(3), -1.0), "typical_change_in_window": -1.0}
    _explain(ordinary, [ordinary], {}, {}, only_rises=False)
    assert ordinary["verdict"] == WITHIN_TYPICAL
    assert "suggested_adjustment" not in ordinary


def _device(statistic_id: str, *, top_device: bool = True) -> _Other:
    """Return a device on the energy dashboard to put a jump next to."""
    return _Other(statistic_id, statistic_id, top_device=top_device, on_dashboard=True)


def test_small_devices_explain_a_jump_between_them() -> None:
    """Test devices each too small to name still add up to explain a jump."""
    jump = _jump(_hour(3), 11.0, five_minute_change=10.9)
    others = {
        f"sensor.device_{number}": _device(f"sensor.device_{number}")
        for number in range(6)
    }

    _explain(
        jump,
        [jump],
        others,
        dict.fromkeys(others, 0.9),
        only_rises=True,
    )

    assert jump["verdict"] == EXPLAINED
    assert "suggested_adjustment" not in jump
    assert "devices on the energy dashboard together" in jump["why"]


async def test_the_devices_inside_the_meter_itself_count(hass: HomeAssistant) -> None:
    """Test a jump of a meter on the dashboard is explained by the devices in it.

    The meter is what is explained, not compared with: the devices counted
    inside it are top ones here.
    """
    devices = _devices(
        hass,
        "sensor.kitchen_group",
        {
            "device_consumption": [
                {"stat_consumption": "sensor.kitchen_group"},
                {
                    "stat_consumption": "sensor.oven",
                    "included_in_stat": "sensor.kitchen_group",
                },
                {
                    "stat_consumption": "sensor.oven_light",
                    "included_in_stat": "sensor.oven",
                },
            ]
        },
    )

    assert devices["sensor.oven"].top_device
    assert not devices["sensor.oven_light"].top_device


async def test_heat_devices_count(hass: HomeAssistant) -> None:
    """Test the heat devices of Home Assistant 2027.1 explain a jump too."""
    devices = _devices(
        hass,
        "sensor.heat_meter",
        {"device_consumption_heat": [{"stat_consumption": "sensor.floor_heating"}]},
    )

    assert devices["sensor.floor_heating"].top_device
    assert devices["sensor.floor_heating"].on_dashboard


async def test_only_devices_of_what_the_meter_counts(hass: HomeAssistant) -> None:
    """Test a grid meter is not explained by heat on its own supply.

    Heat can be in kWh, like electricity. On the dashboard as the grid, the
    meter counts electricity: only electricity devices explain its jumps.
    """
    devices = _devices(
        hass,
        "sensor.grid",
        {
            "energy_sources": [
                {"type": "grid", "flow_from": [{"stat_energy_from": "sensor.grid"}]}
            ],
            "device_consumption": [{"stat_consumption": "sensor.oven"}],
            "device_consumption_heat": [{"stat_consumption": "sensor.floor_heating"}],
        },
    )

    assert set(devices) == {"sensor.oven"}


async def test_devices_of_something_else_are_no_other_meter_either(
    hass: HomeAssistant,
) -> None:
    """Test heat on its own supply does not come back as an ordinary meter.

    The recorder keeps statistics of a heat device too. Left out as a device
    of the grid meter, it is not compared with as any other meter either.
    """
    others = _others(
        hass,
        "sensor.grid",
        {
            "energy_sources": [
                {"type": "grid", "flow_from": [{"stat_energy_from": "sensor.grid"}]}
            ],
            "device_consumption": [{"stat_consumption": "sensor.oven"}],
            "device_consumption_heat": [{"stat_consumption": "sensor.floor_heating"}],
        },
        {
            "sensor.oven": "recorder",
            "sensor.floor_heating": "recorder",
            "sensor.kettle": "recorder",
        },
    )

    assert set(others) == {"sensor.oven", "sensor.kettle"}
    assert others["sensor.oven"].on_dashboard
    assert not others["sensor.kettle"].on_dashboard


async def test_a_heat_source_leaves_the_meters_of_its_device_alone(
    hass: HomeAssistant,
) -> None:
    """Test the electricity meter of a heat pump still explains a grid jump.

    The heat it makes is a heat source on the dashboard, and is left out.
    What it draws is a meter of the same device, and is compared with.
    """
    entry = MockConfigEntry(domain="heat_pump")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("heat_pump", "pump")}
    )
    entity_registry = er.async_get(hass)
    for key in ("heat_made", "electricity_used"):
        entity_registry.async_get_or_create(
            "sensor",
            "heat_pump",
            key,
            config_entry=entry,
            device_id=device.id,
            suggested_object_id=key,
        )

    others = _others(
        hass,
        "sensor.grid",
        {
            "energy_sources": [
                {"type": "grid", "flow_from": [{"stat_energy_from": "sensor.grid"}]},
                {"type": "heat", "stat_energy_from": "sensor.heat_made"},
            ],
        },
        {"sensor.heat_made": "recorder", "sensor.electricity_used": "recorder"},
    )

    assert set(others) == {"sensor.electricity_used"}


async def test_another_heat_source_explains_nothing(hass: HomeAssistant) -> None:
    """Test a second counter of the heat supply does not explain a heat jump.

    Like a second grid meter, it moves with the meter by what it is.
    """
    others = _others(
        hass,
        "sensor.heat_supply",
        {
            "energy_sources": [
                {"type": "heat", "stat_energy_from": "sensor.heat_supply"},
                {"type": "heat", "stat_energy_from": "sensor.heat_supply_too"},
            ],
        },
        {"sensor.heat_supply_too": "recorder", "sensor.kettle": "recorder"},
    )

    assert set(others) == {"sensor.kettle"}

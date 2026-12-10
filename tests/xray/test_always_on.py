"""Tests for what X-ray says is always on, from the hours of a week.

The hours are made up here, the way the recorder hands them back: by the
start of each hour, power in W and energy in kWh. What the recorder itself
says is tested in `test_xray_always_on_recorder`. The home is
`tests.xray.xray_energy_home`, on 20 November 2026, in Amsterdam.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import asyncio
import copy
from dataclasses import replace
from datetime import date, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.xray import always_on as xray_always_on
from custom_components.spook.const import DOMAIN
from custom_components.spook.energy_dashboard.preferences import (
    SIGNAL_ENERGY_SETTINGS_SAVED,
)
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer
from custom_components.spook.base.settings import (
    async_get_settings,
    async_setup_forgetting_removed_devices,
)
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.always_on import (
    DATA_XRAY_ALWAYS_ON,
    REASON_COARSE,
    REASON_GAPS,
    REASON_GOES_DOWN,
    REASON_HOME_PARTS_MISSING,
    REASON_NO_SETTINGS,
    REASON_NO_STATISTICS,
    REASON_TOO_NEW,
    REASON_UNSTEADY,
    Day,
    Series,
    WeekRows,
    always_on,
    always_on_answer,
    async_always_on,
    async_always_on_kwh_today,
    async_get_always_on_rows,
    async_meant_on,
    judge,
    meter_series,
    week_asks,
    week_before,
    yesterday_compiled,
)
from custom_components.spook.xray.energy import (
    DATA_XRAY_ENERGY,
    EnergyMap,
    async_get_xray_energy,
)
from tests.xray.xray_energy_home import (
    PREFERENCES,
    async_set_energy_settings,
    async_set_up_home,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

TODAY: Final = date(2026, 11, 20)

# The lowest hour of each day of a steady meter, oldest first. Its median is
# 41 W, 0.98 kWh a day; their mean would be 44.
STEADY_LOWS: Final = (40.0, 40.0, 40.0, 41.0, 49.0, 49.0, 49.0)
STEADY_WATTS: Final = 41.0
STEADY_KWH_A_DAY: Final = 0.98
# The hour of the day the lowest hour is at, and one that goes missing.
LOW_HOUR: Final = 3
# The last day of the week, by its index.
YESTERDAY: Final = 6
GAP_HOUR: Final = 10

# Lows that lie too far apart, and lows of a charger that do not: 4 W apart
# is more than half of 2 W, but under 10 W.
UNSTEADY_LOWS: Final = (10.0, 40.0, 40.0, 40.0, 40.0, 40.0, 70.0)
CHARGER_LOWS: Final = (2.0, 6.0, 2.0, 6.0, 2.0, 6.0, 2.0)
CHARGER_WATTS: Final = 2.0
# Lows 20 W apart: more than 10 W, but under half their median of 110 W.
HEATER_LOWS: Final = (100.0, 110.0, 120.0, 110.0, 100.0, 120.0, 110.0)
HEATER_WATTS: Final = 110.0

# What each meter of the home never lets go off, in W. The fridge and the
# heater measure energy only.
WATTS: Final = {
    "sensor.kitchen_group_power": 100.0,
    "sensor.dishwasher_power": 30.0,
    "sensor.fridge_energy": 20.0,
    "sensor.washer_power": 5.0,
    "sensor.media_power": 10.0,
    "sensor.heater_energy": 90.0,
}
# The meters at the top: the kitchen group, the washer, the media cabinet
# and the heater.
PLACED: Final = 205.0
# The grid brings 400 W, sends 100 W back, the sun makes 200 W.
GRID_IN: Final = 0.4
GRID_OUT: Final = 0.1
SOLAR: Final = 0.2
HOME: Final = 500.0

# Asked at 06:00: six hours of today.
HOURS_TODAY: Final = 6

# The hours of a day the clocks go back or forward, and of any other.
LONG_DAY: Final = 25
SHORT_DAY: Final = 23
A_DAY: Final = 24
HALF_AN_HOUR: Final = 1800

# What the washing machine's energy says it never lets go off, in kWh an
# hour and in W.
WASHER_ENERGY: Final = 0.07
WASHER_BY_ENERGY: Final = 70.0

# The kitchen: the fridge and the dishwasher, and the cupboard's rest.
KITCHEN: Final = 50.0
CUPBOARD: Final = 50.0
# The dishwasher at 5 W at 03:00 and the fridge at 5 W at 15:00, both at
# 55 W otherwise: never under 60 W together.
KITCHEN_SUMMED: Final = 60.0
# The fridge without a number: its 20 W stays in the cupboard's rest.
CUPBOARD_WITH_FRIDGE: Final = 70.0
DISHWASHER: Final = 30.0

# A home meter.
HOME_METER: Final = 0.35
HOME_BY_METER: Final = 350.0

# The meters of the home, each on a device of its own.
DEVICES: Final = 6

# The kitchen group without a number: its parts count at the top.
PLACED_WITHOUT_KITCHEN_GROUP: Final = 155.0
# A home meter under what the meters place.
SMALL_HOME_METER: Final = 0.1

# A plug that is off at night: 2 Wh in the hour before and after, so it
# counts in steps of a Wh or two. A pulse meter counts in whole kWh.
PLUG_FADING: Final = 0.002
PULSE: Final = 1.0
# A grid meter with a fine step somewhere, at night.
FINE_STEP: Final = 0.005

# Asked once, then once more.
TWICE: Final = 2

type Value = Callable[[int, int], float | None]


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_ALWAYS_ON, DATA_XRAY_ENERGY, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def week(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> list[Day]:
    """Make it noon on 20 November 2026 in Amsterdam; return the week before."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    freezer.move_to(dt_util.start_of_local_day(TODAY) + timedelta(hours=12))
    return week_before(TODAY)


def _day_before(week: list[Day]) -> Day:
    """Return the day before the week, which the recorder is asked for too."""
    day = week[0].date - timedelta(days=1)
    return Day(
        date=day,
        start=dt_util.start_of_local_day(day).timestamp(),
        end=week[0].start,
    )


def _hours(week: list[Day], value: Value) -> dict[float, float]:
    """Return a row for every hour from the day before the week to its end.

    `value` gets the day, -1 for the day before, and the hour of that day.
    None is no row.
    """
    rows: dict[float, float] = {}
    for index, day in enumerate([_day_before(week), *week], start=-1):
        start = day.first_hour
        while start < day.end:
            hour = round((start - day.first_hour) / 3600)
            if (found := value(index, hour)) is not None:
                rows[start] = found
            start += 3600
    return rows


def _steady(watts: float) -> Value:
    """Return a value that is the same every hour."""
    return lambda _day, _hour: watts


def _with_low(lows: tuple[float, ...], other: float = 500.0) -> Value:
    """Return a value whose lowest hour, at 03:00, is one of `lows` per day."""
    return lambda day, hour: lows[day] if day >= 0 and hour == LOW_HOUR else other


def _missing(value: Value, days: set[int], at: int = GAP_HOUR) -> Value:
    """Return a value with no row at one hour of some days."""
    return lambda day, hour: None if day in days and hour == at else value(day, hour)


def _starting(value: Value, first_day: int, first_hour: int = 0) -> Value:
    """Return a value with no row before an hour of one day of the week."""
    return lambda day, hour: (
        value(day, hour)
        if day > first_day or (day == first_day and hour >= first_hour)
        else None
    )


def _home_rows(week: list[Day], **changed: dict[str, float]) -> WeekRows:
    """Return a whole week of the home: its meters, the grid and the sun."""
    power: dict[str, dict[float, float]] = {}
    energy: dict[str, dict[float, float]] = {}
    for statistic_id, watts in WATTS.items():
        if statistic_id.endswith("_power"):
            power[statistic_id] = _hours(week, _steady(watts))
        else:
            energy[statistic_id] = _hours(week, _steady(watts / 1000))
    energy["sensor.grid_import"] = _hours(week, _steady(GRID_IN))
    energy["sensor.grid_export"] = _hours(week, _steady(GRID_OUT))
    energy["sensor.solar_energy"] = _hours(week, _steady(SOLAR))
    for statistic_id, rows in changed.items():
        target = power if statistic_id.endswith("_power") else energy
        target[statistic_id.replace("__", ".")] = rows
    return WeekRows(power=power, energy=energy, complete=True)


async def _home(hass: HomeAssistant) -> tuple[dict[str, str], EnergyMap]:
    """Set the home up, with its energy settings, and return its map."""
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    return ids, await async_get_xray_energy(hass).async_map()


# A day, and its lowest hour.


def test_the_median_of_the_lowest_hours(week: list[Day]) -> None:
    """Test always on is the median of each day's lowest hour, not the mean."""
    answer = judge(Series(watts=_hours(week, _with_low(STEADY_LOWS))), week)

    assert answer.reason is None
    assert answer.watts == STEADY_WATTS
    assert answer.lows == STEADY_LOWS
    assert answer.as_dict()["kwh_a_day"] == STEADY_KWH_A_DAY


def test_five_full_days_of_seven(week: list[Day]) -> None:
    """Test a day with one hour missing does not count, and five are enough."""
    two_short = _missing(_with_low(STEADY_LOWS), {1, 4})

    answer = judge(Series(watts=_hours(week, two_short)), week)

    assert answer.reason is None
    assert answer.lows == (40.0, None, 40.0, 41.0, None, 49.0, 49.0)
    assert answer.watts == STEADY_WATTS


def test_four_full_days_are_gaps(week: list[Day]) -> None:
    """Test fewer than five full days: too many hours missing."""
    three_short = _missing(_steady(40.0), {1, 3, 5})

    answer = judge(Series(watts=_hours(week, three_short)), week)

    assert answer.reason == REASON_GAPS
    assert answer.watts is None
    # The days that did count are still drawn.
    assert answer.lows == (40.0, None, 40.0, None, 40.0, None, 40.0)


def test_too_new(week: list[Day]) -> None:
    """Test a meter whose first row is in the week: it can tell a week later.

    Its first row is at 10:00 on the third day, so its first full day is the
    fourth. Six full days would do for five of seven, but not for a week.
    """
    rows = _hours(week, _starting(_steady(40.0), 2, GAP_HOUR))
    answer = judge(Series(watts=rows, first=min(rows)), week)

    assert answer.reason == REASON_TOO_NEW
    assert answer.from_ == week[3].date + timedelta(days=7)
    assert answer.as_dict()["from"] == "2026-11-23"


def test_no_rows_at_all(week: list[Day]) -> None:
    """Test a meter without one row: no statistics, not 0 W."""
    answer = judge(Series(), week)

    assert answer.reason == REASON_NO_STATISTICS
    assert answer.watts is None


def test_unsteady(week: list[Day]) -> None:
    """Test lowest hours too far apart: more than half the median and 10 W."""
    answer = judge(Series(watts=_hours(week, _with_low(UNSTEADY_LOWS))), week)

    assert answer.reason == REASON_UNSTEADY
    assert answer.watts is None
    assert answer.lows == UNSTEADY_LOWS


def test_a_small_spread_is_steady(week: list[Day]) -> None:
    """Test a charger at 2 W or 6 W: far apart, but under 10 W."""
    answer = judge(Series(watts=_hours(week, _with_low(CHARGER_LOWS))), week)

    assert answer.reason is None
    assert answer.watts == CHARGER_WATTS


def test_a_big_spread_of_a_big_low_is_steady(week: list[Day]) -> None:
    """Test lows 20 W apart around 110 W: over 10 W, under half the median."""
    answer = judge(Series(watts=_hours(week, _with_low(HEATER_LOWS))), week)

    assert answer.reason is None
    assert answer.watts == HEATER_WATTS


async def test_a_clock_change_day_has_25_hours(
    hass: HomeAssistant, freezer: Any
) -> None:
    """Test the day the clocks go back is full with 25 rows, not 24."""
    week = await _week_in(hass, freezer, "Europe/Amsterdam", date(2025, 10, 30))
    assert week[3].date == date(2025, 10, 26)
    assert week[3].hours == LONG_DAY

    full = judge(Series(watts=_hours(week, _with_low(STEADY_LOWS))), week)
    last_hour = _missing(_with_low(STEADY_LOWS), {3}, at=LONG_DAY - 1)
    short = judge(Series(watts=_hours(week, last_hour)), week)

    assert full.lows == STEADY_LOWS
    # The 25th hour missing is a day that does not count.
    assert short.lows[3] is None


async def test_a_clock_change_day_has_23_hours(
    hass: HomeAssistant, freezer: Any
) -> None:
    """Test the day the clocks go forward is full with 23 rows."""
    week = await _week_in(hass, freezer, "Europe/Amsterdam", date(2025, 4, 2))
    assert week[4].date == date(2025, 3, 30)
    assert week[4].hours == SHORT_DAY

    answer = judge(Series(watts=_hours(week, _with_low(STEADY_LOWS))), week)

    assert answer.lows == STEADY_LOWS


async def test_a_day_half_an_hour_off(hass: HomeAssistant, freezer: Any) -> None:
    """Test India: each day's rows start at half past, and it gets all 24."""
    week = await _week_in(hass, freezer, "Asia/Kolkata", TODAY)
    assert week[0].first_hour - week[0].start == HALF_AN_HOUR
    assert all(day.hours == A_DAY for day in week)

    answer = judge(Series(watts=_hours(week, _with_low(STEADY_LOWS))), week)

    assert answer.lows == STEADY_LOWS


async def test_too_new_half_an_hour_off(hass: HomeAssistant, freezer: Any) -> None:
    """Test India: a first row at 00:30 is the first hour of a full day."""
    week = await _week_in(hass, freezer, "Asia/Kolkata", TODAY)
    rows = _hours(week, _starting(_steady(40.0), 2))

    answer = judge(Series(watts=rows, first=min(rows)), week)

    assert answer.reason == REASON_TOO_NEW
    assert answer.from_ == week[2].date + timedelta(days=7)


@pytest.mark.parametrize(
    ("today", "hours"),
    [(date(2026, 4, 8), LONG_DAY), (date(2026, 10, 7), SHORT_DAY)],
)
async def test_a_clock_change_of_half_an_hour(
    hass: HomeAssistant, freezer: Any, today: date, hours: int
) -> None:
    """Test Lord Howe Island, whose clocks move half an hour.

    The day they go back is 24.5 hours long and has 25 rows starting in it,
    the day they go forward is 23.5 hours long and has 23. Each is full
    with all of them, and not full with one missing.
    """
    week = await _week_in(hass, freezer, "Australia/Lord_Howe", today)
    assert week[4].hours == hours
    rows = _hours(week, _steady(40.0))
    assert week[4].last_hour == max(
        start for start in rows if week[4].start <= start < week[4].end
    )

    full = judge(Series(watts=_hours(week, _with_low(STEADY_LOWS))), week)
    one_missing = _missing(_with_low(STEADY_LOWS), {4})
    short = judge(Series(watts=_hours(week, one_missing)), week)

    assert full.lows == STEADY_LOWS
    assert short.lows[4] is None


async def _week_in(
    hass: HomeAssistant, freezer: Any, zone: str, today: date
) -> list[Day]:
    """Return the week before a day, in a time zone."""
    await hass.config.async_set_time_zone(zone)
    freezer.move_to(dt_util.start_of_local_day(today) + timedelta(hours=12))
    return week_before(today)


# Power or energy.


async def test_power_when_it_covers_the_week(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test the power the settings name, over the meter's energy."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.washer_energy"]
    rows = _home_rows(week, sensor__washer_energy=_hours(week, _steady(WASHER_ENERGY)))

    series = meter_series(meter, rows, week)

    assert not series.energy
    assert judge(series, week).watts == WATTS["sensor.washer_power"]


async def test_a_sources_power_is_not_what_a_meter_used(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a meter naming the grid's power sensor keeps its own energy.

    The heater's settings give the grid's power as its power: that gives
    and takes for the whole home. Each reading is judged by itself, so the
    heater is its energy, and the grid's power is never asked for.
    """
    async_set_up_home(hass)
    preferences = copy.deepcopy(PREFERENCES)
    for device in preferences["device_consumption"]:
        if device["stat_consumption"] == "sensor.heater_energy":
            device["stat_rate"] = "sensor.grid_power"
    await async_set_energy_settings(hass, preferences)
    energy = await async_get_xray_energy(hass).async_map()
    rows = _home_rows(week, sensor__grid_power=_hours(week, _steady(400.0)))

    found = always_on(energy, rows, week)

    assert "sensor.grid_power" not in week_asks(energy)[0]
    assert found.meters["sensor.heater_energy"].watts == WATTS["sensor.heater_energy"]
    assert found.placed.watts == PLACED


async def test_energy_when_power_is_new(hass: HomeAssistant, week: list[Day]) -> None:
    """Test power that started this week leaves the whole week to energy."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.washer_energy"]
    rows = _home_rows(
        week,
        sensor__washer_power=_hours(week, _starting(_steady(5.0), 3)),
        sensor__washer_energy=_hours(week, _steady(WASHER_ENERGY)),
    )

    series = meter_series(meter, rows, week)

    assert series.energy
    assert judge(series, week).watts == WASHER_BY_ENERGY


async def test_energy_when_power_stops_yesterday(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test power that stopped yesterday morning leaves the week to energy.

    It does not cover the week, even with yesterday's first hours there.
    """
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.washer_energy"]
    rows = _home_rows(
        week,
        sensor__washer_power=_hours(
            week,
            lambda day, hour: None if day == YESTERDAY and hour > GAP_HOUR else 5.0,
        ),
        sensor__washer_energy=_hours(week, _steady(WASHER_ENERGY)),
    )

    series = meter_series(meter, rows, week)

    assert series.energy
    assert judge(series, week).watts == WASHER_BY_ENERGY


async def test_never_mixed_hour_by_hour(hass: HomeAssistant, week: list[Day]) -> None:
    """Test power with hours missing is not filled in with energy."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.washer_energy"]
    rows = _home_rows(
        week,
        sensor__washer_power=_hours(week, _missing(_steady(5.0), {1, 3, 5})),
        sensor__washer_energy=_hours(week, _steady(WASHER_ENERGY)),
    )

    assert judge(meter_series(meter, rows, week), week).reason == REASON_GAPS


async def test_coarse(hass: HomeAssistant, week: list[Day]) -> None:
    """Test an energy meter with an hour of nothing on a day it used some."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.fridge_energy"]
    rows = _home_rows(
        week, sensor__fridge_energy=_hours(week, _with_low((0.0,) * 7, other=0.05))
    )

    answer = judge(meter_series(meter, rows, week), week)

    assert answer.reason == REASON_COARSE
    assert answer.lows == (0.0,) * 7


async def test_a_plug_off_at_night_is_0_watts(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test an energy meter in small steps that reads 0: it was off, 0 W."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.fridge_energy"]

    def off_at_night(_day: int, hour: int) -> float:
        if hour == LOW_HOUR:
            return 0.0
        if abs(hour - LOW_HOUR) == 1:
            return PLUG_FADING
        return 0.05

    rows = _home_rows(week, sensor__fridge_energy=_hours(week, off_at_night))

    answer = judge(meter_series(meter, rows, week), week)

    assert answer.reason is None
    assert answer.watts == 0.0


async def test_a_plug_counting_in_10_wh_is_not_coarse(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a step of exactly 10 Wh, as a difference of two sums, is not coarse.

    1.23 minus 1.22 kWh is 10.000000000000009 Wh in floating point.
    """
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.fridge_energy"]

    def off_at_night(_day: int, hour: int) -> float:
        if hour == LOW_HOUR:
            return 0.0
        if abs(hour - LOW_HOUR) == 1:
            return 1.23 - 1.22
        return 0.05

    rows = _home_rows(week, sensor__fridge_energy=_hours(week, off_at_night))

    answer = judge(meter_series(meter, rows, week), week)

    assert answer.reason is None
    assert answer.watts == 0.0


async def test_a_pulse_meter_is_coarse(hass: HomeAssistant, week: list[Day]) -> None:
    """Test a meter counting whole kWh: its hour of 0 says nothing."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.fridge_energy"]
    pulses = _hours(week, lambda _day, hour: PULSE if hour % 2 else 0.0)
    rows = _home_rows(week, sensor__fridge_energy=pulses)

    answer = judge(meter_series(meter, rows, week), week)

    assert answer.reason == REASON_COARSE


async def test_the_home_counts_in_its_coarsest_step(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a home of 0 at night from a fine grid meter and a coarse sun.

    The grid counts in 5 Wh, the sun in 200 Wh. The home's hour of 0 is
    only as sure as the sun's step, so it says nothing: coarse.
    """
    _ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__grid_import=_hours(
            week,
            lambda _day, hour: {LOW_HOUR: 0.0, LOW_HOUR + 1: FINE_STEP}.get(
                hour, GRID_IN
            ),
        ),
        sensor__grid_export=_hours(
            week, lambda _day, hour: 0.0 if hour == LOW_HOUR else GRID_OUT
        ),
        sensor__solar_energy=_hours(
            week, lambda _day, hour: 0.0 if hour == LOW_HOUR else SOLAR
        ),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["home"]["reason"] == REASON_COARSE


async def test_a_power_meter_at_0_is_not_coarse(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a plug that is off at night: 0 W, a number, said by power."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.washer_energy"]
    rows = _home_rows(
        week, sensor__washer_power=_hours(week, _with_low((0.0,) * 7, other=50.0))
    )

    answer = judge(meter_series(meter, rows, week), week)

    assert answer.reason is None
    assert answer.watts == 0.0


async def test_a_day_that_went_down_does_not_count(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test an hour going down takes its day out, and two days still leave five."""
    _ids, energy = await _home(hass)
    meter = energy.meters["sensor.fridge_energy"]

    def down_on(days: set[int]) -> Value:
        return lambda day, hour: -0.01 if day in days and hour == GAP_HOUR else 0.02

    twice = judge(
        meter_series(
            meter,
            _home_rows(week, sensor__fridge_energy=_hours(week, down_on({0, 6}))),
            week,
        ),
        week,
    )
    three_times = judge(
        meter_series(
            meter,
            _home_rows(week, sensor__fridge_energy=_hours(week, down_on({0, 2, 6}))),
            week,
        ),
        week,
    )

    assert twice.reason is None
    assert twice.watts == WATTS["sensor.fridge_energy"]
    assert twice.lows[0] is None
    assert twice.lows[6] is None
    # Seven full days, three of them went down: that, not gaps.
    assert three_times.reason == REASON_GOES_DOWN


async def test_a_meter_below_going_down_leaves_the_total(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a meter below another going down keeps its days in the total.

    The fridge goes down on two days, the dishwasher on two others: each
    has five days left. The total adds the kitchen group above them, which
    went down on none, so it keeps all seven. Their rooms lose those days.
    """
    _ids, energy = await _home(hass)

    def down_on(days: set[int], kwh: float) -> Value:
        return lambda day, hour: -0.01 if day in days and hour == GAP_HOUR else kwh

    rows = _home_rows(
        week,
        sensor__fridge_energy=_hours(week, down_on({0, 1}, 0.02)),
        sensor__dishwasher_power={},
        sensor__dishwasher_energy=_hours(week, down_on({2, 3}, 0.03)),
    )

    found = always_on(energy, rows, week)

    assert found.meters["sensor.fridge_energy"].watts is not None
    assert found.meters["sensor.dishwasher_energy"].watts is not None
    assert found.placed.reason is None
    assert found.placed.watts == PLACED
    assert all(low is not None for low in found.placed.lows)


# The home, its rooms and its devices.


@pytest.mark.parametrize(("older", "reason"), [(True, None), (False, REASON_TOO_NEW)])
async def test_a_home_back_from_days_without_rows(
    hass: HomeAssistant,
    week: list[Day],
    older: bool,  # noqa: FBT001
    reason: str | None,
) -> None:
    """Test sources without rows the day before and the week's first day.

    With a row before, they are old, and their six full days tell. Without,
    the home is new.
    """
    _ids, energy = await _home(hass)
    back = {
        statistic_id: _hours(week, _starting(_steady(kwh), 1))
        for statistic_id, kwh in (
            ("sensor__grid_import", GRID_IN),
            ("sensor__grid_export", GRID_OUT),
            ("sensor__solar_energy", SOLAR),
        )
    }
    rows = replace(
        _home_rows(week, **back),
        older=frozenset(
            {"sensor.grid_import", "sensor.grid_export", "sensor.solar_energy"}
        )
        if older
        else frozenset(),
    )

    found = always_on(energy, rows, week)

    assert found.home.reason == reason
    if older:
        assert found.home.watts == pytest.approx(HOME)


async def test_a_meter_without_a_number_is_a_part_missing(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a meter without a number sets `part_missing`, and nothing more.

    `not_placed` is the home's always on beyond what the meters' always on
    adds up to: two medians. Counted, a meter can change which days are
    full, so a meter left out bounds neither number: the answer says a part
    is missing, no more. The heater is lowest at another hour than the
    rest, so the medians do not simply add up.
    """
    _ids, energy = await _home(hass)

    def heater(day: int, hour: int) -> float:
        """Return its kWh an hour: lowest at 15:00, not at 03:00 like the rest."""
        return STEADY_LOWS[day] / 1000 if day >= 0 and hour == LOW_HOUR + 12 else 0.15

    told = always_on_answer(
        energy,
        always_on(
            energy,
            _home_rows(week, sensor__heater_energy=_hours(week, heater)),
            week,
        ),
        frozenset(),
    )
    short = always_on_answer(
        energy,
        always_on(
            energy,
            _home_rows(
                week,
                sensor__heater_energy=_hours(
                    week, _missing(_steady(0.09), {0, 1, 2, 3})
                ),
            ),
            week,
        ),
        frozenset(),
    )

    assert not told["part_missing"]
    assert short["part_missing"]
    assert short["placed"] <= told["placed"]
    assert short["not_placed"] >= told["not_placed"]


async def test_rooms_placed_and_not_placed(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test each room gets the rest of its meters, the home from the sources.

    The kitchen group hangs in the meter cupboard and holds the dishwasher
    and the fridge in the kitchen: the kitchen gets those two, the cupboard
    only the rest. What the meters place is the meters at the top.
    """
    ids, energy = await _home(hass)

    answer = always_on_answer(
        energy, always_on(energy, _home_rows(week), week), frozenset()
    )

    rooms = {room["area"]: room for room in answer["rooms"]}
    assert rooms[ids["Kitchen"]]["watts"] == KITCHEN
    assert rooms[ids["Meter cupboard"]]["watts"] == CUPBOARD
    assert rooms[ids["Office"]]["watts"] == WATTS["sensor.heater_energy"]
    assert answer["home"]["watts"] == HOME
    assert answer["placed"] == PLACED
    assert answer["not_placed"] == HOME - PLACED
    assert not answer["part_missing"]
    assert answer["without_number"] == []
    assert answer["days"][0] == "2026-11-13"
    assert answer["days"][-1] == "2026-11-19"
    # Biggest first.
    assert [room["watts"] for room in answer["rooms"]] == sorted(
        (room["watts"] for room in answer["rooms"]), reverse=True
    )
    assert [device["device"] for device in answer["devices"][:2]] == [
        ids["Kitchen group"],
        ids["Heater"],
    ]


async def test_a_room_is_the_median_of_its_sum(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a room adds its meters hour by hour first, then takes the lows.

    The dishwasher is lowest at 03:00 and the fridge at 15:00. Their medians
    add up to 10 W; the kitchen never went under 60 W.
    """
    ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__dishwasher_power=_hours(week, _with_low((5.0,) * 7, other=55.0)),
        sensor__fridge_energy=_hours(
            week, lambda _day, hour: 0.005 if hour == GAP_HOUR else 0.055
        ),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    rooms = {room["area"]: room for room in answer["rooms"]}
    assert rooms[ids["Kitchen"]]["watts"] == KITCHEN_SUMMED


async def test_a_meter_without_a_number_makes_the_bounds(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test a meter too new: placed at least, not placed at most, its room too."""
    ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__heater_energy=_hours(week, _starting(_steady(0.09), 4)),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["without_number"] == [
        {
            "device": ids["Heater"],
            "statistic": "sensor.heater_energy",
            "reason": REASON_TOO_NEW,
        }
    ]
    assert answer["placed"] == PLACED - WATTS["sensor.heater_energy"]
    assert answer["part_missing"]
    rooms = {room["area"]: room for room in answer["rooms"]}
    assert rooms[ids["Office"]]["watts"] is None
    assert rooms[ids["Office"]]["reason"] == REASON_TOO_NEW
    assert rooms[ids["Office"]]["part_missing"]
    assert not rooms[ids["Laundry"]]["part_missing"]
    heater = next(row for row in answer["devices"] if row["device"] == ids["Heater"])
    assert heater["from"] == "2026-11-24"


async def test_a_part_without_a_number_stays_in_its_parent(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test the fridge without a number: its use stays in the kitchen group's rest.

    The cupboard then holds what the fridge never lets go off, and the
    kitchen is short of it.
    """
    ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__fridge_energy=_hours(week, _missing(_steady(0.02), {1, 3, 5})),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    rooms = {room["area"]: room for room in answer["rooms"]}
    assert rooms[ids["Meter cupboard"]]["watts"] == CUPBOARD_WITH_FRIDGE
    assert rooms[ids["Kitchen"]]["watts"] == DISHWASHER
    assert rooms[ids["Kitchen"]]["part_missing"]
    assert answer["placed"] == PLACED


async def test_the_home_from_a_home_meter(hass: HomeAssistant, week: list[Day]) -> None:
    """Test a home meter is the home, whatever the grid says."""
    _ids, energy = await _home_with(
        hass,
        {"type": "home", "stat_energy_to": "sensor.home_meter"},
    )
    # The grid misses hours, which the home meter does not need.
    rows = _home_rows(
        week,
        sensor__home_meter=_hours(week, _steady(HOME_METER)),
        sensor__grid_import=_hours(week, _missing(_steady(GRID_IN), {0, 2, 4})),
    )

    found = always_on(energy, rows, week)

    assert found.home.watts == HOME_BY_METER


async def test_not_placed_is_never_below_0(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test meters that place more than the home: nothing is not placed."""
    _ids, energy = await _home_with(
        hass,
        {"type": "home", "stat_energy_to": "sensor.home_meter"},
    )
    rows = _home_rows(week, sensor__home_meter=_hours(week, _steady(SMALL_HOME_METER)))

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["placed"] == PLACED
    assert answer["not_placed"] == 0.0


async def test_a_parent_without_a_number_is_stepped_over(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test the kitchen group too new: its parts count at the top on their own."""
    ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__kitchen_group_power=_hours(week, _starting(_steady(100.0), 4)),
        sensor__kitchen_group_energy=_hours(week, _starting(_steady(0.1), 4)),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["placed"] == PLACED_WITHOUT_KITCHEN_GROUP
    assert answer["part_missing"]
    rooms = {room["area"]: room for room in answer["rooms"]}
    assert rooms[ids["Kitchen"]]["watts"] == KITCHEN
    assert rooms[ids["Meter cupboard"]]["reason"] == REASON_TOO_NEW


async def test_a_meter_inside_another_on_its_device_counts_once(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test the dishwasher's meters on the kitchen group's device: counted once."""
    ids, energy = await _home(hass)
    registry = er.async_get(hass)
    for entity_id in ("sensor.dishwasher_power", "sensor.dishwasher_energy"):
        registry.async_update_entity(entity_id, device_id=ids["Kitchen group"])
    energy = await async_get_xray_energy(hass).async_map()

    answer = always_on_answer(
        energy, always_on(energy, _home_rows(week), week), frozenset()
    )

    group = next(
        row for row in answer["devices"] if row["device"] == ids["Kitchen group"]
    )
    assert group["watts"] == WATTS["sensor.kitchen_group_power"]


async def test_a_source_missing_hours(hass: HomeAssistant, week: list[Day]) -> None:
    """Test the sun without rows on some hours: those hours are missing, not 0."""
    _ids, energy = await _home(hass)
    rows = _home_rows(
        week,
        sensor__solar_energy=_hours(week, _missing(_steady(SOLAR), {0, 2, 4})),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["home"]["reason"] == REASON_HOME_PARTS_MISSING
    assert answer["home_missing"] == ["sensor.solar_energy"]
    assert answer["not_placed"] is None


async def test_a_home_hour_below_zero_is_no_low(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test an hour the sources add up below zero: the day counts, the hour not.

    Like a solar meter that reports later than the grid's export: at noon
    the sum comes out below zero, and the energy dashboard shows 0. That 0
    is no use of the home, so it is no lowest hour, and no coarse meter.
    """
    _ids, energy = await _home(hass)
    noon = 12
    rows = _home_rows(
        week,
        sensor__grid_export=_hours(
            week,
            lambda _day, hour: GRID_IN + SOLAR + 0.1 if hour == noon else GRID_OUT,
        ),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["home"]["reason"] is None
    assert answer["home"]["watts"] == HOME


async def test_every_source_missing_the_same_hours(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test no source at all for some hours: gaps, nobody to name."""
    _ids, energy = await _home(hass)

    def asleep(watts: float) -> dict[float, float]:
        return _hours(week, _missing(_steady(watts), {0, 2, 4}))

    rows = _home_rows(
        week,
        sensor__grid_import=asleep(GRID_IN),
        sensor__grid_export=asleep(GRID_OUT),
        sensor__solar_energy=asleep(SOLAR),
    )

    answer = always_on_answer(energy, always_on(energy, rows, week), frozenset())

    assert answer["home"]["reason"] == REASON_GAPS
    assert answer["home_missing"] == []


async def test_a_source_set_up_as_a_device_uses_nothing(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test the grid set up as a device too is no user, nowhere."""
    ids, energy = await _home_with(
        hass, device={"stat_consumption": "sensor.grid_import"}
    )

    answer = always_on_answer(
        energy, always_on(energy, _home_rows(week), week), frozenset()
    )

    assert ids["Grid meter"] not in {row["device"] for row in answer["devices"]}
    assert answer["placed"] == PLACED


async def test_without_energy_settings(hass: HomeAssistant, week: list[Day]) -> None:
    """Test no energy settings: no number anywhere, and why."""
    _ = week
    async_set_up_home(hass)
    energy = await async_get_xray_energy(hass).async_map()

    answer = always_on_answer(energy, await async_always_on(hass, energy), frozenset())

    assert not answer["set_up"]
    assert answer["home"]["reason"] == REASON_NO_SETTINGS
    assert answer["placed"] is None
    assert answer["devices"] == []
    assert len(answer["days"]) == len(STEADY_LOWS)


async def test_a_recorder_that_cannot_answer(
    hass: HomeAssistant, week: list[Day]
) -> None:
    """Test no recorder to ask: nothing is known, nothing is 0 W."""
    _ = week
    _ids, energy = await _home(hass)

    answer = always_on_answer(energy, await async_always_on(hass, energy), frozenset())

    assert not answer["statistics"]
    assert answer["home"]["reason"] == REASON_NO_STATISTICS
    assert answer["placed"] is None
    assert all(row["watts"] is None for row in answer["devices"])


async def _home_with(
    hass: HomeAssistant,
    source: dict[str, Any] | None = None,
    device: dict[str, Any] | None = None,
) -> tuple[dict[str, str], EnergyMap]:
    """Set the home up with another source or device in its settings."""
    ids = async_set_up_home(hass)
    preferences = {
        **PREFERENCES,
        "energy_sources": [
            *PREFERENCES["energy_sources"],
            *([source] if source else []),
        ],
        "device_consumption": [
            *PREFERENCES["device_consumption"],
            *([device] if device else []),
        ],
    }
    await async_set_energy_settings(hass, preferences)
    return ids, await async_get_xray_energy(hass).async_map()


# Meant to be on.


async def test_meant_on_goes_after(hass: HomeAssistant, week: list[Day]) -> None:
    """Test a device meant to be on comes after the others, the biggest too."""
    ids, energy = await _home(hass)
    async_get_settings(hass).async_set_always_on_meant(ids["Kitchen group"], meant=True)

    meant = async_meant_on(hass, energy)
    answer = always_on_answer(energy, always_on(energy, _home_rows(week), week), meant)

    assert answer["devices"][-1]["device"] == ids["Kitchen group"]
    assert answer["devices"][-1]["meant_on"]
    assert answer["devices"][0]["device"] == ids["Heater"]
    assert not answer["devices"][0]["meant_on"]


async def test_on_the_skip_list_is_meant_on(hass: HomeAssistant) -> None:
    """Test a device Spook was told to stop telling about counts as meant on.

    On Spook's own skip list, or with Spook's label.
    """
    ids, energy = await _home(hass)
    settings = async_get_settings(hass)
    settings.async_add_exclusion("device", ids["Kitchen group"])
    label = lr.async_get(hass).async_create("Spook skips")
    settings.async_set_exclusion_label_id(label.label_id)
    dr.async_get(hass).async_update_device(
        ids["Washing machine"], labels={label.label_id}
    )

    meant = async_meant_on(hass, energy)

    assert ids["Kitchen group"] in meant
    assert ids["Washing machine"] in meant
    assert ids["Dishwasher"] not in meant


async def test_the_skip_list_and_spooks_label_tick(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a change of what Spook skips ticks energy, like saying meant on.

    A device on the skip list or off it, Spook's label set, and a device
    getting that label or losing it. Another kind on the skip list, or
    another label on a device, is not meant on: no tick. Stopped, nothing.
    """
    ids = async_set_up_home(hass)
    ticks: list[tuple[str | None, ...]] = []

    xray = SimpleNamespace(
        async_note_energy_changed=lambda areas: ticks.append(tuple(areas))
    )
    monkeypatch.setattr(xray_always_on, "async_get_xray", lambda _hass: xray)
    kept = async_get_always_on_rows(hass)
    settings = async_get_settings(hass)
    devices = dr.async_get(hass)
    labels = lr.async_get(hass)

    settings.async_add_exclusion("device", ids["Kitchen group"])
    assert len(ticks) == 1
    settings.async_add_exclusion("entity", "sensor.dishwasher_power")
    assert len(ticks) == 1

    spooks = labels.async_create("Spook skips")
    other = labels.async_create("Kitchen")
    settings.async_set_exclusion_label_id(spooks.label_id)
    assert len(ticks) == TWICE

    devices.async_update_device(ids["Washing machine"], labels={other.label_id})
    await hass.async_block_till_done()
    assert len(ticks) == TWICE

    devices.async_update_device(
        ids["Washing machine"], labels={other.label_id, spooks.label_id}
    )
    await hass.async_block_till_done()
    devices.async_update_device(ids["Washing machine"], labels=set())
    await hass.async_block_till_done()
    assert len(ticks) == TWICE + 2
    assert set(ticks) == {()}

    kept.async_stop()
    settings.async_add_exclusion("device", ids["Dishwasher"])
    assert len(ticks) == TWICE + 2


async def test_spooks_label_deleted_ticks(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test deleting Spook's label ticks: the devices with it are not meant on.

    Gone, the label is no label of Spook's any more by the time the devices
    lose it, so that alone tells nothing. Another label deleted: no tick.
    """
    ids = async_set_up_home(hass)
    ticks: list[tuple[str | None, ...]] = []
    xray = SimpleNamespace(
        async_note_energy_changed=lambda areas: ticks.append(tuple(areas))
    )
    monkeypatch.setattr(xray_always_on, "async_get_xray", lambda _hass: xray)
    settings = async_get_settings(hass)
    labels = lr.async_get(hass)
    spooks = labels.async_create("Spook skips")
    other = labels.async_create("Kitchen")
    settings.async_set_exclusion_label_id(spooks.label_id)
    dr.async_get(hass).async_update_device(
        ids["Washing machine"], labels={spooks.label_id, other.label_id}
    )
    await hass.async_block_till_done()
    async_get_always_on_rows(hass)

    labels.async_delete(other.label_id)
    await hass.async_block_till_done()
    assert not ticks

    labels.async_delete(spooks.label_id)
    await hass.async_block_till_done()
    assert ticks == [()]


async def test_a_removed_device_is_forgotten(hass: HomeAssistant) -> None:
    """Test a device meant to be on leaves the list once it is removed."""
    ids = async_set_up_home(hass)
    settings = async_get_settings(hass)
    settings.async_set_always_on_meant(ids["Kitchen group"], meant=True)
    settings.async_set_always_on_meant(ids["Dishwasher"], meant=True)
    stop = async_setup_forgetting_removed_devices(hass)

    dr.async_get(hass).async_remove_device(ids["Kitchen group"])
    await hass.async_block_till_done()
    stop()

    assert settings.always_on_meant == {ids["Dishwasher"]}


# Asking the recorder once a day.


@pytest.fixture
def asked(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, week: list[Day]
) -> list[WeekRows]:
    """Answer for the recorder with a whole week; return what it was asked."""
    asked: list[WeekRows] = []
    answers = {"complete": True}

    async def _ask(_hass: Any, _job: Any, _hass_again: Any, *_args: Any) -> WeekRows:
        rows = _home_rows(week)
        rows = WeekRows(
            power=rows.power, energy=rows.energy, complete=answers["complete"]
        )
        asked.append(rows)
        return rows

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)
    hass.data["_answers"] = answers
    return asked


async def test_asked_once_a_day(
    hass: HomeAssistant, asked: list[WeekRows], freezer: FrozenDateTimeFactory
) -> None:
    """Test the week is kept for the day, and asked again the next."""
    _ids, energy = await _home(hass)

    await async_always_on(hass, energy)
    freezer.tick(timedelta(hours=11))
    await async_always_on(hass, energy)
    assert len(asked) == 1

    freezer.tick(timedelta(hours=2))
    await async_always_on(hass, energy)
    assert len(asked) == TWICE


async def test_asked_again_until_yesterday_is_compiled(
    hass: HomeAssistant, asked: list[WeekRows], freezer: FrozenDateTimeFactory
) -> None:
    """Test a week without yesterday's last hour is kept ten minutes only."""
    _ids, energy = await _home(hass)
    hass.data["_answers"]["complete"] = False
    freezer.move_to(dt_util.start_of_local_day(TODAY) + timedelta(hours=1))

    await async_always_on(hass, energy)
    freezer.tick(timedelta(minutes=9))
    await async_always_on(hass, energy)
    assert len(asked) == 1

    freezer.tick(timedelta(minutes=2))
    await async_always_on(hass, energy)
    assert len(asked) == TWICE


async def test_a_late_hour_is_not_waited_for_all_day(
    hass: HomeAssistant, asked: list[WeekRows], freezer: FrozenDateTimeFactory
) -> None:
    """Test a week still without yesterday's last hour at six is kept the day.

    A meter that stopped yesterday afternoon never sends its last hour: the
    recorder is not asked every ten minutes until midnight for it.
    """
    _ids, energy = await _home(hass)
    hass.data["_answers"]["complete"] = False
    freezer.move_to(dt_util.start_of_local_day(TODAY) + timedelta(hours=6))

    await async_always_on(hass, energy)
    freezer.tick(timedelta(hours=1))
    await async_always_on(hass, energy)

    assert len(asked) == 1


def test_yesterday_compiled_for_each_statistic(week: list[Day]) -> None:
    """Test yesterday is compiled only once every statistic has its last hour.

    A power sensor that is current says nothing of an imported energy
    statistic that is late. A statistic silent all of yesterday is dead,
    not late, and is not waited for.
    """
    yesterday = week[-1]
    current = _hours(week, _steady(5.0))
    late = {
        start: kwh for start, kwh in current.items() if start < yesterday.end - 3600
    }
    dead = {start: kwh for start, kwh in current.items() if start < yesterday.start}
    # The rows go up to now: today's first hour is no stand-in for the last.
    late_but_today = {**late, yesterday.end: 5.0}

    assert yesterday_compiled([current], yesterday)
    assert not yesterday_compiled([current, late], yesterday)
    assert not yesterday_compiled([current, late_but_today], yesterday)
    assert yesterday_compiled([current, dead], yesterday)
    assert not yesterday_compiled([dead], yesterday)


async def test_asked_again_for_settings_saved(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test saved energy settings, even the same, ask the week again."""
    _ids, energy = await _home(hass)

    await async_always_on(hass, energy)
    async_dispatcher_send(hass, SIGNAL_ENERGY_SETTINGS_SAVED)
    await async_always_on(hass, energy)

    assert len(asked) == TWICE


async def test_asked_again_for_another_meter(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test a meter that changes is another question."""
    _ids, energy = await _home(hass)
    await async_always_on(hass, energy)

    # Another map, without the energy settings saved in between.
    meters = dict(energy.meters)
    del meters["sensor.heater_energy"]
    other = replace(energy, meters=meters)
    await async_always_on(hass, other)
    await async_always_on(hass, other)

    assert len(asked) == TWICE


async def test_asked_again_in_another_time_zone(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test another time zone has other days, so is another question."""
    _ids, energy = await _home(hass)
    await async_always_on(hass, energy)

    await hass.config.async_set_time_zone("Europe/London")
    await async_always_on(hass, energy)

    assert len(asked) == TWICE


async def test_meant_on_needs_no_new_question(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test meant to be on is put on after the kept week."""
    ids, energy = await _home(hass)
    found = await async_always_on(hass, energy)
    before = always_on_answer(energy, found, async_meant_on(hass, energy))

    async_get_settings(hass).async_set_always_on_meant(ids["Heater"], meant=True)
    found = await async_always_on(hass, energy)
    after = always_on_answer(energy, found, async_meant_on(hass, energy))

    assert len(asked) == 1
    assert before["devices"][1]["device"] == ids["Heater"]
    assert after["devices"][-1]["device"] == ids["Heater"]


async def test_always_on_today(
    hass: HomeAssistant, asked: list[WeekRows], freezer: FrozenDateTimeFactory
) -> None:
    """Test what always on came to since midnight: its watts times the hours.

    Today never waits for the week: the first ask starts the read and says
    nothing, the next one has it.
    """
    _ids, energy = await _home(hass)
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=HOURS_TODAY))

    first = async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day())
    await hass.async_block_till_done()
    then = async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day())

    assert first is None
    assert len(asked) == 1
    assert then == HOME * HOURS_TODAY / 1000


async def test_always_on_today_by_the_midnight_today_says(
    hass: HomeAssistant, asked: list[WeekRows], freezer: FrozenDateTimeFactory
) -> None:
    """Test midnight passing while Today was read: both speak of one day.

    Today says it counts from yesterday's midnight: always on comes to that
    whole day, not the few minutes of the new one.
    """
    _ = asked
    _ids, energy = await _home(hass)
    yesterday = dt_util.start_of_local_day(TODAY - timedelta(days=1))
    freezer.move_to(dt_util.start_of_local_day(TODAY) + timedelta(minutes=5))

    async_always_on_kwh_today(hass, energy, yesterday)
    await hass.async_block_till_done()

    assert async_always_on_kwh_today(hass, energy, yesterday) == HOME * A_DAY / 1000


async def test_always_on_today_on_a_day_of_25_hours(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test midnight passing on the day the clocks go back: 25 hours, not 24.

    Today's midnight and the next one share a time zone, and Python then
    subtracts them by the clock on the wall.
    """
    _ids, energy = await _home(hass)
    clocks_back = date(2026, 10, 25)
    week = await _week_in(hass, freezer, "Europe/Amsterdam", clocks_back)
    since = dt_util.start_of_local_day(clocks_back)
    freezer.move_to(dt_util.start_of_local_day(clocks_back + timedelta(days=1)))
    freezer.tick(timedelta(minutes=5))

    async def _ask(*_args: Any) -> WeekRows:
        return _home_rows(week)

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    async_always_on_kwh_today(hass, energy, since)
    await hass.async_block_till_done()

    assert async_always_on_kwh_today(hass, energy, since) == HOME * 25 / 1000


async def test_today_does_not_wait_for_a_slow_week(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a week that takes its time: today answers now, without it."""
    _ids, energy = await _home(hass)
    answer_now = asyncio.Event()
    asked: list[bool] = []

    async def _ask(*_args: Any) -> WeekRows:
        asked.append(True)
        await answer_now.wait()
        return _home_rows(week)

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    assert async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day()) is None
    assert async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day()) is None
    await asyncio.sleep(0)

    # One read under way, not one per ask.
    assert asked == [True]
    answer_now.set()
    await hass.async_block_till_done()
    assert (
        async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day())
        is not None
    )


async def test_today_with_a_week_that_fails(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a week the recorder does not answer: today says nothing, asks again."""
    _ = week
    _ids, energy = await _home(hass)
    asked: list[bool] = []

    async def _ask(*_args: Any) -> WeekRows:
        asked.append(True)
        raise RecorderDidNotAnswer

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    assert async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day()) is None
    await hass.async_block_till_done()
    assert async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day()) is None
    await hass.async_block_till_done()

    assert len(asked) == TWICE


async def test_two_asks_share_one_read(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test two asks while the week is read: one question for both."""
    _ids, energy = await _home(hass)
    answer_now = asyncio.Event()
    asked: list[bool] = []

    async def _ask(*_args: Any) -> WeekRows:
        asked.append(True)
        await answer_now.wait()
        return _home_rows(week)

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    both = asyncio.gather(async_always_on(hass, energy), async_always_on(hass, energy))
    await asyncio.sleep(0)
    answer_now.set()
    first, second = await both

    assert asked == [True]
    assert first.home.watts == pytest.approx(HOME)
    assert second.home.watts == pytest.approx(HOME)


async def test_a_read_from_before_settings_saved_is_not_kept(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test settings saved while the week is read: that read answers, once."""
    _ids, energy = await _home(hass)
    answer_now = asyncio.Event()
    asked: list[bool] = []

    async def _ask(*_args: Any) -> WeekRows:
        asked.append(True)
        await answer_now.wait()
        return _home_rows(week)

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    reading = hass.async_create_task(async_always_on(hass, energy))
    await asyncio.sleep(0)
    async_dispatcher_send(hass, SIGNAL_ENERGY_SETTINGS_SAVED)
    answer_now.set()
    await reading
    await async_always_on(hass, energy)

    assert len(asked) == TWICE


async def test_a_failed_read_reaches_every_ask(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a read that breaks: both asks hear it, and it is not kept."""
    _ = week
    _ids, energy = await _home(hass)
    asked: list[bool] = []

    async def _ask(*_args: Any) -> WeekRows:
        asked.append(True)
        await asyncio.sleep(0)
        msg = "the database is gone"
        raise OSError(msg)

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    results = await asyncio.gather(
        async_always_on(hass, energy),
        async_always_on(hass, energy),
        return_exceptions=True,
    )
    with pytest.raises(OSError, match="the database is gone"):
        await async_always_on(hass, energy)

    assert [type(result) for result in results] == [OSError, OSError]
    assert len(asked) == TWICE


async def test_always_on_today_without_a_home(hass: HomeAssistant) -> None:
    """Test no number for the home: none for today either, not 0 kWh."""
    _ids, energy = await _home(hass)

    assert async_always_on_kwh_today(hass, energy, dt_util.start_of_local_day()) is None


# The tool.


async def _call(hass: HomeAssistant, **tool_args: Any) -> ToolResult:
    """Call the tool the way Home Assistant would."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)
    name = "spook__xray_always_on"
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    return await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=Context(),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


async def test_the_tool(hass: HomeAssistant, asked: list[WeekRows]) -> None:
    """Test the home, the rooms by name, and the three lists."""
    _ = asked
    ids, energy = await _home(hass)
    _ = energy
    async_get_settings(hass).async_set_always_on_meant(ids["Kitchen group"], meant=True)

    result = await _call(hass)

    assert not result.error, result.data
    data = result.data
    assert data["home"] == {"watts": HOME, "kwh_a_day": 12.0}
    assert data["placed"] == PLACED
    assert data["not_placed"] == HOME - PLACED
    assert "spook__energy_gaps" in data["hint"]
    assert data["rooms"][0]["area"] == "Office"
    assert data["always_on"][0]["name"] == "Heater"
    assert data["meant_on"][0]["name"] == "Kitchen group"
    assert data["meant_on_total"] == 1
    assert data["cannot_tell_total"] == 0
    assert "money" not in str(data)


async def test_the_tool_by_floor(hass: HomeAssistant, asked: list[WeekRows]) -> None:
    """Test each floor: the sum of its rooms, a day of it too, never measured."""
    _ = asked
    ids, _energy = await _home(hass)
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    # Nothing measures in the bathroom: upstairs has no part missing for it.
    for name in ("Office", "Kitchen", "Bathroom"):
        ar.async_get(hass).async_update(ids[name], floor_id=upstairs.floor_id)

    result = await _call(hass)

    data = result.data
    rooms = {room["area"]: room for room in data["rooms"]}
    floor, *rest = data["floors"]
    assert floor["name"] == "Upstairs"
    assert floor["watts"] == pytest.approx(
        rooms["Office"]["watts"] + rooms["Kitchen"]["watts"]
    )
    assert floor["kwh_a_day"] == round(floor["watts"] * 24 / 1000, 2)
    assert floor["part_missing"] is False
    assert "Bathroom" not in floor["rooms"]
    assert "at_least" not in floor
    # The rooms on no floor, so every room is on one row.
    assert [row["id"] for row in rest] == [None]
    assert sum(len(row["rooms"]) for row in data["floors"]) == len(data["rooms"])


async def test_the_tool_cuts_at_the_limit(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test each list is cut at the limit, its total counts them all."""
    _ = asked
    await _home(hass)

    result = await _call(hass, limit=TWICE)

    assert len(result.data["always_on"]) == TWICE
    assert result.data["devices_total"] == DEVICES


async def test_the_tool_says_why_it_cannot_tell(
    hass: HomeAssistant, week: list[Day], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a device without a number: in `cannot_tell`, with the reason in words."""
    await _home(hass)
    rows = _home_rows(
        week,
        sensor__heater_energy=_hours(week, _starting(_steady(0.09), 4)),
    )

    async def _ask(*_args: Any) -> WeekRows:
        return rows

    monkeypatch.setattr(xray_always_on, "recorder_can_answer", lambda _hass: True)
    monkeypatch.setattr(xray_always_on, "async_ask_in_time", _ask)

    result = await _call(hass, limit=1)

    assert result.data["cannot_tell_total"] == 1
    (heater,) = result.data["cannot_tell"]
    assert heater["name"] == "Heater"
    assert heater["reason"] == REASON_TOO_NEW
    assert "seven full days" in heater["says"]
    assert heater["from"] == "2026-11-24"
    assert result.data["part_missing"]


async def test_the_tool_for_one_room(
    hass: HomeAssistant, asked: list[WeekRows]
) -> None:
    """Test narrowing to a room: its room and its devices only."""
    _ = asked
    await _home(hass)

    result = await _call(hass, area="Kitchen")

    assert not result.error, result.data
    assert [room["area"] for room in result.data["rooms"]] == ["Kitchen"]
    assert {row["name"] for row in result.data["always_on"]} == {
        "Dishwasher",
        "Fridge",
    }
    assert "home" not in result.data

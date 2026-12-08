"""Tests for the spook__adjust_statistic tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import threading
import time
from typing import TYPE_CHECKING, Any, override
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder import statistics as recorder_statistics
from homeassistant.components.recorder.db_schema import StatisticsShortTerm
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import (
    async_import_statistics,
    statistics_during_period,
)
from homeassistant.components.recorder.tasks import AdjustStatisticsTask, RecorderTask
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer
from custom_components.spook.ectoplasms.recorder.tools import adjust_statistic
from custom_components.spook.ectoplasms.recorder.tools.adjust_statistic import (
    _STILL_LANDING,
    ALL_HOURS,
    SAME_HOUR_OF_DAY,
    UNDO_JUMP,
    _hour_of_day,
    _typical,
)
import pytest
from tests.ectoplasms.recorder.tools.conftest import async_add_statistics

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.recorder.tools.conftest import CallTool

_NAME = "spook__adjust_statistic"
_METER = "sensor.energy_meter"

#: How many hours of statistics the meter gets, and what a normal one adds.
_HOURS = 48
_TYPICAL = 1.0

#: Hours back from now: one that leapt, and one that dropped.
_LEAPT = 10
_LEAP = 500.0
_DROPPED = 20
_DROP = -20.0

#: Which question to the recorder reads the hour back: after the preview,
#: and the read of the confirm.
_READ_BACK = 3

#: The hour after the hours missing, the way they are while Home
#: Assistant is off.
_GAP_END = 30

#: The hours the hour after the gap covers: five missing, and its own.
_COVERED = 6

#: How many times the recorder fails an adjustment before it lands, in the
#: test of the tries it queues again.
_TRIES_THAT_FAIL = 4

#: How many jumps the listing test asks for.
_LISTED = 3

#: An adjustment that takes the leap down to one kWh.
_TAKE_OFF = -499.0

#: Where in the hour of the leap the five-minute statistics have it.
_LEAP_AT = timedelta(minutes=15)

#: The oldest five minutes the recorder still keeps: in the hour before
#: the leap, so the recorder counts their change from 0.
_OLDEST_AT = timedelta(minutes=30)

#: A solar meter: what it makes per hour in daylight, and when that is, in
#: the home's time zone. Nothing the rest of the day, so most hours make
#: nothing.
_SOLAR_DAYS = 10
_SUNNY = 2.0
_DAYLIGHT = range(10, 16)
_NOON = 12

_METADATA: dict[str, Any] = {
    "mean_type": StatisticMeanType.NONE,
    "has_sum": True,
    "name": None,
    "source": "recorder",
    "statistic_id": _METER,
    "unit_class": "energy",
    "unit_of_measurement": "kWh",
}


#: The hour a test counts back from. Taken once per test: a test that
#: runs over the top of the hour would otherwise point at the hour next
#: to the one its meter has.
_top_of_the_hour = dt_util.utcnow()


@pytest.fixture(autouse=True)
def _one_hour_per_test() -> None:
    """Fix the hour this test counts back from."""
    global _top_of_the_hour  # noqa: PLW0603 # pylint: disable=global-statement
    _top_of_the_hour = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)


def _hour(hours_ago: int) -> datetime:
    """Return the start of the hour this many hours ago, in UTC."""
    return _top_of_the_hour - timedelta(hours=hours_ago)


def _hours_ago_at(local_hour: int, at_least: int) -> int:
    """Return the hours back to the first hour at that hour of the day, in the home.

    Looked for over two days: a day of 25 hours, when the clocks go back,
    can have one hour of the day twice and another not at all.
    """
    found = [
        hours_ago
        for hours_ago in range(at_least, at_least + 48)
        if dt_util.as_local(_hour(hours_ago)).hour == local_hour
    ]
    assert found, f"No {local_hour}:00 in the two days from {at_least} hours ago"
    return found[0]


def _change(hours_ago: int) -> float:
    """Return what the meter added in the hour this many hours ago."""
    return {_LEAPT: _LEAP, _DROPPED: _DROP}.get(hours_ago, _TYPICAL)


def _sum_at(hours_ago: int) -> float:
    """Return the sum of the meter at the end of the hour this many hours ago."""
    return sum(_change(hour) for hour in range(_HOURS, hours_ago - 1, -1))


async def _async_import_meter(
    hass: HomeAssistant,
    hours: int,
    change: Callable[[int], float],
    starting_sum: float = 0.0,
    missing: range = range(0),
) -> str:
    """Put an energy meter in, with this change for each hour this many hours ago.

    The hours missing get no statistics, the way they do while Home
    Assistant is off, while the meter counts on.
    """
    hass.states.async_set(
        _METER,
        "1000",
        {
            "unit_of_measurement": "kWh",
            "device_class": "energy",
            "state_class": "total_increasing",
        },
    )

    rows = []
    total = starting_sum
    for hours_ago in range(hours, 0, -1):
        total += change(hours_ago)
        if hours_ago not in missing:
            rows.append({"start": _hour(hours_ago), "state": total, "sum": total})

    async_import_statistics(hass, _METADATA, rows)
    await async_wait_recording_done(hass)
    return _METER


@pytest.fixture
async def meter(hass: HomeAssistant) -> str:
    """Return an energy meter with a leap and a drop in its statistics."""
    return await _async_import_meter(hass, _HOURS, _change)


@pytest.fixture
async def five_minutes(hass: HomeAssistant, meter: str) -> str:
    """Return the meter, with five-minute statistics of the leap and the hour before.

    The leap is at a quarter past. Of the hour before, only the last half
    hour is kept, the way the recorder purges old five minutes.
    """
    before, leapt = _hour(_LEAPT + 1), _hour(_LEAPT)
    leap_minute = _LEAP_AT.seconds // 60

    rows = [
        {"start": before + timedelta(minutes=minute), "sum": _sum_at(_LEAPT + 2)}
        for minute in range(_OLDEST_AT.seconds // 60, 55, 5)
    ]
    rows.append({"start": before + timedelta(minutes=55), "sum": _sum_at(_LEAPT + 1)})
    rows.extend(
        {
            "start": leapt + timedelta(minutes=minute),
            "sum": _sum_at(_LEAPT + 1)
            + (_LEAP - _TYPICAL if minute >= leap_minute else 0),
        }
        for minute in range(0, 55, 5)
    )
    rows.append({"start": leapt + timedelta(minutes=55), "sum": _sum_at(_LEAPT)})
    for row in rows:
        row["state"] = row["sum"]

    get_instance(hass).async_import_statistics(_METADATA, rows, StatisticsShortTerm)
    await async_wait_recording_done(hass)
    return meter


@pytest.fixture
async def solar_meter(hass: HomeAssistant) -> str:
    """Return a solar meter with a leap at the last noon a day or more ago."""
    noon = _hours_ago_at(_NOON, 24)

    def _sunny(hours_ago: int) -> float:
        if hours_ago == noon:
            return _LEAP
        if dt_util.as_local(_hour(hours_ago)).hour in _DAYLIGHT:
            return _SUNNY
        return 0.0

    await _async_import_meter(hass, _SOLAR_DAYS * 24, _sunny)
    return _hour(noon).isoformat()


@pytest.fixture
def recorder_held() -> Iterator[threading.Event]:
    """Hold the recorder at an adjustment until the event returned is set.

    The way a recorder busy with a big database takes its time.
    """
    release = threading.Event()
    adjust = AdjustStatisticsTask.run

    def _run(task: AdjustStatisticsTask, instance: Any) -> None:
        release.wait(10)
        adjust(task, instance)

    with patch.object(AdjustStatisticsTask, "run", _run):
        try:
            yield release
        finally:
            release.set()


async def _async_let_go(hass: HomeAssistant, statistic_id: str) -> None:
    """Wait for every barrier a statistic is held by, until it is let go.

    After a barrier passed, it is held by the next one a few times: a try
    the recorder queued again is behind the one before.
    """
    while (barrier := hass.data.get(_STILL_LANDING, {}).get(statistic_id)) is not None:
        await asyncio.wait_for(barrier, 10)
        await hass.async_block_till_done()


async def _async_change_in(
    hass: HomeAssistant, hours_ago: int, five_minutes: timedelta | None = None
) -> float:
    """Return the change the database holds for one hour, or five minutes of it."""
    start, length, period = _hour(hours_ago), timedelta(hours=1), "hour"
    if five_minutes is not None:
        start, length, period = start + five_minutes, timedelta(minutes=5), "5minute"

    rows = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        start,
        start + length,
        {_METER},
        period,
        None,
        {"change"},
    )
    return rows[_METER][0]["change"]


async def test_the_jumps_come_furthest_from_typical_first(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the leap comes first, the drop second, and nothing is changed."""
    result = await call(_NAME, hass_admin_user, statistic_id=meter, limit=_LISTED)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_changed"
    assert data["unit"] == "kWh"
    # Not the first hour: the recorder counts its change from 0.
    assert data["total_hours"] == _HOURS - 1

    jumps = data["jumps"]
    assert len(jumps) == _LISTED
    assert jumps[0]["start"] == _hour(_LEAPT).isoformat()
    assert jumps[0]["change"] == _LEAP
    assert jumps[0]["times_typical"] == _LEAP / _TYPICAL
    # Two days of hours: too few of the same hour of the day.
    assert jumps[0]["typical_change_in_window"] == _TYPICAL
    assert jumps[0]["typical_from"] == ALL_HOURS
    assert jumps[1]["start"] == _hour(_DROPPED).isoformat()
    assert jumps[1]["change"] == _DROP
    assert jumps[2]["change"] == _TYPICAL

    assert await _async_change_in(hass, _LEAPT) == _LEAP


async def test_a_statistic_without_a_sum_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a measurement, with a mean and no sum, has nothing to adjust."""
    await async_add_statistics(hass, "sensor.temperature", "°C")

    result = await call(_NAME, hass_admin_user, statistic_id="sensor.temperature")

    assert result.error
    assert "has no sum" in result.data["error"]


async def test_an_unknown_statistic_is_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a statistic ID the database does not hold is said so."""
    result = await call(_NAME, hass_admin_user, statistic_id="sensor.nothing")

    assert result.error
    assert "no long-term statistics" in result.data["error"]


async def test_the_preview_shows_before_and_after(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the preview numbers, with nothing changed in the database."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=_TAKE_OFF,
    )

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_changed"
    assert data["confirm"]
    assert data["adjustment"] == _TAKE_OFF
    assert data["adjustment_unit"] == "kWh"
    assert data["hour"] == {
        "start": _hour(_LEAPT).isoformat(),
        "before": _LEAP,
        "after": 1.0,
    }

    # The sum at that hour: every hour up to and with it, the drop among them.
    at_hour = (_HOURS - _LEAPT - 1) * _TYPICAL + _LEAP + _DROP
    assert data["sum_at_hour"]["before"] == at_hour
    assert data["sum_at_hour"]["after"] == at_hour + _TAKE_OFF
    latest = at_hour + (_LEAPT - 1) * _TYPICAL
    assert data["latest_sum"] == {"before": latest, "after": latest + _TAKE_OFF}
    assert data["on_energy_dashboard"] == []

    assert await _async_change_in(hass, _LEAPT) == _LEAP


async def test_undo_jump_gives_the_hour_the_typical_change(
    call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test undo_jump works out typical minus the change of the hour."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=UNDO_JUMP,
    )

    assert not result.error
    data = result.data
    assert data["typical_change"] == _TYPICAL
    assert data["typical_from"] == ALL_HOURS
    assert data["adjustment"] == _TYPICAL - _LEAP
    assert data["hour"]["after"] == _TYPICAL


async def test_a_confirmed_adjustment_lands_and_is_read_back(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the hour gets the change the preview showed, and only that hour."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=UNDO_JUMP,
        confirm=True,
    )

    assert not result.error
    assert result.data["action"] == "adjusted"
    assert result.data["hour"]["after"] == _TYPICAL

    assert await _async_change_in(hass, _LEAPT) == _TYPICAL
    assert await _async_change_in(hass, _LEAPT - 1) == _TYPICAL
    assert await _async_change_in(hass, _LEAPT + 1) == _TYPICAL

    # Taken out, so it is no longer the biggest jump.
    jumps = await call(_NAME, hass_admin_user, statistic_id=meter, limit=1)
    assert jumps.data["jumps"][0]["change"] == _DROP


async def test_an_adjustment_in_another_unit_is_converted(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test Wh is shown and applied as kWh, the way the websocket takes it."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=-499000,
        unit="Wh",
        confirm=True,
    )

    assert not result.error
    assert result.data["hour"]["after"] == pytest.approx(1.0)
    assert await _async_change_in(hass, _LEAPT) == pytest.approx(1.0)


async def test_a_unit_that_does_not_convert_is_refused(
    call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test an adjustment in litres of an energy meter is refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=_TAKE_OFF,
        unit="L",
    )

    assert result.error
    assert "cannot be converted" in result.data["error"]


async def test_a_token_after_the_hour_changed_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test a confirm of a preview of an hour that changed since adjusts nothing."""
    preview = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=_TAKE_OFF,
    )

    # Someone else adjusted it meanwhile, like on Developer tools.
    get_instance(hass).async_adjust_statistics(meter, _hour(_LEAPT), -100, "kWh")
    await async_wait_recording_done(hass)

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=_TAKE_OFF,
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert "not what the preview" in result.data["error"]
    assert await _async_change_in(hass, _LEAPT) == _LEAP - 100


async def test_a_token_of_another_adjustment_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test a token is bound to the adjustment it previewed."""
    preview = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=_TAKE_OFF,
    )

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=-498,
        confirm=preview.data["confirm"],
    )

    assert result.error
    assert await _async_change_in(hass, _LEAPT) == _LEAP


@pytest.mark.parametrize(
    ("args", "words"),
    [
        ({"start_time": "yesterday", "adjustment": 1}, "is not a moment"),
        (
            {"start_time": "2026-12-01T14:03:00+00:00", "adjustment": 1},
            "five minutes",
        ),
        ({"adjustment": 1}, "takes both"),
        ({"start_time": "2026-12-01T14:00:00+00:00"}, "takes both"),
    ],
)
async def test_a_moment_or_adjustment_that_is_not_one_is_refused(
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    args: dict[str, object],
    words: str,
) -> None:
    """Test start_time and adjustment come together, on a statistics boundary."""
    result = await call(_NAME, hass_admin_user, statistic_id=meter, **args)

    assert result.error
    assert words in result.data["error"]


async def test_an_hour_without_statistics_is_refused(
    call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the hour that is still going has nothing to adjust yet."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(0).isoformat(),
        adjustment=-1,
    )

    assert result.error
    assert "once it is over" in result.data["error"]


async def test_a_non_admin_is_refused(
    call: CallTool, hass_read_only_user: MockUser, meter: str
) -> None:
    """Test only an administrator gets to look or adjust."""
    result = await call(_NAME, hass_read_only_user, statistic_id=meter)

    assert result.error
    assert "administrators" in result.data["error"]


async def test_undo_jump_of_a_solar_meter_takes_the_same_hour_of_the_day(
    call: CallTool, hass_admin_user: MockUser, solar_meter: str
) -> None:
    """Test a jump at noon gets what noon makes, not the night's nothing."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=solar_meter,
        adjustment=UNDO_JUMP,
    )

    assert not result.error
    data = result.data
    assert data["typical_change"] == _SUNNY
    assert data["typical_from"] == SAME_HOUR_OF_DAY
    assert data["hour"]["after"] == _SUNNY

    # The listing sets every hour against the same hour of the day too.
    jumps = await call(_NAME, hass_admin_user, statistic_id=_METER, limit=1)
    jump = jumps.data["jumps"][0]
    assert jump["start"] == solar_meter
    assert jump["typical_change_in_window"] == _SUNNY
    assert jump["typical_from"] == SAME_HOUR_OF_DAY
    assert jump["times_typical"] == _LEAP / _SUNNY


@pytest.mark.usefixtures("five_minutes")
async def test_the_preview_from_five_minutes_shows_them(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a start within the hour shows its five minutes, and they are in the token."""
    start_time = (_hour(_LEAPT) + _LEAP_AT).isoformat()

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=start_time,
        adjustment=UNDO_JUMP,
    )

    assert not result.error
    data = result.data
    assert data["start_time"] == start_time
    assert data["five_minutes"] == {
        "start": start_time,
        "before": _LEAP - _TYPICAL,
        "after": 0.0,
    }
    assert data["hour"]["after"] == _TYPICAL

    from_the_hour = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert "five_minutes" not in from_the_hour.data
    assert from_the_hour.data["adjustment"] == data["adjustment"]
    assert from_the_hour.data["confirm"] != data["confirm"]


async def test_a_token_after_the_five_minutes_changed_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, five_minutes: str
) -> None:
    """Test five minutes that changed, in an hour that did not, void the token."""
    start = _hour(_LEAPT) + _LEAP_AT
    args = {
        "statistic_id": five_minutes,
        "start_time": start.isoformat(),
        "adjustment": UNDO_JUMP,
    }
    preview = await call(_NAME, hass_admin_user, **args)

    # A hundred of the leap moved to the five minutes after: the hour is
    # the same, its five minutes are not.
    moved = _sum_at(_LEAPT + 1) + _LEAP - _TYPICAL - 100
    get_instance(hass).async_import_statistics(
        _METADATA,
        [{"start": start, "state": moved, "sum": moved}],
        StatisticsShortTerm,
    )
    await async_wait_recording_done(hass)

    result = await call(_NAME, hass_admin_user, **args, confirm=preview.data["confirm"])

    assert result.error
    assert "not what the preview" in result.data["error"]
    assert await _async_change_in(hass, _LEAPT) == _LEAP


async def test_an_adjustment_from_five_minutes_moves_both_tables(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, five_minutes: str
) -> None:
    """Test five minutes move from start_time on, hours from that hour on."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=five_minutes,
        start_time=(_hour(_LEAPT) + _LEAP_AT).isoformat(),
        adjustment=UNDO_JUMP,
        confirm=True,
    )

    assert not result.error
    assert result.data["action"] == "adjusted"

    # The five minutes before start_time are left as they were.
    before = _LEAP_AT - timedelta(minutes=5)
    assert await _async_change_in(hass, _LEAPT, before) == 0
    assert await _async_change_in(hass, _LEAPT, _LEAP_AT) == 0
    assert await _async_change_in(hass, _LEAPT, timedelta(minutes=55)) == _TYPICAL

    assert await _async_change_in(hass, _LEAPT) == _TYPICAL
    assert await _async_change_in(hass, _LEAPT + 1) == _TYPICAL


@pytest.mark.usefixtures("five_minutes")
async def test_five_minutes_no_longer_kept_are_refused(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a start within an hour whose five minutes are purged is refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=(_hour(_LEAPT - 1) + _LEAP_AT).isoformat(),
        adjustment=_TAKE_OFF,
    )

    assert result.error
    assert "not kept any more" in result.data["error"]


@pytest.mark.usefixtures("five_minutes")
async def test_the_oldest_five_minutes_kept_are_never_a_start(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the oldest five minutes, counted from 0, are not pointed at or previewed."""
    oldest = _hour(_LEAPT + 1) + _OLDEST_AT

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=oldest.isoformat(),
        adjustment=-1,
    )

    assert result.error
    assert "the oldest it still keeps" in result.data["error"]

    # Their change is the whole sum, so they would be the busiest five
    # minutes of their hour. The ones that did change are pointed at.
    listing = await call(_NAME, hass_admin_user, statistic_id=_METER, limit=_HOURS)
    hour = next(
        jump
        for jump in listing.data["jumps"]
        if jump["start"] == _hour(_LEAPT + 1).isoformat()
    )
    # The purge took the start of that hour, so where its change is, is
    # not known: nothing is pointed at.
    assert "five_minute_start" not in hour
    assert "five_minute_change" not in hour

    leap = next(
        jump
        for jump in listing.data["jumps"]
        if jump["start"] == _hour(_LEAPT).isoformat()
    )
    assert leap["five_minute_start"] == (_hour(_LEAPT) + _LEAP_AT).isoformat()
    assert leap["five_minute_change"] == _LEAP - _TYPICAL


async def test_an_adjustment_still_on_its_way_refuses_another(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_held: threading.Event,
) -> None:
    """Test a slow recorder does not get the same adjustment twice."""
    args = {
        "statistic_id": meter,
        "start_time": _hour(_LEAPT).isoformat(),
        "adjustment": UNDO_JUMP,
    }
    preview = await call(_NAME, hass_admin_user, **args)

    with patch.object(adjust_statistic, "ADJUSTMENT_TAKES_AT_MOST", 0.1):
        first = await call(
            _NAME, hass_admin_user, **args, confirm=preview.data["confirm"]
        )
    assert first.error
    assert "did not get to it" in first.data["error"]
    assert "may have landed" in first.data["error"]
    assert "Nothing was changed" not in first.data["error"]

    # The reads skip the recorder's queue: they would see the leap still.
    again = await call(_NAME, hass_admin_user, **args)
    assert again.error
    assert "has not done so yet" in again.data["error"]
    second = await call(_NAME, hass_admin_user, **args, confirm=preview.data["confirm"])
    assert second.error
    assert "has not done so yet" in second.data["error"]

    # Waited for itself: the recorder's own wait takes an empty queue for
    # done, the very thing this is about.
    recorder_held.set()
    await _async_let_go(hass, meter)

    assert await _async_change_in(hass, _LEAPT) == _TYPICAL
    after = await call(_NAME, hass_admin_user, **args)
    assert after.error
    assert "An adjustment of nothing" in after.data["error"]


async def test_an_adjustment_on_its_way_outlives_a_reload_of_spook(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_held: threading.Event,
) -> None:
    """Test a reload of Spook leaves the adjustment in the recorder's queue held.

    The hour reads the same until the recorder got to it, so the same token
    would adjust it twice.
    """
    args = {
        "statistic_id": meter,
        "start_time": _hour(_LEAPT).isoformat(),
        "adjustment": UNDO_JUMP,
    }
    preview = await call(_NAME, hass_admin_user, **args)

    with patch.object(adjust_statistic, "ADJUSTMENT_TAKES_AT_MOST", 0.1):
        first = await call(
            _NAME, hass_admin_user, **args, confirm=preview.data["confirm"]
        )
    assert first.error

    put_away = await llm_tools.async_setup_spook_tools(hass)
    put_away()
    await llm_tools.async_setup_spook_tools(hass)

    again = await call(_NAME, hass_admin_user, **args, confirm=preview.data["confirm"])
    assert again.error
    assert "has not done so yet" in again.data["error"]

    # Lets go of itself once the recorder got to it, and leaves nothing.
    recorder_held.set()
    await _async_let_go(hass, meter)

    assert _STILL_LANDING not in hass.data
    assert await _async_change_in(hass, _LEAPT) == _TYPICAL


async def test_an_adjustment_taken_off_the_queue_is_waited_for(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_held: threading.Event,
) -> None:
    """Test an empty queue is not taken for an adjustment that is done.

    The recorder takes a task off its queue before it works on it, so the
    queue is empty while the adjustment still runs.
    """
    with patch.object(get_instance(hass), "async_get_commit_future", return_value=None):
        adjusting = hass.async_create_task(
            call(
                _NAME,
                hass_admin_user,
                statistic_id=meter,
                start_time=_hour(_LEAPT).isoformat(),
                adjustment=UNDO_JUMP,
                confirm=True,
            )
        )
        await asyncio.wait({adjusting}, timeout=0.5)
        assert not adjusting.done()

        recorder_held.set()
        result = await adjusting

    assert not result.error
    assert result.data["action"] == "adjusted"


@pytest.fixture
def recorder_retries(recorder_held: threading.Event) -> Iterator[threading.Event]:
    """Have the recorder fail an adjustment once, and queue it again.

    What it does when adjust_statistics does not finish. The second try is
    held until the event returned is set.
    """
    adjust = AdjustStatisticsTask.run
    tries: list[AdjustStatisticsTask] = []

    def _run(task: AdjustStatisticsTask, instance: Any) -> None:
        tries.append(task)
        if len(tries) == 1:
            instance.queue_task(
                AdjustStatisticsTask(
                    task.statistic_id,
                    task.start_time,
                    task.sum_adjustment,
                    task.adjustment_unit,
                )
            )
            return
        adjust(task, instance)

    with patch.object(AdjustStatisticsTask, "run", _run):
        yield recorder_held


# A task does one thing, so it has one method.
# pylint: disable-next=too-few-public-methods
class _Gate(RecorderTask):
    """A task that holds the recorder until it is let through."""

    def __init__(self) -> None:
        """Hold until `through` is set."""
        self.through = threading.Event()

    @override
    def run(self, instance: Any) -> None:
        """Wait at the gate."""
        self.through.wait(10)


async def _async_confirm_behind_a_gate(
    hass: HomeAssistant, call: CallTool, user: MockUser, **args: Any
) -> asyncio.Task[Any]:
    """Confirm an adjustment while the recorder waits at a gate.

    Its queue then holds the adjustment and the barrier behind it, in that
    order, before the recorder gets to either. A try queued again by the
    recorder lands behind that barrier, the way it does on a busy recorder.
    """
    gate = _Gate()
    get_instance(hass).queue_task(gate)

    queued = asyncio.Event()
    queue = adjust_statistic.async_queue_adjustment

    def _queue(*queue_args: Any) -> asyncio.Future[None]:
        barrier = queue(*queue_args)
        queued.set()
        return barrier

    with patch.object(adjust_statistic, "async_queue_adjustment", _queue):
        confirming = hass.async_create_task(call(_NAME, user, **args, confirm=True))
        await asyncio.wait_for(queued.wait(), 10)

    gate.through.set()
    return confirming


async def test_an_adjustment_queued_again_is_waited_for(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_retries: threading.Event,
) -> None:
    """Test an adjustment the recorder queued again behind the barrier lands."""
    recorder_retries.set()

    confirming = await _async_confirm_behind_a_gate(
        hass,
        call,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=UNDO_JUMP,
    )
    result = await confirming

    assert not result.error
    assert result.data["action"] == "adjusted"
    assert await _async_change_in(hass, _LEAPT) == _TYPICAL
    assert _STILL_LANDING not in hass.data


async def test_an_adjustment_queued_again_is_held_past_the_wait(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_retries: threading.Event,
) -> None:
    """Test the statistic stays held until the recorder got to the second try."""
    args = {
        "statistic_id": meter,
        "start_time": _hour(_LEAPT).isoformat(),
        "adjustment": UNDO_JUMP,
    }

    with patch.object(adjust_statistic, "ADJUSTMENT_TAKES_AT_MOST", 2):
        confirming = await _async_confirm_behind_a_gate(
            hass, call, hass_admin_user, **args
        )
        first = await confirming
    assert first.error
    assert "got to the adjustment" in first.data["error"]
    assert "may have landed" in first.data["error"]
    assert "without confirm" in first.data["error"]

    # The barrier waited for passed, and the hour still reads as it was.
    second = await call(_NAME, hass_admin_user, **args, confirm=True)
    assert second.error
    assert "has not done so yet" in second.data["error"]

    recorder_retries.set()
    await _async_let_go(hass, meter)

    assert _STILL_LANDING not in hass.data
    assert await _async_change_in(hass, _LEAPT) == _TYPICAL


async def test_a_retry_after_the_wait_ran_out_is_still_held_for(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the tries the recorder queues again keep the statistic held.

    The recorder is busy past the wait. Then the adjustment fails on a
    locked database four times: each time the recorder waits a moment and
    queues it again, behind the barrier that passed. The statistic stays
    held until the fifth try landed.
    """
    tries: list[bool] = []
    fifth_try = threading.Event()
    at_the_fifth = threading.Event()
    adjust = recorder_statistics.adjust_statistics

    def _adjust(*args: Any) -> bool:
        tries.append(True)
        if len(tries) < _TRIES_THAT_FAIL + 1:
            # What it does after a retryable error: waits, and is not done.
            time.sleep(0.2)
            return False
        at_the_fifth.set()
        fifth_try.wait(10)
        return adjust(*args)

    gate = _Gate()
    get_instance(hass).queue_task(gate)
    with (
        patch.object(recorder_statistics, "adjust_statistics", _adjust),
        patch.object(adjust_statistic, "ADJUSTMENT_TAKES_AT_MOST", 0.5),
        patch.object(adjust_statistic, "_READ_AGAIN_AFTER", 0.05),
    ):
        result = await call(
            _NAME,
            hass_admin_user,
            statistic_id=meter,
            start_time=_hour(_LEAPT).isoformat(),
            adjustment=UNDO_JUMP,
            confirm=True,
        )
        assert result.error
        assert "did not get to it" in result.data["error"]

        # Four tries failed, every barrier before the fifth passed.
        gate.through.set()
        assert await hass.async_add_executor_job(at_the_fifth.wait, 10)
        await asyncio.sleep(0.5)
        assert meter in hass.data.get(_STILL_LANDING, {})

        fifth_try.set()
        await _async_let_go(hass, meter)

    assert len(tries) == _TRIES_THAT_FAIL + 1
    assert await _async_change_in(hass, _LEAPT) == _TYPICAL


async def test_a_read_back_that_fails_says_it_may_have_landed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the adjustment is not said to have changed nothing once it was asked."""
    asked = 0
    ask = adjust_statistic.async_ask_in_time

    async def _ask(hass: HomeAssistant, job: Callable[[], Any]) -> Any:
        nonlocal asked
        asked += 1
        if asked == _READ_BACK:
            reason = "the recorder is busy"
            raise RecorderDidNotAnswer(reason)
        return await ask(hass, job)

    with patch.object(adjust_statistic, "async_ask_in_time", _ask):
        result = await call(
            _NAME,
            hass_admin_user,
            statistic_id=meter,
            start_time=_hour(_LEAPT).isoformat(),
            adjustment=UNDO_JUMP,
            confirm=True,
        )

    assert result.error
    assert "may have landed" in result.data["error"]
    assert "without confirm" in result.data["error"]
    assert "Nothing was changed" not in result.data["error"]
    assert await _async_change_in(hass, _LEAPT) == _TYPICAL

    # Held until the hour shows it: it does.
    await _async_let_go(hass, meter)
    assert _STILL_LANDING not in hass.data


async def test_the_first_hour_is_never_a_jump_nor_a_start(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the first hour, counted from 0, is not listed, pointed at or previewed.

    The meter was at 5000 kWh when its statistics started, so that hour
    shows a change of the whole sum.
    """
    meter = await _async_import_meter(hass, _HOURS, _change, starting_sum=5000.0)

    listing = await call(_NAME, hass_admin_user, statistic_id=meter, limit=_LISTED)
    assert listing.data["total_hours"] == _HOURS - 1
    assert listing.data["jumps"][0]["start"] == _hour(_LEAPT).isoformat()
    assert _hour(_HOURS).isoformat() not in {
        jump["start"] for jump in listing.data["jumps"]
    }

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_HOURS).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert result.error
    assert "from 0: it is the first it holds" in result.data["error"]

    # Nor does it count for what is typical of the hours after it.
    preview = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert preview.data["typical_change"] == _TYPICAL


async def test_an_hour_after_missing_hours_is_set_against_all_of_them(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the hour after a gap counts as the usage of every hour it covers.

    Home Assistant was off for five hours, and the meter counted on: the
    hour after shows six hours of usage, which is no jump.
    """
    meter = await _async_import_meter(
        hass, _HOURS, _change, missing=range(_GAP_END + 1, _GAP_END + _COVERED)
    )

    listing = await call(_NAME, hass_admin_user, statistic_id=meter, limit=_HOURS)
    after_the_gap = next(
        jump
        for jump in listing.data["jumps"]
        if jump["start"] == _hour(_GAP_END).isoformat()
    )
    assert after_the_gap["change"] == _COVERED * _TYPICAL
    assert after_the_gap["hours_covered"] == _COVERED
    assert after_the_gap["times_typical"] == 1.0
    assert listing.data["jumps"][2]["start"] != _hour(_GAP_END).isoformat()

    # Nothing to undo: the typical change of every hour it covers.
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(_GAP_END).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert result.error
    assert "An adjustment of nothing" in result.data["error"]


async def test_a_gap_across_the_start_of_the_days_looked_at_is_no_jump(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the first hour looked at counts from the row before them.

    The recorder works out its change from the last row before the days
    looked at, also when hours are missing in between: the hours of the
    gap that started before them are in it too.
    """
    first_looked_at = 23
    meter = await _async_import_meter(
        hass,
        _HOURS,
        _change,
        missing=range(first_looked_at + 1, first_looked_at + _COVERED),
    )

    listing = await call(
        _NAME, hass_admin_user, statistic_id=meter, days=1, limit=_LISTED
    )
    assert [jump["start"] for jump in listing.data["jumps"][:2]] == [
        _hour(_LEAPT).isoformat(),
        _hour(_DROPPED).isoformat(),
    ]
    # No third jump: what is left is typical, the hour after the gap too.
    assert [jump["times_typical"] for jump in listing.data["jumps"][2:]] == [1.0]


async def test_an_hour_after_a_row_without_a_sum_is_never_a_jump_nor_a_start(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the hour the recorder counts from 0, after a row without a sum.

    The last row before the day looked at has no sum. The recorder then
    counts the change of the first hour in it from 0, the way it does for
    the very first hour: it is the whole sum.
    """
    first_looked_at, no_sum = 23, _HOURS
    hass.states.async_set(
        _METER, "1000", {"unit_of_measurement": "kWh", "state_class": "total"}
    )
    rows: list[dict[str, Any]] = [
        {"start": _hour(_HOURS + 1), "state": 0.0, "sum": 0.0},
        {"start": _hour(no_sum), "state": 0.0, "sum": None},
    ]
    rows.extend(
        {
            "start": _hour(hours_ago),
            "state": _sum_at(hours_ago),
            "sum": _sum_at(hours_ago),
        }
        for hours_ago in range(first_looked_at, 0, -1)
    )
    async_import_statistics(hass, _METADATA, rows)
    await async_wait_recording_done(hass)
    assert await _async_change_in(hass, first_looked_at) == _sum_at(first_looked_at)

    listing = await call(
        _NAME, hass_admin_user, statistic_id=_METER, days=1, limit=_LISTED
    )
    listed = [jump["start"] for jump in listing.data["jumps"]]
    assert listed[:2] == [_hour(_LEAPT).isoformat(), _hour(_DROPPED).isoformat()]
    assert _hour(first_looked_at).isoformat() not in listed

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=_hour(first_looked_at).isoformat(),
        days=1,
        adjustment=1.0,
    )
    assert result.error
    assert "from 0" in result.data["error"]


async def test_hours_without_a_sum_first_count_from_the_first_with_one(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the first hour with a sum, after hours without, is no jump nor start.

    The recorder counts it from 0, as if it were the very first: its change
    is the whole sum.
    """
    first_with_a_sum = _HOURS - 2
    hass.states.async_set(
        _METER, "1000", {"unit_of_measurement": "kWh", "state_class": "total"}
    )
    rows: list[dict[str, Any]] = [
        {"start": _hour(hours_ago), "state": 0.0, "sum": None}
        for hours_ago in range(_HOURS, first_with_a_sum, -1)
    ]
    rows.extend(
        {
            "start": _hour(hours_ago),
            "state": _sum_at(hours_ago),
            "sum": _sum_at(hours_ago),
        }
        for hours_ago in range(first_with_a_sum, 0, -1)
    )
    async_import_statistics(hass, _METADATA, rows)
    await async_wait_recording_done(hass)
    assert await _async_change_in(hass, first_with_a_sum) == _sum_at(first_with_a_sum)

    listing = await call(_NAME, hass_admin_user, statistic_id=_METER, limit=_LISTED)
    listed = [jump["start"] for jump in listing.data["jumps"]]
    assert _hour(first_with_a_sum).isoformat() not in listed

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=_hour(first_with_a_sum).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert result.error
    assert "from 0" in result.data["error"]


async def test_five_minutes_without_a_sum_first_count_from_the_first_with_one(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test the first five minutes with a sum, after some without, are no start."""
    leapt = _hour(_LEAPT)
    rows = [
        {"start": leapt + timedelta(minutes=minute), "state": 0.0, "sum": None}
        for minute in (0, 5)
    ]
    rows.extend(
        {
            "start": leapt + timedelta(minutes=minute),
            "state": _sum_at(_LEAPT),
            "sum": _sum_at(_LEAPT),
        }
        for minute in range(10, 60, 5)
    )
    get_instance(hass).async_import_statistics(_METADATA, rows, StatisticsShortTerm)
    await async_wait_recording_done(hass)
    first_with_a_sum = timedelta(minutes=10)
    assert await _async_change_in(hass, _LEAPT, first_with_a_sum) == _sum_at(_LEAPT)

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=(leapt + first_with_a_sum).isoformat(),
        adjustment=1.0,
    )
    assert result.error
    assert "five minutes" in result.data["error"]
    assert "from 0" in result.data["error"]

    # Nor what the listing points at: the hour moves them all alike.
    listing = await call(_NAME, hass_admin_user, statistic_id=meter, limit=1)
    assert "five_minute_start" not in listing.data["jumps"][0]


async def test_a_preview_after_a_gap_longer_than_the_days_looked_at(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a preview counts the hours covered from the row before the days.

    Home Assistant was off for more than the day looked at: no row in
    it, and still the hour after covers every hour since the last one.
    """
    back_at, last_before = 4, 31
    meter = await _async_import_meter(
        hass, _HOURS, _change, missing=range(back_at + 1, last_before)
    )

    preview = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(back_at).isoformat(),
        days=1,
        adjustment=1.0,
    )
    assert not preview.error
    assert preview.data["hours_covered"] == last_before - back_at
    assert "typical_change" not in preview.data


async def test_rows_of_more_than_one_hour_are_not_what_is_typical(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a row covering two hours is no sample of what one hour does.

    Over the last day, the meter left a row every two hours, at the
    typical rate. Taken for single hours, those make the typical hour
    twice what it is, and an ordinary two hours look like half of it.
    """
    meter = await _async_import_meter(hass, _HOURS, _change, missing=range(5, 24, 2))

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(4).isoformat(),
        days=1,
        adjustment=UNDO_JUMP,
    )
    assert result.error
    assert "An adjustment of nothing" in result.data["error"]


def test_the_typical_hour_is_worked_out_once() -> None:
    """Test each row is put in its hour of the day once, not once per hour asked.

    A long gap covers many hours, each looked up on its own.
    """
    rows = [
        {"start": _hour(hours_ago).timestamp(), "change": _TYPICAL}
        for hours_ago in range(1, _SOLAR_DAYS * 24)
    ]
    asked = range(1000)
    with patch.object(
        adjust_statistic, "_hour_of_day", wraps=_hour_of_day
    ) as hour_of_day:
        typical_at = _typical(rows)
        for hours_ago in asked:
            assert typical_at(_hour(hours_ago).timestamp()) == (
                _TYPICAL,
                SAME_HOUR_OF_DAY,
            )

    assert hour_of_day.call_count == len(rows) + len(asked)


async def test_a_solar_meter_after_a_gap_in_the_sun_is_no_jump(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test each hour a gap covers counts by its own hour of the day.

    Home Assistant was off through the sunny hours. The meter is back at
    16:00 with all they made: the hour after the gap is what those hours
    typically make, not seven times the nothing of 16:00. A real leap at
    noon two days before is the only jump.
    """
    back_at = _hours_ago_at(_DAYLIGHT.stop, 24)
    noon = _hours_ago_at(_NOON, back_at + 24)

    def _sunny(hours_ago: int) -> float:
        if hours_ago == noon:
            return _LEAP
        if dt_util.as_local(_hour(hours_ago)).hour in _DAYLIGHT:
            return _SUNNY
        return 0.0

    gap = range(back_at + 1, back_at + 1 + len(_DAYLIGHT))
    assert sorted(dt_util.as_local(_hour(hours_ago)).hour for hours_ago in gap) == list(
        _DAYLIGHT
    )
    meter = await _async_import_meter(hass, _SOLAR_DAYS * 24, _sunny, missing=gap)
    made = _SUNNY * len(_DAYLIGHT)

    listing = await call(_NAME, hass_admin_user, statistic_id=meter, limit=2)
    leap, runner_up = listing.data["jumps"]
    assert leap["start"] == _hour(noon).isoformat()
    assert runner_up["start"] != _hour(back_at).isoformat()

    # Nothing to undo either.
    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(back_at).isoformat(),
        adjustment=UNDO_JUMP,
    )
    assert result.error
    assert "An adjustment of nothing" in result.data["error"]

    # What a preview sets it against, with an adjustment that is one.
    preview = await call(
        _NAME,
        hass_admin_user,
        statistic_id=meter,
        start_time=_hour(back_at).isoformat(),
        adjustment=1.0,
    )
    assert not preview.error
    assert preview.data["hours_covered"] == len(_DAYLIGHT) + 1
    assert preview.data["typical_change_over_hours_covered"] == made


@pytest.mark.parametrize("unit_class", ["temperature", None])
async def test_an_adjustment_in_a_unit_with_an_offset_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    unit_class: str | None,
) -> None:
    """Test +1 °C of a sum kept in °F is refused, not written as +33.8 °F.

    Also without a unit class: the recorder then goes by the unit it keeps
    the statistic in.
    """
    rows = []
    total = 0.0
    for hours_ago in range(_HOURS, 0, -1):
        total += _change(hours_ago)
        rows.append({"start": _hour(hours_ago), "state": total, "sum": total})
    async_import_statistics(
        hass,
        {**_METADATA, "unit_class": unit_class, "unit_of_measurement": "°F"},
        rows,
    )
    await async_wait_recording_done(hass)

    result = await call(
        _NAME,
        hass_admin_user,
        statistic_id=_METER,
        start_time=_hour(_LEAPT).isoformat(),
        adjustment=1,
        unit="°C",
    )

    assert result.error
    assert "with the offset" in result.data["error"]
    assert await _async_change_in(hass, _LEAPT) == _LEAP


async def test_an_hour_that_did_not_change_is_not_taken_for_landed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, meter: str
) -> None:
    """Test a tiny adjustment that did not land is not said to have.

    Within the tolerance, the leap of 500 reads the same as 500.0001.
    """

    def _fail(_task: AdjustStatisticsTask, _instance: Any) -> None:
        """Fail the way a database error does: logged, and gone."""

    with (
        patch.object(AdjustStatisticsTask, "run", _fail),
        patch.object(adjust_statistic, "ADJUSTMENT_TAKES_AT_MOST", 1),
        patch.object(adjust_statistic, "HELD_AT_MOST", 2),
    ):
        result = await call(
            _NAME,
            hass_admin_user,
            statistic_id=meter,
            start_time=_hour(_LEAPT).isoformat(),
            adjustment=0.0001,
            confirm=True,
        )

        assert result.error
        assert "does not show it" in result.data["error"]
        assert await _async_change_in(hass, _LEAPT) == _LEAP

        # Never shown: held until the time runs out, and then let go.
        assert meter in hass.data[_STILL_LANDING]
        await _async_let_go(hass, meter)

"""Tests for the spook__adjust_statistic tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import threading
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.db_schema import StatisticsShortTerm
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import (
    async_import_statistics,
    statistics_during_period,
)
from homeassistant.components.recorder.tasks import AdjustStatisticsTask
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from custom_components.spook import llm_tools, statistics_fixing
from custom_components.spook.ectoplasms.recorder.tools import adjust_statistic
from custom_components.spook.ectoplasms.recorder.tools.adjust_statistic import (
    ALL_HOURS,
    SAME_HOUR_OF_DAY,
    UNDO_JUMP,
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


def _hour(hours_ago: int) -> datetime:
    """Return the start of the hour this many hours ago, in UTC."""
    top_of_the_hour = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    return top_of_the_hour - timedelta(hours=hours_ago)


def _change(hours_ago: int) -> float:
    """Return what the meter added in the hour this many hours ago."""
    return {_LEAPT: _LEAP, _DROPPED: _DROP}.get(hours_ago, _TYPICAL)


def _sum_at(hours_ago: int) -> float:
    """Return the sum of the meter at the end of the hour this many hours ago."""
    return sum(_change(hour) for hour in range(_HOURS, hours_ago - 1, -1))


async def _async_import_meter(
    hass: HomeAssistant, hours: int, change: Callable[[int], float]
) -> str:
    """Put an energy meter in, with this change for each hour this many hours ago."""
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
    total = 0.0
    for hours_ago in range(hours, 0, -1):
        total += change(hours_ago)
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
    noon = next(
        hours_ago
        for hours_ago in range(24, 48)
        if dt_util.as_local(_hour(hours_ago)).hour == _NOON
    )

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
    assert data["total_hours"] == _HOURS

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
    assert "oldest the recorder still keeps" in result.data["error"]

    # Their change is the whole sum, so they would be the busiest five
    # minutes of their hour. The ones that did change are pointed at.
    listing = await call(_NAME, hass_admin_user, statistic_id=_METER, limit=_HOURS)
    hour = next(
        jump
        for jump in listing.data["jumps"]
        if jump["start"] == _hour(_LEAPT + 1).isoformat()
    )
    last = _hour(_LEAPT + 1) + timedelta(minutes=55)
    assert hour["five_minute_start"] == last.isoformat()
    assert hour["five_minute_change"] == _TYPICAL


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

    with patch.object(statistics_fixing, "FIX_TAKES_AT_MOST", 0.1):
        first = await call(
            _NAME, hass_admin_user, **args, confirm=preview.data["confirm"]
        )
    assert first.error
    assert "did not say it was done" in first.data["error"]

    # The reads skip the recorder's queue: they would see the leap still.
    again = await call(_NAME, hass_admin_user, **args)
    assert again.error
    assert "has not done so yet" in again.data["error"]
    second = await call(_NAME, hass_admin_user, **args, confirm=preview.data["confirm"])
    assert second.error
    assert "has not done so yet" in second.data["error"]

    # Waited for itself: the recorder's own wait takes an empty queue for
    # done, the very thing this is about.
    # pylint: disable-next=protected-access
    landing = hass.data[adjust_statistic._STILL_LANDING][meter]  # noqa: SLF001
    recorder_held.set()
    await asyncio.wait_for(landing, 10)

    assert await _async_change_in(hass, _LEAPT) == _TYPICAL
    after = await call(_NAME, hass_admin_user, **args)
    assert after.error
    assert "An adjustment of nothing" in after.data["error"]


async def test_an_adjustment_on_its_way_is_forgotten_when_the_tools_go(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    meter: str,
    recorder_held: threading.Event,
) -> None:
    """Test the mark of an adjustment on its way does not outlive Spook."""
    with patch.object(statistics_fixing, "FIX_TAKES_AT_MOST", 0.1):
        await call(
            _NAME,
            hass_admin_user,
            statistic_id=meter,
            start_time=_hour(_LEAPT).isoformat(),
            adjustment=UNDO_JUMP,
            confirm=True,
        )
    # pylint: disable-next=protected-access
    assert meter in hass.data[adjust_statistic._STILL_LANDING]  # noqa: SLF001

    put_away = await llm_tools.async_setup_spook_tools(hass)
    put_away()

    # pylint: disable-next=protected-access
    assert adjust_statistic._STILL_LANDING not in hass.data  # noqa: SLF001
    recorder_held.set()
    await async_wait_recording_done(hass)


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

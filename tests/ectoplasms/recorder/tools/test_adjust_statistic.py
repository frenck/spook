"""Tests for the spook__adjust_statistic tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import (
    async_import_statistics,
    statistics_during_period,
)
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.recorder.tools.adjust_statistic import (
    UNDO_JUMP,
)
import pytest
from tests.ectoplasms.recorder.tools.conftest import async_add_statistics

if TYPE_CHECKING:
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


def _hour(hours_ago: int) -> datetime:
    """Return the start of the hour this many hours ago, in UTC."""
    top_of_the_hour = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    return top_of_the_hour - timedelta(hours=hours_ago)


def _change(hours_ago: int) -> float:
    """Return what the meter added in the hour this many hours ago."""
    return {_LEAPT: _LEAP, _DROPPED: _DROP}.get(hours_ago, _TYPICAL)


@pytest.fixture
async def meter(hass: HomeAssistant) -> str:
    """Return an energy meter with a leap and a drop in its statistics."""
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
    for hours_ago in range(_HOURS, 0, -1):
        total += _change(hours_ago)
        rows.append({"start": _hour(hours_ago), "state": total, "sum": total})

    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": _METER,
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        rows,
    )
    await async_wait_recording_done(hass)
    return _METER


async def _async_change_in(hass: HomeAssistant, hours_ago: int) -> float:
    """Return the change the database holds for one hour."""
    start = _hour(hours_ago)
    rows = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        start,
        start + timedelta(hours=1),
        {_METER},
        "hour",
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
    assert data["typical_change"] == _TYPICAL
    assert data["total_hours"] == _HOURS

    jumps = data["jumps"]
    assert len(jumps) == _LISTED
    assert jumps[0]["start"] == _hour(_LEAPT).isoformat()
    assert jumps[0]["change"] == _LEAP
    assert jumps[0]["times_typical"] == _LEAP / _TYPICAL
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

"""Tests for what X-ray says is always on, from real statistics.

A real recorder with a real database, a week of hours put in the way the
sensor integration compiles them: power as a mean, energy as a sum. The
home is `tests.xray.xray_energy_home`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.db_schema import Statistics
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from custom_components.spook.xray import always_on as xray_always_on
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.always_on import (
    DATA_XRAY_ALWAYS_ON,
    always_on_answer,
    async_always_on,
)
from custom_components.spook.xray.energy import DATA_XRAY_ENERGY, async_get_xray_energy
from tests.xray.xray_energy_home import async_set_energy_settings, async_set_up_home
import pytest

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

TODAY: Final = date(2026, 11, 20)

# What the washing machine never lets go off, by power, and what the
# media cabinet's energy says it never lets go off.
WASHER_WATTS: Final = 4.0
MEDIA_WATTS: Final = 12.0
# What the grid brings every hour, in kWh: the home, as nothing goes out.
GRID_KWH: Final = 0.25
HOME_WATTS: Final = 250.0

# The hour of the day everything is at its lowest.
LOW_HOUR: Final = 4

# A meter that counted 3 kWh, then went back to 0, like a plug that restarted.
BEFORE_THE_RESET: Final = 3.0

ENERGY_SETTINGS: Final[dict[str, Any]] = {
    "energy_sources": [
        {
            "type": "grid",
            "stat_energy_from": "sensor.grid_import",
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
        {
            "stat_consumption": "sensor.washer_energy",
            "stat_rate": "sensor.washer_power",
        },
        {"stat_consumption": "sensor.media_energy"},
    ],
    "device_consumption_water": [],
    "device_consumption_gas": [],
}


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


@pytest.fixture(autouse=True)
async def with_recorder(recorder_mock: Any, hass: HomeAssistant) -> Any:
    """Have a recorder, and stop X-ray after."""
    _ = recorder_mock
    yield
    for key in (DATA_XRAY_ALWAYS_ON, DATA_XRAY_ENERGY, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


async def _at_noon(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, zone: str, today: date
) -> datetime:
    """Make it noon in a time zone, and return where the statistics start.

    Two days before the week: the recorder is asked from the day before.
    """
    await hass.config.async_set_time_zone(zone)
    freezer.move_to(dt_util.start_of_local_day(today) + timedelta(hours=12))
    return dt_util.as_utc(dt_util.start_of_local_day(today - timedelta(days=9)))


def _hours_until_now(start: datetime) -> list[datetime]:
    """Return every UTC hour from `start` that is over by now."""
    hours = []
    hour = start.replace(minute=0)
    while hour + timedelta(hours=1) <= dt_util.utcnow():
        hours.append(hour)
        hour += timedelta(hours=1)
    return hours


def _import_power(
    hass: HomeAssistant,
    statistic_id: str,
    hours: list[datetime],
    watts: Callable[[datetime], float],
) -> None:
    """Put the hourly means of a power sensor in, in W."""
    get_instance(hass).async_import_statistics(
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": "power",
            "unit_of_measurement": "W",
        },  # type: ignore[arg-type]
        [
            {"start": hour, "mean": watts(hour), "min": 0.0, "max": 1000.0}
            for hour in hours
        ],
        Statistics,
    )


def _import_energy(
    hass: HomeAssistant,
    statistic_id: str,
    hours: list[datetime],
    kwh: Callable[[datetime], float],
    state: Callable[[float], float] = lambda total: total,
) -> None:
    """Put the hourly sums of an energy sensor in, counting up by `kwh`.

    `state` is what the sensor said at the end of the hour, from its sum.
    """
    total = 0.0
    rows = []
    for hour in hours:
        total += kwh(hour)
        rows.append({"start": hour, "sum": total, "state": state(total)})
    get_instance(hass).async_import_statistics(
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },  # type: ignore[arg-type]
        rows,
        Statistics,
    )


def _low_at_four(low: float, other: float) -> Callable[[datetime], float]:
    """Return a value that is lowest at 04:00 local time, every day."""
    return lambda hour: low if dt_util.as_local(hour).hour == LOW_HOUR else other


async def _answer(hass: HomeAssistant) -> dict[str, Any]:
    """Return what the websocket command would answer."""
    energy = await async_get_xray_energy(hass).async_map()
    return always_on_answer(energy, await async_always_on(hass, energy), frozenset())


async def _a_week(hass: HomeAssistant, start: datetime) -> list[datetime]:
    """Put a week and a bit of the home in, and return its hours."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass, ENERGY_SETTINGS)
    hours = _hours_until_now(start)
    _import_power(hass, "sensor.washer_power", hours, _low_at_four(WASHER_WATTS, 300.0))
    # A meter with power too, which is not asked: only power the settings name.
    _import_energy(hass, "sensor.washer_energy", hours, lambda _hour: 1.0)
    _import_energy(
        hass,
        "sensor.media_energy",
        hours,
        _low_at_four(MEDIA_WATTS / 1000, 0.08),
    )
    _import_energy(hass, "sensor.grid_import", hours, lambda _hour: GRID_KWH)
    await async_wait_recording_done(hass)
    return hours


async def test_a_week_of_statistics(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test power by its mean, energy by its change, the home by the grid."""
    start = await _at_noon(hass, freezer, "Europe/Amsterdam", TODAY)
    await _a_week(hass, start)

    answer = await _answer(hass)

    assert answer["statistics"]
    devices = {row["device"]: row for row in answer["devices"]}
    watts = sorted(row["watts"] for row in devices.values())
    assert watts == [WASHER_WATTS, pytest.approx(MEDIA_WATTS)]
    assert answer["home"]["watts"] == HOME_WATTS
    assert answer["home"]["lows"] == [HOME_WATTS] * 7
    assert answer["placed"] == pytest.approx(WASHER_WATTS + MEDIA_WATTS)


async def test_a_week_in_india(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a day that starts at half past an hour of statistics.

    Each local day gets 24 rows, from 00:30 to 00:30.
    """
    start = await _at_noon(hass, freezer, "Asia/Kolkata", TODAY)
    await _a_week(hass, start)

    answer = await _answer(hass)

    assert answer["home"]["watts"] == HOME_WATTS
    assert None not in answer["home"]["lows"]
    assert answer["placed"] == pytest.approx(WASHER_WATTS + MEDIA_WATTS)


async def test_a_week_with_the_clocks_going_back(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a week with a day of 25 hours: that day is full, and counts."""
    start = await _at_noon(hass, freezer, "Europe/Amsterdam", date(2025, 10, 30))
    await _a_week(hass, start)

    answer = await _answer(hass)

    assert answer["days"][3] == "2025-10-26"
    assert answer["home"]["lows"][3] == HOME_WATTS
    assert answer["placed"] == pytest.approx(WASHER_WATTS + MEDIA_WATTS)


async def test_a_meter_that_resets(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a meter going back to 0 is no meter going down: the sum takes it."""
    start = await _at_noon(hass, freezer, "Europe/Amsterdam", TODAY)
    hours = await _a_week(hass, start)
    _import_energy(
        hass,
        "sensor.media_energy",
        hours,
        _low_at_four(MEDIA_WATTS / 1000, 0.08),
        state=lambda total: (
            total if total < BEFORE_THE_RESET else total - BEFORE_THE_RESET
        ),
    )
    await async_wait_recording_done(hass)

    answer = await _answer(hass)

    media = next(row for row in answer["devices"] if row["watts"] != WASHER_WATTS)
    assert media["reason"] is None
    assert media["watts"] == pytest.approx(MEDIA_WATTS)


async def test_one_question_per_type(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the week is one question for power and one for energy, from the day before."""
    start = await _at_noon(hass, freezer, "Europe/Amsterdam", TODAY)
    await _a_week(hass, start)
    asked: list[tuple[datetime, set[str], set[str]]] = []
    real = xray_always_on.statistics_during_period

    def _statistics(
        hass: HomeAssistant,
        start_time: datetime,
        end_time: datetime,
        statistic_ids: set[str],
        *rest: Any,
    ) -> dict[str, Any]:
        asked.append((start_time, statistic_ids, rest[-1]))
        return real(hass, start_time, end_time, statistic_ids, *rest)

    monkeypatch.setattr(xray_always_on, "statistics_during_period", _statistics)

    await _answer(hass)
    await _answer(hass)

    assert asked == [
        (
            dt_util.start_of_local_day(date(2026, 11, 12)),
            {"sensor.washer_power"},
            {"mean"},
        ),
        (
            dt_util.start_of_local_day(date(2026, 11, 12)),
            {"sensor.washer_energy", "sensor.media_energy", "sensor.grid_import"},
            {"change", "sum"},
        ),
    ]


@pytest.mark.parametrize(("before", "reason"), [(True, None), (False, "too_new")])
async def test_an_old_meter_back_from_days_without_rows(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    before: bool,  # noqa: FBT001
    reason: str | None,
) -> None:
    """Test a meter without rows the day before and the week's first day.

    With a row before that, however long ago, it is old: its six full days
    tell. Without, its first row is its first, and it is new.
    """
    start = await _at_noon(hass, freezer, "Europe/Amsterdam", TODAY)
    hours = await _a_week(hass, start)
    back = dt_util.start_of_local_day(TODAY - timedelta(days=6))
    first_day = dt_util.start_of_local_day(TODAY - timedelta(days=8))
    _import_energy(
        hass,
        "sensor.other_media_energy",
        [hour for hour in hours if hour >= back or (before and hour < first_day)],
        _low_at_four(MEDIA_WATTS / 1000, 0.08),
    )
    await async_wait_recording_done(hass)
    energy = await async_get_xray_energy(hass).async_map()
    week = xray_always_on.week_before(TODAY)

    rows = await get_instance(hass).async_add_executor_job(
        xray_always_on.week_rows,
        hass,
        (frozenset(), frozenset({"sensor.other_media_energy"})),
        week,
        dt_util.utcnow(),
    )
    answer = xray_always_on.judge(
        xray_always_on.meter_series(
            replace(
                energy.meters["sensor.media_energy"], energy="sensor.other_media_energy"
            ),
            rows,
            week,
        ),
        week,
    )

    assert answer.reason == reason
    if before:
        assert answer.watts == pytest.approx(MEDIA_WATTS)
        assert answer.lows[0] is None

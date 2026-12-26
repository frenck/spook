"""Statistics for the value history tests, put in a real recorder.

Imported the way an integration imports them, one row per hour, and read
back by Home Assistant's own statistics code. Every hour of a day has the
same numbers, so each answer can be worked out by hand.

The tests freeze the time at `NOW`, a Wednesday at 12:03:20 in Amsterdam,
before the recorder starts: it has worked out its statistics up to 12:00.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Final
from zoneinfo import ZoneInfo

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

NOW: Final = datetime(2026, 6, 17, 10, 3, 20, tzinfo=UTC)
LAST_BLOCK: Final = datetime(2026, 6, 17, 10, 0, tzinfo=UTC)
AMSTERDAM: Final = ZoneInfo("Europe/Amsterdam")

TEMPERATURE: Final = "sensor.outdoor_temperature"
ENERGY: Final = "sensor.energy_meter"

# The first day with statistics, and what the temperature did on each day:
# highest, lowest, average.
FIRST_DAY: Final = date(2026, 6, 14)
TEMPERATURES: Final = {
    date(2026, 6, 14): (20.0, 10.0, 16.0),
    date(2026, 6, 15): (24.0, 12.0, 18.0),
    date(2026, 6, 16): (25.0, 15.0, 20.0),
    date(2026, 6, 17): (28.0, 18.0, 22.0),
}

# What the energy meter counts up each hour, by day. Twice as much today.
ENERGY_PER_HOUR: Final = {
    date(2026, 6, 14): 1.0,
    date(2026, 6, 15): 1.0,
    date(2026, 6, 16): 1.0,
    date(2026, 6, 17): 2.0,
}


def local(day: date, at: time = time()) -> datetime:
    """Return a time on the clock in Amsterdam, in UTC."""
    return datetime.combine(day, at, tzinfo=AMSTERDAM).astimezone(UTC)


def _hours() -> list[datetime]:
    """Return the start of every hour with statistics, up to the last whole one."""
    hour = local(FIRST_DAY)
    hours = []
    while hour < LAST_BLOCK:
        hours.append(hour)
        hour += timedelta(hours=1)
    return hours


def _day(hour: datetime) -> date:
    """Return the day in Amsterdam an hour belongs to."""
    return hour.astimezone(AMSTERDAM).date()


async def async_add_temperature(
    hass: HomeAssistant, statistic_id: str = TEMPERATURE, warmer_by: float = 0.0
) -> None:
    """Give a temperature sensor hourly statistics from the first day on.

    Another one can be warmer by a number of degrees, every hour.
    """
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": "temperature",
            "unit_of_measurement": "°C",
        },
        [
            {
                "start": hour,
                "max": TEMPERATURES[_day(hour)][0] + warmer_by,
                "min": TEMPERATURES[_day(hour)][1] + warmer_by,
                "mean": TEMPERATURES[_day(hour)][2] + warmer_by,
            }
            for hour in _hours()
        ],
    )
    await async_wait_recording_done(hass)


async def async_add_energy(hass: HomeAssistant, statistic_id: str = ENERGY) -> None:
    """Give an energy meter hourly statistics from the first day on."""
    total = 0.0
    rows = []
    for hour in _hours():
        total += ENERGY_PER_HOUR[_day(hour)]
        rows.append({"start": hour, "state": total, "sum": total})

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
    await async_wait_recording_done(hass)

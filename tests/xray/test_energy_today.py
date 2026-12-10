"""Tests for what X-ray says the home used today, from real statistics.

A real recorder with a real database, statistics put in the way the sensor
integration compiles them: an hour at a time, and five minutes at a time
for the hour going on. The home is `tests.xray.xray_energy_home`, at 13:20.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import copy
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.db_schema import (
    Statistics,
    StatisticsShortTerm,
)
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.helpers.recorder import get_instance
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray import energy as xray_energy
from custom_components.spook.xray.energy import (
    DATA_XRAY_ENERGY,
    EnergySource,
    async_energy_today,
    async_get_xray_energy,
    home_today,
    today_answer,
    today_asks,
)
from tests.xray.xray_energy_home import (
    NOT_ON_THE_DASHBOARD,
    PREFERENCES,
    async_set_energy_settings,
    async_set_up_home,
)
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

# What each meter counts up by every hour, in its own unit. The heater has
# no statistics at all.
PER_HOUR: Final = {
    "sensor.kitchen_group_energy": (0.5, "kWh"),
    "sensor.dishwasher_energy": (0.2, "kWh"),
    "sensor.fridge_energy": (0.1, "kWh"),
    "sensor.washer_energy": (300.0, "Wh"),
    "sensor.media_energy": (0.05, "kWh"),
    "sensor.plug_energy": (0.1, "kWh"),
    "sensor.grid_import": (1.0, "kWh"),
    "sensor.grid_export": (0.2, "kWh"),
    "sensor.solar_energy": (0.4, "kWh"),
}
# What a meter counted before midnight, so today starts from there.
BEFORE_MIDNIGHT: Final = 1000.0

# The kettle in India at 03:20: the two hours from 00:30 to 02:30, and the
# 45 minutes after those.
KETTLE_TODAY: Final = 2.75

# 13:20: thirteen hours compiled, and three times five minutes of the
# fourteenth. Statistics go up to 13:15.
HOURS_SO_FAR: Final = 13.25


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
async def spook_tools(recorder_mock: Any, hass: HomeAssistant) -> Any:
    """Find Spook's tools, with a recorder, and stop X-ray after."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)
    yield
    for key in (DATA_XRAY_ENERGY, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
def midnight(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> datetime:
    """Make it 13:20 today, and return the midnight before."""
    _ = hass
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=13, minutes=20))
    return midnight


def _sum_at(statistic_id: str, moment: datetime, midnight: datetime) -> float:
    """Return what a meter counted up to a moment."""
    per_hour, _unit = PER_HOUR[statistic_id]
    hours = (moment - midnight).total_seconds() / 3600
    return BEFORE_MIDNIGHT + per_hour * hours


async def _add_statistics(
    hass: HomeAssistant,
    midnight: datetime,
    until: datetime | None,
    asleep: frozenset[str] = frozenset(),
) -> None:
    """Put the statistics of today in, compiled up to a moment, or none.

    An hour before midnight anchors the sum, and five minutes before the
    hours of five-minute rows anchor theirs, the way days of statistics
    before them would. One that is `asleep` has no row since midnight, like
    a meter that is unavailable all night.
    """
    instance = get_instance(hass)
    for statistic_id, (_per_hour, unit) in PER_HOUR.items():
        metadata = {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": "energy",
            "unit_of_measurement": unit,
        }
        hours = [midnight - timedelta(hours=1)]
        fives: list[datetime] = []
        if until is not None and statistic_id not in asleep:
            top = until.replace(minute=0)
            hours += [midnight + timedelta(hours=hour) for hour in range(13)]
            start = top - timedelta(hours=1, minutes=5)
            while start + timedelta(minutes=5) <= until:
                fives.append(start)
                start += timedelta(minutes=5)

        instance.async_import_statistics(
            metadata,  # type: ignore[arg-type]
            [
                {
                    "start": start,
                    "sum": _sum_at(statistic_id, start + timedelta(hours=1), midnight)
                    if start >= midnight
                    else BEFORE_MIDNIGHT,
                    "state": 0.0,
                }
                for start in hours
            ],
            Statistics,
        )
        instance.async_import_statistics(
            metadata,  # type: ignore[arg-type]
            [
                {
                    "start": start,
                    "sum": _sum_at(
                        statistic_id, start + timedelta(minutes=5), midnight
                    ),
                    "state": 0.0,
                }
                for start in fives
            ],
            StatisticsShortTerm,
        )
    await async_wait_recording_done(hass)


def _kwh(statistic_id: str) -> float:
    """Return what a meter counted today, in kWh."""
    per_hour, unit = PER_HOUR[statistic_id]
    return per_hour * HOURS_SO_FAR / (1000 if unit == "Wh" else 1)


async def test_energy_today(hass: HomeAssistant, midnight: datetime) -> None:
    """Test what the home, each meter and each room used since midnight.

    The fridge measures energy only: today it counts in the kitchen, and
    the kitchen group keeps only its rest in the meter cupboard. The heater
    has no statistics, so the office does not know. The rooms add up to
    what the energy dashboard counts.
    """
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["statistics"]
    assert answer["since"] == midnight.isoformat()
    assert dt_util.parse_datetime(answer["until"]) == midnight + timedelta(
        hours=13, minutes=15
    )
    home = (
        _kwh("sensor.grid_import")
        + _kwh("sensor.solar_energy")
        - _kwh("sensor.grid_export")
    )
    assert answer["home"] == pytest.approx(home, abs=0.001)

    meters = answer["meters"]
    assert meters["sensor.washer_energy"]["kwh"] == pytest.approx(
        _kwh("sensor.washer_energy"), abs=0.001
    )
    assert meters["sensor.heater_energy"] == {
        "kwh": None,
        "rest": None,
        "parts_over": False,
    }
    cupboard_rest = (
        _kwh("sensor.kitchen_group_energy")
        - _kwh("sensor.dishwasher_energy")
        - _kwh("sensor.fridge_energy")
    )
    assert meters["sensor.kitchen_group_energy"]["rest"] == pytest.approx(
        cupboard_rest, abs=0.001
    )

    rooms = {room["area"]: room for room in answer["areas"]}
    assert rooms[ids["Kitchen"]]["value"] == pytest.approx(
        _kwh("sensor.dishwasher_energy") + _kwh("sensor.fridge_energy"), abs=0.001
    )
    assert rooms[ids["Meter cupboard"]]["value"] == pytest.approx(
        cupboard_rest, abs=0.001
    )
    # The heater is the office's only meter: at least nothing is not known.
    assert rooms[ids["Office"]] == {
        "area": ids["Office"],
        "value": None,
        "at_least": True,
        "parts_over": False,
    }
    # Every meter once: the rooms add up to the meters at the top.
    assert sum(room["value"] or 0.0 for room in rooms.values()) == pytest.approx(
        answer["placed"], abs=0.003
    )
    assert answer["placed"] == pytest.approx(
        _kwh("sensor.kitchen_group_energy")
        + _kwh("sensor.washer_energy")
        + _kwh("sensor.media_energy"),
        abs=0.001,
    )
    assert answer["placed_at_least"]
    assert answer["not_placed"] == pytest.approx(home - answer["placed"], abs=0.003)
    assert not answer["over"]

    # Shown, and not added up.
    assert answer["sensors"] == {
        "sensor.plug_energy": pytest.approx(_kwh("sensor.plug_energy"), abs=0.001)
    }
    assert answer["devices"][ids["Heater"]] == {
        "kwh": None,
        "at_least": True,
        "name": None,
    }


async def test_energy_today_with_the_sun_not_up_yet(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test solar panels without a row since midnight: 0, like the dashboard.

    The energy view counts a statistic without a row in the period as 0
    (`energy.ts:2168` to `:2172`). The home has its number from the grid,
    and says which source had none.
    """
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(
        hass,
        midnight,
        midnight + timedelta(hours=13, minutes=15),
        asleep=frozenset({"sensor.solar_energy"}),
    )

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["home"] == pytest.approx(
        _kwh("sensor.grid_import") - _kwh("sensor.grid_export"), abs=0.001
    )
    assert answer["home_missing"] == ["sensor.solar_energy"]


async def test_energy_today_with_no_source_measuring(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a day where the grid and the sun have no row: not known, not 0 kWh.

    The one place X-ray says less than the energy dashboard.
    """
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    sources = {"sensor.grid_import", "sensor.grid_export", "sensor.solar_energy"}
    await _add_statistics(
        hass,
        midnight,
        midnight + timedelta(hours=13, minutes=15),
        asleep=frozenset(sources),
    )

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["home"] is None
    assert answer["home_missing"] == sorted(sources)
    assert answer["not_placed"] is None


async def test_a_day_that_starts_inside_an_hour(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a day in a time zone half an hour off the hours of statistics.

    In India midnight is 18:30 UTC, and an hour of statistics runs from
    18:00 to 19:00 UTC. Like the energy dashboard's day view, which asks
    the hours from midnight (`energy.ts:881`, and core keeps the rows that
    start at or after it), that hour is not part of today: the first half
    hour of the day is not counted.
    """
    await hass.config.async_set_time_zone("Asia/Kolkata")
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=3, minutes=20))
    first_hour = midnight - timedelta(minutes=30)
    metadata = {
        "mean_type": StatisticMeanType.NONE,
        "has_sum": True,
        "name": None,
        "source": "recorder",
        "statistic_id": "sensor.kettle_energy",
        "unit_class": "energy",
        "unit_of_measurement": "kWh",
    }
    instance = get_instance(hass)
    # A kWh an hour, counting from 10: the hour before, the hour around
    # midnight and two after it, then five minutes at a time up to 03:15.
    instance.async_import_statistics(
        metadata,  # type: ignore[arg-type]
        [
            {
                "start": first_hour + timedelta(hours=hour),
                "sum": 10 + hour,
                "state": 0.0,
            }
            for hour in range(-1, 3)
        ],
        Statistics,
    )
    fives_from = first_hour + timedelta(hours=2, minutes=-5)
    instance.async_import_statistics(
        metadata,  # type: ignore[arg-type]
        [
            {
                "start": fives_from + timedelta(minutes=5 * step),
                "sum": 11 + step / 12,
                "state": 0.0,
            }
            for step in range(22)
        ],
        StatisticsShortTerm,
    )
    await async_wait_recording_done(hass)
    hass.states.async_set(
        "sensor.kettle_energy",
        "3",
        {
            "device_class": "energy",
            "unit_of_measurement": "kWh",
            "state_class": "total_increasing",
        },
    )

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    # The hours from 00:30 to 02:30, then the five minutes after those up
    # to 03:15. None of the hour around midnight.
    assert answer["sensors"]["sensor.kettle_energy"] == pytest.approx(
        KETTLE_TODAY, abs=0.001
    )


async def test_nothing_compiled_today_yet(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a day with no statistics yet: until is null, nothing is 0 kWh."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, None)

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["statistics"]
    assert answer["until"] is None
    assert answer["home"] is None
    assert answer["meters"]["sensor.washer_energy"]["kwh"] is None
    # The recorder answered: no source has a row today yet.
    assert answer["home_missing"] == [
        "sensor.grid_export",
        "sensor.grid_import",
        "sensor.solar_energy",
    ]


async def test_a_device_with_a_meter_inside_its_own(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a device whose total and one channel are both meters: once.

    The dishwasher's meter hangs on the kitchen group's device now, still
    inside the kitchen group's meter.
    """
    ids = async_set_up_home(hass)
    er.async_get(hass).async_update_entity(
        "sensor.dishwasher_energy", device_id=ids["Kitchen group"]
    )
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["devices"][ids["Kitchen group"]]["kwh"] == pytest.approx(
        _kwh("sensor.kitchen_group_energy"), abs=0.001
    )


async def test_a_device_with_a_meter_inside_its_own_on_a_twin(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a meter inside one on a twin of its device counts once too.

    The dishwasher's meter hangs on a device of another integration that
    shares the kitchen group's MAC: one thing, so it used what the kitchen
    group measured, not that and the dishwasher's on top.
    """
    ids = async_set_up_home(hass)
    devices = dr.async_get(hass)
    mac = (dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:ff")
    devices.async_update_device(ids["Kitchen group"], new_connections={mac})
    other = MockConfigEntry(domain="other")
    other.add_to_hass(hass)
    twin = devices.async_get_or_create(
        config_entry_id=other.entry_id, connections={mac}, name="Twin"
    )
    er.async_get(hass).async_update_entity(
        "sensor.dishwasher_energy", device_id=twin.id
    )
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert twin.id not in answer["devices"]
    assert answer["devices"][ids["Kitchen group"]]["kwh"] == pytest.approx(
        _kwh("sensor.kitchen_group_energy"), abs=0.001
    )


@pytest.mark.parametrize("disabled", [False, True])
async def test_a_source_set_up_as_a_device_too_uses_nothing(
    hass: HomeAssistant,
    midnight: datetime,
    disabled: bool,  # noqa: FBT001
) -> None:
    """Test the grid's statistic as a device too: it neither uses nor covers.

    The grid gives the home what it uses. The washer's meter hangs on the
    grid meter's device, as a heat pump inside the grid's meter: that is
    what the grid meter's device used, by the name the settings give it.
    A disabled grid meter is the grid's all the same.
    """
    ids = async_set_up_home(hass)
    entities = er.async_get(hass)
    entities.async_update_entity("sensor.washer_energy", device_id=ids["Grid meter"])
    if disabled:
        entities.async_update_entity(
            "sensor.grid_import", disabled_by=er.RegistryEntryDisabler.USER
        )
    preferences = copy.deepcopy(PREFERENCES)
    consumption = preferences["device_consumption"]
    for meter in consumption:
        if meter["stat_consumption"] == "sensor.washer_energy":
            meter.update(name="Heat pump", included_in_stat="sensor.grid_import")
    consumption.append({"stat_consumption": "sensor.grid_import", "name": "Grid"})
    await async_set_energy_settings(hass, preferences)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    grid_meter = answer["devices"][ids["Grid meter"]]
    assert grid_meter["kwh"] == pytest.approx(_kwh("sensor.washer_energy"), abs=0.001)
    assert grid_meter["name"] == "Heat pump"


async def test_a_disabled_meter_is_missing_not_0_kwh(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a meter or source whose energy sensor is disabled is said missing.

    The energy settings still name it, and no statistics come today: its
    room says at least, and the sun is in `home_missing`.
    """
    ids = async_set_up_home(hass)
    entities = er.async_get(hass)
    for entity_id in ("sensor.washer_energy", "sensor.solar_energy"):
        entities.async_update_entity(
            entity_id, disabled_by=er.RegistryEntryDisabler.USER
        )
    await async_set_energy_settings(hass)
    await _add_statistics(
        hass,
        midnight,
        midnight + timedelta(hours=13, minutes=15),
        asleep=frozenset({"sensor.washer_energy", "sensor.solar_energy"}),
    )

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert answer["meters"]["sensor.washer_energy"]["kwh"] is None
    rooms = {room["area"]: room for room in answer["areas"]}
    assert rooms[ids["Laundry"]] == {
        "area": ids["Laundry"],
        "value": None,
        "at_least": True,
        "parts_over": False,
    }
    assert answer["placed_at_least"]
    assert answer["home_missing"] == ["sensor.solar_energy"]


def test_rows_without_a_change(
    midnight: datetime, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a row without a change is no row: not 0 kWh, and not how far.

    A statistic without a sum, like one that keeps only a mean, has rows
    without a change. A change of 0 is a real 0.
    """
    hour = midnight.timestamp()
    rows = {
        "sensor.mean_only": [
            {"start": hour, "end": hour + 7200, "change": None},
        ],
        "sensor.idle": [
            {"start": hour, "end": hour + 3600, "change": 0.0},
        ],
    }
    monkeypatch.setattr(
        xray_energy,
        "statistics_during_period",
        lambda _hass, _start, _end, ids, period, *_args: (
            {statistic_id: rows[statistic_id] for statistic_id in ids}
            if period == "hour"
            else {}
        ),
    )

    changes, until = xray_energy.changes_since(
        None,  # type: ignore[arg-type]
        set(rows),
        midnight,
        midnight + timedelta(hours=3),
    )

    assert changes == {"sensor.idle": {(hour, hour + 3600): 0.0}}
    assert until == midnight + timedelta(hours=1)


async def test_a_day_inside_an_hour_never_goes_down(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the first half hour in India is left out before its hour is in too.

    Before 01:30 the hour from 00:30 is not compiled yet, so only five
    minutes tell. Counting the five minutes from midnight would count the
    first half hour until that hour comes, then drop it: today would go
    down. So the five minutes count from 00:30 too, like the hours do.
    """
    await hass.config.async_set_time_zone("Asia/Kolkata")
    midnight = dt_util.start_of_local_day()
    rows = [
        {
            "start": (start := midnight + timedelta(minutes=5 * step)).timestamp(),
            "end": (start + timedelta(minutes=5)).timestamp(),
            "change": 0.1,
        }
        for step in range(10)
    ]
    monkeypatch.setattr(
        xray_energy,
        "statistics_during_period",
        lambda _hass, start, _end, ids, period, *_args: (
            {
                statistic_id: [row for row in rows if row["start"] >= start.timestamp()]
                for statistic_id in ids
            }
            if period == "5minute"
            else {}
        ),
    )

    changes, _until = xray_energy.changes_since(
        hass, {"sensor.kettle_energy"}, midnight, midnight + timedelta(minutes=50)
    )

    # 00:30 to 00:50: four times five minutes.
    assert sum(changes["sensor.kettle_energy"].values()) == pytest.approx(0.4)


def test_a_home_meter_with_an_hour_missing() -> None:
    """Test a home meter counts for the hours it has, the sources for the rest.

    Like the energy dashboard, hour by hour (`energy.ts:2154` to `:2186`):
    two hours from the grid, the home meter only has the second.
    """
    sources = [
        _source("grid", {"from_grid": "sensor.grid_import"}),
        _source("home", {"home": "sensor.home_energy"}),
    ]
    hour = 3600.0

    home, missing = home_today(
        sources,
        {
            "sensor.grid_import": {(0.0, hour): 1.0, (hour, 2 * hour): 1.0},
            "sensor.home_energy": {(hour, 2 * hour): 1.5},
        },
    )

    assert home == pytest.approx(2.5)
    assert missing == []


def test_a_home_meter_with_five_minutes_missing() -> None:
    """Test a home meter with some five minutes of the hour going on is its answer.

    The grid has 13:00, 13:05 and 13:10, the home meter only 13:10. Once
    the hour compiles, the home meter's hour is the answer for all of it,
    like the energy dashboard says it: so it is now already, or today goes
    down when the hour compiles.
    """
    sources = [
        _source("grid", {"from_grid": "sensor.grid_import"}),
        _source("home", {"home": "sensor.home_energy"}),
    ]
    one = 13 * 3600.0

    home, _missing = home_today(
        sources,
        {
            "sensor.grid_import": {
                (one + 300 * step, one + 300 * (step + 1)): 0.1 for step in range(3)
            },
            "sensor.home_energy": {(one + 600, one + 900): 0.2},
        },
    )

    assert home == pytest.approx(0.2)


def test_a_grid_meter_going_down_inside_the_hour_going_on() -> None:
    """Test today does not go down when the hour of a meter going down compiles.

    A grid meter with the state class `total` can go down: 0.3 kWh, then
    0.1 less, then 0.2. The energy dashboard adds up the hour, 0.4 kWh. The
    five minutes so far say the same, never 0.5 first and 0.4 after.
    """
    sources = [_source("grid", {"from_grid": "sensor.grid_import"})]
    one = 13 * 3600.0
    changes = (0.3, -0.1, 0.2)

    by_five_minutes, _missing = home_today(
        sources,
        {
            "sensor.grid_import": {
                (one + 300 * step, one + 300 * (step + 1)): change
                for step, change in enumerate(changes)
            }
        },
    )
    by_the_hour, _missing = home_today(
        sources, {"sensor.grid_import": {(one, one + 3600): sum(changes)}}
    )

    assert by_five_minutes == pytest.approx(by_the_hour)
    assert by_the_hour == pytest.approx(0.4)


def test_a_home_meter_by_five_minutes_while_the_grid_has_the_hour() -> None:
    """Test an hour with the grid's hour and the home meter's five minutes.

    The home meter's hour is not compiled yet: its five minutes add up to
    the hour it is the answer for.
    """
    sources = [
        _source("grid", {"from_grid": "sensor.grid_import"}),
        _source("home", {"home": "sensor.home_energy"}),
    ]
    noon = 12 * 3600.0

    home, _missing = home_today(
        sources,
        {
            "sensor.grid_import": {(noon, noon + 3600): 1.0},
            "sensor.home_energy": {
                (noon + 300 * step, noon + 300 * (step + 1)): 0.1 for step in range(12)
            },
        },
    )

    assert home == pytest.approx(1.2)


def test_a_period_sending_more_than_the_sun_made() -> None:
    """Test a period that comes out below zero counts below zero, like the dashboard.

    The energy view adds up each period as it is (`energy.ts:2237`): half a
    kWh from the sun and a whole one to the grid, then a kWh from the grid,
    is half a kWh, not one.
    """
    sources = [
        _source(
            "grid", {"from_grid": "sensor.grid_import", "to_grid": "sensor.grid_export"}
        ),
        _source("solar", {"solar": "sensor.solar_energy"}),
    ]
    hour = 3600.0

    home, _missing = home_today(
        sources,
        {
            "sensor.grid_import": {(0.0, hour): 0.0, (hour, 2 * hour): 1.0},
            "sensor.grid_export": {(0.0, hour): 1.0, (hour, 2 * hour): 0.0},
            "sensor.solar_energy": {(0.0, hour): 0.5, (hour, 2 * hour): 0.0},
        },
    )

    assert home == pytest.approx(0.5)


def _source(kind: str, energy: dict[str, str]) -> EnergySource:
    """Return a source of the energy settings, with its energy only."""
    return EnergySource(
        type=kind,
        name=None,
        power=None,
        power_flows={},
        power_from=(),
        energy=energy,
        device_id=None,
        area_id=None,
    )


def test_a_statistic_an_hour_behind(
    midnight: datetime, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a statistic whose last hour lags behind another's keeps its minutes.

    The grid, imported, has the hour from 12:00; the kettle only the hour
    before, and five minutes since 12:00. Not one of those is lost.
    """
    eleven = (midnight + timedelta(hours=11)).timestamp()
    noon, one = eleven + 3600, eleven + 7200
    hours = {
        "sensor.grid_import": [{"start": noon, "end": one, "change": 1.0}],
        "sensor.kettle_energy": [{"start": eleven, "end": noon, "change": 1.0}],
    }
    fives = {
        "sensor.grid_import": [
            {"start": one + 300 * step, "end": one + 300 * (step + 1), "change": 0.1}
            for step in range(4)
        ],
        "sensor.kettle_energy": [
            {"start": noon + 300 * step, "end": noon + 300 * (step + 1), "change": 0.1}
            for step in range(16)
        ],
    }
    monkeypatch.setattr(
        xray_energy,
        "statistics_during_period",
        lambda _hass, start, _end, ids, period, *_args: {
            statistic_id: [
                row
                for row in (hours if period == "hour" else fives)[statistic_id]
                if row["start"] >= start.timestamp()
            ]
            for statistic_id in ids
        },
    )

    periods, _until = xray_energy.changes_since(
        None,  # type: ignore[arg-type]
        set(hours),
        midnight,
        midnight + timedelta(hours=13, minutes=20),
    )

    kettle = periods["sensor.kettle_energy"]
    assert kettle[eleven, noon] == pytest.approx(1.0)
    assert sum(kettle.values()) == pytest.approx(1.0 + 1.6)
    assert sum(periods["sensor.grid_import"].values()) == pytest.approx(1.0 + 0.4)


async def test_a_midnight_that_comes_twice(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a day that starts in an hour that repeats, on the hour in UTC.

    In Havana the clocks went back at 01:00 on 2 November 2025, to midnight:
    the day started at 04:00 UTC, a whole hour of statistics.
    """
    await hass.config.async_set_time_zone("America/Havana")
    midnight = datetime(2025, 11, 2, 4, tzinfo=dt_util.UTC).astimezone(
        dt_util.get_default_time_zone()
    )
    asked: list[datetime] = []

    def _statistics(_hass: Any, start: datetime, *_args: Any) -> dict[str, Any]:
        asked.append(start)
        return {}

    monkeypatch.setattr(xray_energy, "statistics_during_period", _statistics)

    xray_energy.changes_since(
        hass, {"sensor.kettle_energy"}, midnight, midnight + timedelta(hours=3)
    )

    assert asked[0] == datetime(2025, 11, 2, 4, tzinfo=dt_util.UTC)


def test_statistics_up_to_now(
    midnight: datetime, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test both questions end now: an imported row from later is not used yet."""
    asked: list[datetime | None] = []

    def _statistics(
        _hass: Any, _start: datetime, end: datetime | None, *_args: Any
    ) -> dict[str, Any]:
        asked.append(end)
        return {}

    monkeypatch.setattr(xray_energy, "statistics_during_period", _statistics)
    now = midnight + timedelta(hours=13, minutes=20)

    xray_energy.changes_since(
        None,  # type: ignore[arg-type]
        {"sensor.grid_import"},
        midnight,
        now,
    )

    assert asked == [now, now]


def test_imported_rows_not_over_yet(
    midnight: datetime, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a row going on now is no row yet, even when imported.

    The recorder picks rows by their start. The hour going on counts by its
    five minutes, those that are over, and today goes as far as they do.
    """
    now = midnight + timedelta(hours=13, minutes=22)
    hour = midnight + timedelta(hours=13)

    def _row(start: datetime, minutes: int, change: float) -> dict[str, Any]:
        return {
            "start": start.timestamp(),
            "end": (start + timedelta(minutes=minutes)).timestamp(),
            "change": change,
        }

    def _statistics(
        _hass: Any,
        _start: datetime,
        _end: datetime,
        _ids: Any,
        period: str,
        *_args: Any,
    ) -> dict[str, Any]:
        if period == "hour":
            return {"sensor.grid_import": [_row(hour, 60, 5.0)]}
        return {
            "sensor.grid_import": [
                _row(hour + timedelta(minutes=minutes), 5, 0.1)
                for minutes in (0, 5, 10, 15, 20)
            ]
        }

    monkeypatch.setattr(xray_energy, "statistics_during_period", _statistics)

    periods, until = xray_energy.changes_since(
        None,  # type: ignore[arg-type]
        {"sensor.grid_import"},
        midnight,
        now,
    )

    assert sum(periods["sensor.grid_import"].values()) == pytest.approx(0.4)
    assert until == midnight + timedelta(hours=13, minutes=20)


async def test_one_question_for_every_statistic(hass: HomeAssistant) -> None:
    """Test the statistics a question about today asks for, all at once.

    The meters, the sources, and the energy sensors not in the settings.
    Not the power sensors: today is energy.
    """
    async_set_up_home(hass)
    await async_set_energy_settings(hass)

    energy = await async_get_xray_energy(hass).async_map()

    assert today_asks(energy) == {
        "sensor.kitchen_group_energy",
        "sensor.dishwasher_energy",
        "sensor.fridge_energy",
        "sensor.washer_energy",
        "sensor.media_energy",
        "sensor.heater_energy",
        "sensor.plug_energy",
        "sensor.grid_import",
        "sensor.grid_export",
        "sensor.solar_energy",
    }


async def test_the_recorder_busy_migrating(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a recorder that cannot answer: nothing is known, nothing is 0."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    monkeypatch.setattr(
        "custom_components.spook.xray.energy.recorder_can_answer", lambda _hass: False
    )

    energy = await async_get_xray_energy(hass).async_map()
    answer = today_answer(energy, await async_energy_today(hass, energy))

    assert not answer["statistics"]
    assert answer["home"] is None
    assert answer["placed"] is None
    assert answer["meters"]["sensor.washer_energy"]["kwh"] is None


def _context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


async def _call(hass: HomeAssistant, name: str, **tool_args: Any) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), _context(None)
    )


async def test_energy_today_tool(hass: HomeAssistant, midnight: datetime) -> None:
    """Test the tool says today by room name, and the devices that used most."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    result = await _call(hass, "spook__xray_energy_today")

    assert not result.error, result.data
    data = result.data
    assert data["home"] == pytest.approx(
        _kwh("sensor.grid_import")
        + _kwh("sensor.solar_energy")
        - _kwh("sensor.grid_export"),
        abs=0.001,
    )
    rooms = {room["area"]: room for room in data["rooms"]}
    assert rooms["Laundry"]["kwh"] == pytest.approx(
        _kwh("sensor.washer_energy"), abs=0.001
    )
    assert rooms["Office"]["kwh"] is None
    assert rooms["Office"]["at_least"]
    assert data["using_most"][0]["name"] == "Kitchen group"
    assert data["not_on_energy_dashboard"] == NOT_ON_THE_DASHBOARD


async def test_energy_today_tool_by_floor(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test a floor is "at least" only for its counted rooms, as the panel says."""
    ids = async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    # Nothing measures in the bathroom, so it adds nothing up.
    for name in ("Laundry", "Bathroom"):
        ar.async_get(hass).async_update(ids[name], floor_id=upstairs.floor_id)

    result = await _call(hass, "spook__xray_energy_today")

    assert not result.error, result.data
    rooms = {room["area"]: room for room in result.data["rooms"]}
    floor = next(row for row in result.data["floors"] if row["id"] == upstairs.floor_id)
    assert floor["kwh"] == rooms["Laundry"]["kwh"]
    assert floor["at_least"] is False
    assert floor["rooms"] == ["Laundry"]


async def test_energy_today_tool_before_the_first_statistics(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test the tool says nothing is compiled yet, not 0 kWh."""
    async_set_up_home(hass)
    await async_set_energy_settings(hass)
    await _add_statistics(hass, midnight, None)

    result = await _call(hass, "spook__xray_energy_today")

    assert "not_known" in result.data
    assert "not 0 kWh" in result.data["not_known"]
    assert "home" not in result.data
    assert result.data["home_missing"] == [
        "sensor.grid_export",
        "sensor.grid_import",
        "sensor.solar_energy",
    ]


async def test_energy_today_tool_with_power_only(
    hass: HomeAssistant, midnight: datetime
) -> None:
    """Test energy settings with power only: never "not compiled yet".

    A grid with a power sensor and no energy sensor has no statistics to
    wait for, so the tool says what is missing instead.
    """
    async_set_up_home(hass)
    await async_set_energy_settings(
        hass,
        {
            "energy_sources": [
                {
                    "type": "grid",
                    "stat_energy_from": None,
                    "stat_energy_to": None,
                    "stat_rate": "sensor.grid_power",
                }
            ],
            "device_consumption": [],
            "device_consumption_water": [],
            "device_consumption_gas": [],
        },
    )
    await _add_statistics(hass, midnight, midnight + timedelta(hours=13, minutes=15))

    result = await _call(hass, "spook__xray_energy_today")

    assert result.data["set_up"]
    assert "power only" in result.data["not_known"]
    assert "not 0 kWh" not in result.data["not_known"]
    assert "home" not in result.data

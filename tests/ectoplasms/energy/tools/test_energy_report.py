"""Tests for the spook__energy_report tool.

The statistics are real: imported into the recorder the way an integration
imports them, one row per hour, and read back by Home Assistant's own
statistics code. Each meter grows by the same amount every hour of the day
before, so every number in the report can be worked out by hand.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.energy.data import ENERGY_SOURCE_SCHEMA
from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.energy.tools import energy_report
from custom_components.spook.energy_dashboard.report import (
    period_bounds,
    read_statistics,
)
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer
import pytest
from tests.ectoplasms.energy.tools.conftest import ENERGY, set_sensor

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__energy_report"

# The whole house: a grid connection with a cost statistic for its import
# and a price for its export, solar panels, a battery with totals and a
# state of charge, gas and water.
_SOURCES = [
    {
        "type": "grid",
        "stat_energy_from": "sensor.grid_import",
        "stat_energy_to": "sensor.grid_export",
        "stat_cost": "sensor.energy_bill",
        "number_energy_price_export": 0.1,
    },
    {"type": "solar", "stat_energy_from": "sensor.solar_production"},
    {
        "type": "battery",
        "stat_energy_from": "sensor.battery_out",
        "stat_energy_to": "sensor.battery_in",
        "stat_soc": "sensor.battery_level",
        "name": "Garage battery",
    },
    {"type": "gas", "stat_energy_from": "sensor.gas_meter"},
    {"type": "water", "stat_energy_from": "sensor.water_meter"},
]

# The lamp is plugged into the smart plug, which measures it too.
_DEVICES = [
    {"stat_consumption": "sensor.fridge_energy", "name": "Fridge"},
    {"stat_consumption": "sensor.smart_plug_energy"},
    {
        "stat_consumption": "sensor.lamp_energy",
        "name": "Lamp",
        "included_in_stat": "sensor.smart_plug_energy",
    },
]

# What each meter grows by in an hour, in its own unit and unit class.
_HOURLY: dict[str, tuple[float, str, str | None]] = {
    "sensor.grid_import": (1.0, "kWh", "energy"),
    "sensor.grid_export": (0.5, "kWh", "energy"),
    # In Wh, to be converted.
    "sensor.solar_production": (2000.0, "Wh", "energy"),
    "sensor.battery_in": (0.4, "kWh", "energy"),
    "sensor.battery_out": (0.3, "kWh", "energy"),
    "sensor.gas_meter": (0.1, "m³", "volume"),
    # In litres, to be converted.
    "sensor.water_meter": (10.0, "L", "volume"),
    "sensor.fridge_energy": (0.2, "kWh", "energy"),
    "sensor.smart_plug_energy": (0.5, "kWh", "energy"),
    "sensor.lamp_energy": (0.1, "kWh", "energy"),
    "sensor.battery_from_grid": (0.1, "kWh", "energy"),
    "sensor.battery_from_solar": (0.3, "kWh", "energy"),
    "sensor.battery_to_home": (0.2, "kWh", "energy"),
    "sensor.battery_to_grid": (0.1, "kWh", "energy"),
    "sensor.energy_bill": (0.3, "EUR", None),
    "sensor.grid_export_compensation": (0.05, "EUR", None),
}


def _yesterday() -> tuple[datetime, int]:
    """Return the start of yesterday, and how many hours it had."""
    start, end = period_bounds("yesterday", dt_util.now())
    return start, round((end - start) / timedelta(hours=1))


async def _add_meter(
    hass: HomeAssistant,
    statistic_id: str,
    hourly: float,
    unit: str,
    unit_class: str | None,
) -> None:
    """Have a meter grow by the same amount every hour of yesterday.

    With the hour before yesterday too, which the growth is measured from.
    """
    start, hours = _yesterday()
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": unit_class,
            "unit_of_measurement": unit,
        },
        [
            {
                "start": start + timedelta(hours=hour),
                "state": (hour + 1) * hourly,
                "sum": (hour + 1) * hourly,
            }
            for hour in range(-1, hours)
        ],
    )


async def _add_state_of_charge(hass: HomeAssistant) -> None:
    """Have the battery's charge go from 20 % to 95 % over yesterday."""
    start, hours = _yesterday()
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.battery_level",
            "unit_class": None,
            "unit_of_measurement": "%",
        },
        [
            {
                "start": start + timedelta(hours=hour),
                "mean": 50.0,
                "min": 20.0 if hour == 3 else 40.0,  # noqa: PLR2004
                "max": 95.0 if hour == 15 else 60.0,  # noqa: PLR2004
            }
            for hour in range(hours)
        ],
    )


async def _set_up(
    hass: HomeAssistant,
    energy: EnergyManager,
    *,
    sources: list[dict[str, Any]] | None = None,
    devices: list[dict[str, Any]] | None = None,
    missing: tuple[str, ...] = (),
) -> None:
    """Put the house on the energy dashboard, and its statistics in the recorder."""
    for object_id in ("smart_plug_energy", "lamp_energy", "grid_export"):
        set_sensor(hass, object_id, "1", "kWh", ENERGY)

    await energy.async_update(
        {
            "energy_sources": ENERGY_SOURCE_SCHEMA(
                _SOURCES if sources is None else sources
            ),
            "device_consumption": _DEVICES if devices is None else devices,
        }
    )
    await hass.async_block_till_done()

    for statistic_id, (hourly, unit, unit_class) in _HOURLY.items():
        if statistic_id not in missing:
            await _add_meter(hass, statistic_id, hourly, unit, unit_class)
    await _add_state_of_charge(hass)
    await async_wait_recording_done(hass)


async def test_energy_report(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test every number of a day, worked out by hand.

    The house used, each hour: 1 from the grid, plus 2 of solar, plus 0.3
    out of the battery, minus 0.5 to the grid, minus 0.4 into it. 2.4 kWh.
    The lamp is in the smart plug, so the devices add up to the fridge and
    the plug: 0.7 kWh, and 1.7 kWh is untracked.
    """
    await _set_up(hass, energy)
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert not result.error
    data = result.data
    assert data["period"]["name"] == "yesterday"
    assert data["period"]["time_zone"] == hass.config.time_zone

    electricity = data["electricity"]
    assert electricity["unit"] == "kWh"
    assert electricity["grid_import"] == pytest.approx(1.0 * hours)
    assert electricity["grid_export"] == pytest.approx(0.5 * hours)
    assert electricity["solar_production"] == pytest.approx(2.0 * hours)
    assert electricity["consumption"] == pytest.approx(2.4 * hours)
    assert electricity["consumption_from"] == "grid_solar_battery"
    assert electricity["devices_total"] == pytest.approx(0.7 * hours)
    assert electricity["untracked"] == pytest.approx(1.7 * hours)
    # 2 produced, 0.5 of it returned.
    assert electricity["solar_self_consumption_percent"] == 75.0  # noqa: PLR2004

    assert data["devices_total_count"] == 3  # noqa: PLR2004
    assert data["top_consumers"] == [
        {
            "statistic_id": "sensor.smart_plug_energy",
            "name": "Smart plug energy",
            "consumption": pytest.approx(0.5 * hours),
            "share_percent": pytest.approx(20.8, abs=0.1),
            "included_in": None,
        },
        {
            "statistic_id": "sensor.fridge_energy",
            "name": "Fridge",
            "consumption": pytest.approx(0.2 * hours),
            "share_percent": pytest.approx(8.3, abs=0.1),
            "included_in": None,
        },
        {
            "statistic_id": "sensor.lamp_energy",
            "name": "Lamp",
            "consumption": pytest.approx(0.1 * hours),
            "share_percent": pytest.approx(4.2, abs=0.1),
            "included_in": "sensor.smart_plug_energy",
        },
    ]

    assert data["battery"] == {
        "unit": "kWh",
        "charge": pytest.approx(0.4 * hours),
        "discharge": pytest.approx(0.3 * hours),
        "state_of_charge": [
            {
                "battery": "Garage battery",
                "statistic_id": "sensor.battery_level",
                "unit": "%",
                "min": 20.0,
                "max": 95.0,
            }
        ],
    }
    assert data["gas"] == {"usage": pytest.approx(0.1 * hours), "unit": "m³"}
    # 10 litres an hour.
    assert data["water"] == {"usage": pytest.approx(0.01 * hours), "unit": "m³"}

    assert data["cost"] == {
        "currency": "EUR",
        "grid_import": pytest.approx(0.3 * hours),
        "grid_export": pytest.approx(0.05 * hours),
        "total": pytest.approx(0.25 * hours),
    }
    assert (
        "sensor.gas_meter has no price or cost set on the energy dashboard."
        in (data["notes"])
    )
    # Exported energy may have come out of a battery with totals only.
    assert any("at least" in note for note in data["notes"])


async def test_a_battery_measured_per_direction(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a battery measured per direction, as the dashboard adds it up.

    Into it each hour: 0.1 from the grid and 0.3 from solar. Out of it: 0.2
    to the house and 0.1 to the grid. The house used 1 + 2 + 0.3 - 0.5 -
    0.4 = 2.4. Of the 0.5 returned to the grid, 0.1 came out of the
    battery, so the house kept 1.6 of the 2 the panels made.
    """
    await _set_up(
        hass,
        energy,
        sources=[
            *_SOURCES[:2],
            {
                "type": "battery",
                "stat_energy_from_grid": "sensor.battery_from_grid",
                "stat_energy_from_solar": "sensor.battery_from_solar",
                "stat_energy_to_home": "sensor.battery_to_home",
                "stat_energy_to_grid": "sensor.battery_to_grid",
                "stat_soc": "sensor.battery_charge_level",
            },
        ],
    )
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday")

    electricity = result.data["electricity"]
    assert electricity["consumption"] == pytest.approx(2.4 * hours)
    assert electricity["solar_self_consumption_percent"] == 80.0  # noqa: PLR2004
    battery = result.data["battery"]
    assert battery["charge"] == pytest.approx(0.4 * hours)
    assert battery["discharge"] == pytest.approx(0.3 * hours)
    assert battery["state_of_charge"] == []
    assert (
        "sensor.battery_charge_level has no long-term statistics for this "
        "period, so there is no state of charge to give."
    ) in result.data["notes"]
    assert not any("at least" in note for note in result.data["notes"])


async def test_top_consumers_limit(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the list is cut to the limit, and the sums still count every device."""
    await _set_up(hass, energy)
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday", limit=1)

    assert [row["statistic_id"] for row in result.data["top_consumers"]] == [
        "sensor.smart_plug_energy"
    ]
    assert result.data["electricity"]["devices_total"] == pytest.approx(0.7 * hours)


async def test_a_missing_device(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a device without statistics gets a note, and counts as untracked."""
    await _set_up(hass, energy, missing=("sensor.fridge_energy",))
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert "sensor.fridge_energy" not in {
        row["statistic_id"] for row in result.data["top_consumers"]
    }
    assert result.data["electricity"]["devices_total"] == pytest.approx(0.5 * hours)
    assert result.data["electricity"]["untracked"] == pytest.approx(1.9 * hours)
    assert (
        "sensor.fridge_energy has no long-term statistics for this period, so "
        "it is left out."
    ) in result.data["notes"]


_PER_DIRECTION = {
    "type": "battery",
    "stat_energy_from_grid": "sensor.battery_from_grid",
    "stat_energy_from_solar": "sensor.battery_from_solar",
    "stat_energy_to_home": "sensor.battery_to_home",
    "stat_energy_to_grid": "sensor.battery_to_grid",
}


async def test_a_battery_that_returned_an_unknown_amount_to_the_grid(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the solar share is unknown when the battery's export is.

    Any of the export may have come out of the battery. Counting it all as
    solar would give a share lower than it was, without a word.
    """
    await _set_up(
        hass,
        energy,
        sources=[*_SOURCES[:2], _PER_DIRECTION],
        missing=("sensor.battery_to_grid",),
    )

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert result.data["electricity"]["solar_self_consumption_percent"] is None


async def test_a_battery_per_direction_next_to_one_with_totals(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the share is a lower bound with a battery that has totals only.

    What the battery measured per direction returned is taken off the
    export. The one with totals may have returned some too.
    """
    await _set_up(hass, energy, sources=[*_SOURCES[:3], _PER_DIRECTION])

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert result.data["electricity"]["solar_self_consumption_percent"] == 80.0  # noqa: PLR2004
    assert any("at least" in note for note in result.data["notes"])


async def test_a_missing_meter_of_the_house(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a grid meter without statistics leaves the house's use unknown.

    Counting it as zero would make the house use more than it did. What
    hangs off that number is unknown too, not guessed.
    """
    await _set_up(hass, energy, missing=("sensor.grid_export",))

    result = await call(_NAME, hass_admin_user, period="yesterday")

    electricity = result.data["electricity"]
    assert electricity["grid_export"] is None
    assert electricity["consumption"] is None
    assert electricity["untracked"] is None
    assert electricity["solar_self_consumption_percent"] is None
    assert all(row["share_percent"] is None for row in result.data["top_consumers"])
    notes = result.data["notes"]
    assert any(note.startswith("What the house used is not given") for note in notes)
    # Once, although it is missing from several sums.
    assert sum(note.startswith("sensor.grid_export has no") for note in notes) == 1


async def test_without_prices(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test no cost without prices, and a note that says so."""
    await _set_up(
        hass,
        energy,
        sources=[{"type": "grid", "stat_energy_from": "sensor.grid_import"}],
    )
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert result.data["cost"] is None
    assert result.data["notes"] == [
        (
            "No prices or costs are set on the energy dashboard, so there is no "
            "cost to give."
        )
    ]
    # Without solar or a battery, the house used what came from the grid.
    assert result.data["electricity"]["consumption"] == pytest.approx(1.0 * hours)
    assert result.data["electricity"]["solar_self_consumption_percent"] is None
    assert result.data["battery"] is None
    assert result.data["gas"] is None


async def test_a_price_without_its_cost_statistics(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a cost sensor without statistics yet gives no cost, and says why."""
    await _set_up(
        hass,
        energy,
        sources=[
            {
                "type": "grid",
                "stat_energy_from": "sensor.grid_import",
                "number_energy_price": 0.3,
            }
        ],
    )

    result = await call(_NAME, hass_admin_user, period="yesterday")

    assert result.data["cost"] is None
    assert result.data["notes"] == [
        (
            "The cost of sensor.grid_import is in sensor.grid_import_cost, which "
            "has no long-term statistics for this period, so its cost is left out."
        )
    ]


async def test_a_whole_house_meter(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a meter of the whole house is what the house used, as on the dashboard."""
    await _set_up(
        hass,
        energy,
        sources=[
            *_SOURCES,
            {"type": "home", "stat_energy_to": "sensor.fridge_energy"},
        ],
        devices=[],
    )
    _, hours = _yesterday()

    result = await call(_NAME, hass_admin_user, period="yesterday")

    electricity = result.data["electricity"]
    assert electricity["consumption_from"] == "home_meter"
    assert electricity["consumption"] == pytest.approx(0.2 * hours)
    assert electricity["home_meter"] == pytest.approx(0.2 * hours)
    # Nothing to subtract devices from.
    assert electricity["untracked"] is None


async def test_a_custom_period(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a start and end, in local time when they give no offset."""
    await _set_up(hass, energy)
    start, _ = _yesterday()
    local_start = dt_util.as_local(start).replace(tzinfo=None)

    result = await call(
        _NAME,
        hass_admin_user,
        start_time=(local_start + timedelta(hours=2)).isoformat(),
        end_time=(local_start + timedelta(hours=5)).isoformat(),
    )

    assert not result.error
    assert result.data["period"]["name"] is None
    assert result.data["electricity"]["grid_import"] == pytest.approx(3.0)


@pytest.mark.usefixtures("energy")
async def test_a_day_that_starts_half_past_the_hour(hass: HomeAssistant) -> None:
    """Test a day in India is read the way the same period in UTC is.

    Local midnight there is half past the hour in UTC. The recorder splits
    off a part hour by the minute of what it is handed, and reads it as UTC.
    """
    await hass.config.async_set_time_zone("Asia/Kolkata")
    start, end = period_bounds("yesterday", dt_util.now())
    first = dt_util.as_utc(start).replace(minute=0) - timedelta(hours=2)
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.grid_import",
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        [
            {"start": first + timedelta(hours=hour), "state": hour, "sum": hour}
            for hour in range(30)
        ],
    )
    await async_wait_recording_done(hass)
    wanted = {"sensor.grid_import": {"change"}}

    local = await get_instance(hass).async_add_executor_job(
        read_statistics, hass, start, end, wanted
    )
    utc = await get_instance(hass).async_add_executor_job(
        read_statistics, hass, dt_util.as_utc(start), dt_util.as_utc(end), wanted
    )

    assert local == utc
    # The whole hours inside the day: the half hours at either end have no
    # five minute statistics here.
    assert local["sensor.grid_import"].change == pytest.approx(23.0)


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"period": "today", "start_time": "2026-12-01T00:00:00"}, "not both"),
        ({"end_time": "2026-12-01T00:00:00"}, "needs a start_time"),
        (
            {"start_time": "2026-12-02T00:00:00", "end_time": "2026-12-01T00:00:00"},
            "after its start",
        ),
    ],
)
@pytest.mark.usefixtures("energy")
async def test_a_period_that_does_not_add_up(
    hass_admin_user: MockUser,
    call: CallTool,
    args: dict[str, str],
    message: str,
) -> None:
    """Test contradicting arguments are refused, not guessed at."""
    result = await call(_NAME, hass_admin_user, **args)

    assert result.error
    assert message in result.data["error"]


async def test_nothing_on_the_dashboard(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test an empty dashboard is said to be empty."""
    await energy.async_update({"energy_sources": [], "device_consumption": []})

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "spook__energy_gaps" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_the_recorder_does_not_answer(
    hass_admin_user: MockUser,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a recorder that does not answer in time is said to, not waited on."""

    async def _no_answer(*_args: object) -> None:
        raise RecorderDidNotAnswer

    monkeypatch.setattr(energy_report, "async_ask_in_time", _no_answer)

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "did not answer in time" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_the_recorder_is_migrating(
    hass_admin_user: MockUser,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test nothing is asked of a recorder that is upgrading its database."""
    monkeypatch.setattr(energy_report, "recorder_can_answer", lambda _hass: False)

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "upgrading" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_report_without_a_user(call: CallTool) -> None:
    """Test reading needs no user, as other read-only tools."""
    result = await call(_NAME, None)

    assert not result.error


@pytest.mark.usefixtures("energy")
async def test_report_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is told no."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]


@pytest.mark.parametrize(
    ("name", "start", "end"),
    [
        ("today", "2026-12-03T00:00:00", "2026-12-03T15:30:00"),
        ("yesterday", "2026-12-02T00:00:00", "2026-12-03T00:00:00"),
        ("this_week", "2026-11-30T00:00:00", "2026-12-03T15:30:00"),
        ("last_week", "2026-11-23T00:00:00", "2026-11-30T00:00:00"),
        ("this_month", "2026-12-01T00:00:00", "2026-12-03T15:30:00"),
        ("last_month", "2026-11-01T00:00:00", "2026-12-01T00:00:00"),
        ("last_30_days", "2026-11-04T00:00:00", "2026-12-03T15:30:00"),
    ],
)
@pytest.mark.usefixtures("hass")
def test_period_bounds(name: str, start: str, end: str) -> None:
    """Test each named period, on a Thursday afternoon in the house's time zone."""
    now = datetime(2026, 12, 3, 15, 30, tzinfo=dt_util.get_default_time_zone())

    found = period_bounds(name, now)

    assert [moment.replace(tzinfo=None).isoformat() for moment in found] == [
        start,
        end,
    ]

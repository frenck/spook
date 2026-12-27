"""Tests for the spook__energy_gaps tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util

from custom_components.spook.energy_dashboard import device_gaps as energy_device_gaps
from custom_components.spook.energy_dashboard import tools as energy_tools
from custom_components.spook.house import next_steps
from custom_components.spook.ectoplasms.energy.tools.energy_gaps import USED
from custom_components.spook.recorder_database.questions import RecorderDidNotAnswer

import pytest
from tests.ectoplasms.energy.tools.conftest import (
    ENERGY,
    ENERGY_TOOLS,
    POWER,
    add_powercalc_energy,
    add_powercalc_power,
    llm_context,
    offered,
    set_sensor,
)
from tests.energy_settings_helpers import async_save_energy, energy_lists

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__energy_gaps"


def _ids(rows: list[dict[str, Any]]) -> list[Any]:
    """Return the entity IDs of the rows, in their order."""
    return [row["entity_id"] for row in rows]


def _by_id(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Return the rows by the sensor they are about."""
    return {row["entity_id"]: row for row in rows}


def _sensor_on_new_device(
    hass: HomeAssistant,
    object_id: str,
    device_name: str,
    unit: str,
    attributes: dict[str, Any],
    **device: Any,
) -> str:
    """Put a sensor on a device of its own, and return the device's ID."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    made = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", device_name)},
        name=device_name,
        **device,
    )
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        object_id,
        suggested_object_id=object_id,
        config_entry=entry,
        device_id=made.id,
    )
    set_sensor(hass, object_id, "1", unit, attributes)
    return made.id


def _device_of(hass: HomeAssistant, entity_id: str) -> str:
    """Return the device of an entity."""
    entry = er.async_get(hass).async_get(entity_id)
    assert entry is not None
    assert entry.device_id is not None
    return entry.device_id


@pytest.mark.usefixtures("recorder_mock")
def test_no_energy_integration_no_tools(hass: HomeAssistant) -> None:
    """Test no energy tool is handed out without the energy integration."""
    assert not offered(hass) & ENERGY_TOOLS


@pytest.mark.usefixtures("energy")
def test_energy_integration_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every energy tool is handed out once it is set up."""
    assert offered(hass) >= ENERGY_TOOLS


@pytest.mark.usefixtures("energy")
async def test_energy_gaps(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test one recommendation per device, with device and area.

    Not what is on the dashboard in any way: the grid's meter and power
    sensor, and the fridge. Not a power sensor in a unit that makes no
    energy unit either. The smart plug measures its own energy: that sensor,
    and its power sensor is left out. Nothing used is known, so by name.
    """
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["devices_total"] == 4  # noqa: PLR2004
    assert result.data["skipped_total"] == 0
    rows = result.data["devices"]
    assert _ids(rows) == [
        "sensor.dishwasher_power",
        "sensor.smart_plug_energy",
        "sensor.solar_production",
        "sensor.washing_machine_power",
    ]
    dishwasher, plug, solar, washer = rows
    assert dishwasher == {
        "entity_id": "sensor.dishwasher_power",
        "name": "Dishwasher power",
        "device": "Dishwasher",
        "area": "Kitchen",
        "recommendation": "create_integral",
        "unit": "kW",
        "power_entity_id": "sensor.dishwasher_power",
        "included_in": None,
        "estimate": False,
        "production": False,
        USED: None,
        "reason": dishwasher["reason"],
    }
    assert "integral helper" in dishwasher["reason"]
    assert plug["recommendation"] == "add_existing"
    assert plug["power_entity_id"] is None
    assert "measures its own energy" in plug["reason"]
    assert washer["recommendation"] == "create_integral"

    # Without a device, a name is all there is: a question, not a skip.
    assert solar["recommendation"] == "add_existing"
    assert solar["production"] is False
    assert "sounds like energy made" in solar["ask"]
    assert "ask" not in plug


@pytest.mark.usefixtures("energy")
async def test_ranked_by_what_was_used(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the device that used the most over the last 30 days comes first.

    Read from the long-term statistics: the change of an energy meter, the
    mean of a power sensor over its hours. Without statistics, by name after.
    """
    now = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    hours = range(1, 49)

    # The plug's meter starts at nothing, the way a new one does: its first
    # row is 0, then 0.1 kWh an hour, 4.7 kWh in all. The dishwasher uses
    # 2 kW for 48 hours: 96 kWh.
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.smart_plug_energy",
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        # Counting up from nothing: the recorder counts the change of the
        # first row from 0, so a meter that starts high would count its
        # whole sum as used on its first day.
        [
            {
                "start": now - timedelta(hours=hour),
                "sum": (len(hours) - hour) * 0.1,
                "state": 0,
            }
            for hour in hours
        ],
    )
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.dishwasher_power",
            "unit_class": "power",
            "unit_of_measurement": "kW",
        },
        [
            {"start": now - timedelta(hours=hour), "mean": 2, "min": 2, "max": 2}
            for hour in hours
        ],
    )
    await async_wait_recording_done(hass)

    result = await call(_NAME, hass_admin_user)

    rows = result.data["devices"]
    assert _ids(rows) == [
        "sensor.dishwasher_power",
        "sensor.smart_plug_energy",
        "sensor.solar_production",
        "sensor.washing_machine_power",
    ]
    dishwasher, plug, *rest = rows
    assert dishwasher[USED] == 96  # noqa: PLR2004
    assert plug[USED] == 4.7  # noqa: PLR2004
    assert all(row[USED] is None for row in rest)
    assert "note" not in result.data


@pytest.mark.usefixtures("energy")
async def test_a_power_sensor_counts_the_hours_it_has(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a power sensor counts only the hours its statistics have.

    Two hours at 0.5 kW is 1 kWh. Not a day's worth because its first day
    has only just begun.
    """
    now = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": "sensor.dishwasher_power",
            "unit_class": "power",
            "unit_of_measurement": "kW",
        },
        [
            {"start": now - timedelta(hours=hour), "mean": 0.5, "min": 0.5, "max": 0.5}
            for hour in (1, 2)
        ],
    )
    await async_wait_recording_done(hass)

    result = await call(_NAME, hass_admin_user)

    assert _by_id(result.data["devices"])["sensor.dishwasher_power"][USED] == 1


@pytest.mark.usefixtures("energy")
async def test_by_name_when_the_recorder_does_not_answer(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a recorder that does not answer in time leaves them by name, said."""
    with patch.object(
        energy_device_gaps,
        "async_ask_in_time",
        side_effect=RecorderDidNotAnswer("busy"),
    ):
        result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["devices_total"] == 4  # noqa: PLR2004
    assert "did not answer in time" in result.data["note"]


@pytest.mark.usefixtures("energy")
async def test_a_power_sensor_with_an_energy_sensor_made_is_that_one(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device with an integral made already gets that one added."""
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )

    result = await call(_NAME, hass_admin_user)

    rows = _by_id(result.data["devices"])
    assert "sensor.washing_machine_power" not in rows
    row = rows[made.data["entity_id"]]
    assert row["recommendation"] == "add_existing"
    assert row["power_entity_id"] == "sensor.washing_machine_power"
    assert row["device"] == "Washing machine"


async def test_an_energy_sensor_on_the_dashboard_is_no_gap(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a device that went on the dashboard is no longer listed.

    Not with its energy sensor, and not with its power sensor either: that
    one is counted with the energy on the dashboard.
    """
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    assert "sensor.smart_plug_energy" not in _ids(result.data["devices"])
    assert "sensor.smart_plug_power" not in _ids(result.data["devices"])
    assert not result.data["skipped"]


@pytest.mark.usefixtures("energy")
async def test_a_second_meter_of_a_device_on_the_dashboard_is_skipped(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test another energy sensor of the fridge is skipped, saying why.

    The fridge is on the dashboard. A second meter counts it twice, unless
    it measures a part: the person knows.
    """
    fridge = _device_of(hass, "sensor.fridge_energy")
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "fridge_today",
        suggested_object_id="fridge_today",
        device_id=fridge,
    )
    set_sensor(hass, "fridge_today", "1", "kWh", ENERGY)
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "fridge_power",
        suggested_object_id="fridge_power",
        device_id=fridge,
    )
    set_sensor(hass, "fridge_power", "80", "W", POWER)

    result = await call(_NAME, hass_admin_user)

    assert "sensor.fridge_power" not in _ids(result.data["devices"])
    (skipped,) = result.data["skipped"]
    assert skipped["entity_id"] == "sensor.fridge_today"
    assert skipped["recommendation"] == "skip"
    assert "included_in sensor.fridge_energy" in skipped["reason"]


async def test_production_is_skipped(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the power of an inverter that is a solar source is no consumer."""
    inverter = _sensor_on_new_device(hass, "inverter_energy", "Inverter", "kWh", ENERGY)
    er.async_get(hass).async_get_or_create(
        "sensor", "test", "dc_power", suggested_object_id="dc_power", device_id=inverter
    )
    set_sensor(hass, "dc_power", "1500", "W", POWER)
    await async_save_energy(
        energy,
        {
            "energy_sources": [
                *energy_lists(energy)["energy_sources"],
                {"type": "solar", "stat_energy_from": "sensor.inverter_energy"},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    (skipped,) = result.data["skipped"]
    assert skipped["entity_id"] == "sensor.dc_power"
    assert skipped["production"] is True
    assert "solar" in skipped["reason"]
    assert "sensor.dc_power" not in _ids(result.data["devices"])


async def test_included_in_where_the_registry_shows_it(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a lamp connected through a metered plug on the dashboard is part of it.

    Only through the device registry: a lamp in the same room is nothing.
    """
    plug = _device_of(hass, "sensor.smart_plug_energy")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )
    _sensor_on_new_device(hass, "lamp_power", "Lamp", "W", POWER, via_device_id=plug)
    _sensor_on_new_device(hass, "desk_lamp_power", "Desk lamp", "W", POWER)

    result = await call(_NAME, hass_admin_user)

    rows = _by_id(result.data["devices"])
    assert rows["sensor.lamp_power"]["included_in"] == "sensor.smart_plug_energy"
    assert rows["sensor.desk_lamp_power"]["included_in"] is None


async def test_a_child_device_is_included_in_its_parent(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a child device is part of its parent on the dashboard.

    A child device has no via_device_id: reading it is a deprecation
    warning, and an error from Home Assistant 2027.9.
    """
    plug = _device_of(hass, "sensor.smart_plug_energy")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )
    device_registry = dr.async_get(hass)
    parent = device_registry.async_get(plug)
    assert parent is not None
    # A child device belongs to the config entry of its parent.
    entry = hass.config_entries.async_get_entry(parent.config_entry_id)
    socket = device_registry.async_get_or_create_child(
        config_entry_id=parent.config_entry_id,
        identifiers={("test", "socket")},
        name="Socket",
        parent_device_id=plug,
    )
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "socket_power",
        suggested_object_id="socket_power",
        config_entry=entry,
        device_id=socket.id,
    )
    set_sensor(hass, "socket_power", "1", "W", POWER)

    result = await call(_NAME, hass_admin_user)

    rows = _by_id(result.data["devices"])
    assert rows["sensor.socket_power"]["included_in"] == "sensor.smart_plug_energy"
    assert "ChildDeviceEntry" not in caplog.text


@pytest.mark.usefixtures("energy")
async def test_powercalc_goes_first(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's energy sensor is the pick for its device, always.

    Next to a meter of the device and next to a power sensor that measures,
    and on a device that measures nothing. Marked an estimate, and never
    called measured.
    """
    plug_estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    washer_estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")
    _sensor_on_new_device(hass, "hue_temperature", "Hue bulb", "°C", {})
    hue_estimate = add_powercalc_energy(hass, "hue_estimate", "Hue bulb")

    result = await call(_NAME, hass_admin_user)
    rows = _by_id(result.data["devices"])

    for estimate in (plug_estimate, washer_estimate, hue_estimate):
        assert rows[estimate]["recommendation"] == "add_existing"
        assert rows[estimate]["estimate"] is True
        assert "PowerCalc" in rows[estimate]["reason"]
        assert "measur" not in rows[estimate]["reason"]
        assert "call it one" in rows[estimate]["reason"]

    # The meter of the smart plug may count what PowerCalc does not: asked.
    assert (
        "sensor.smart_plug_energy is another meter of this device"
        in rows[plug_estimate]["reason"]
    )
    assert "Ask the person" in rows[plug_estimate]["reason"]
    assert rows[plug_estimate]["alternatives"] == ["sensor.smart_plug_energy"]
    assert "sensor.smart_plug_energy" not in rows
    assert "sensor.washing_machine_power" not in rows
    assert not [
        row
        for row in rows.values()
        if row["recommendation"] == "create_integral"
        and row["device"] in {"Smart plug", "Washing machine", "Hue bulb"}
    ]


@pytest.mark.usefixtures("energy")
async def test_powercalc_that_is_no_estimate_goes_first_too(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's energy from a real power sensor is picked, not an estimate."""
    powercalc = add_powercalc_energy(
        hass, "smart_plug_powercalc", "Smart plug", "real_power"
    )

    result = await call(_NAME, hass_admin_user)
    rows = _by_id(result.data["devices"])

    assert rows[powercalc]["recommendation"] == "add_existing"
    assert rows[powercalc]["estimate"] is False
    assert "measur" not in rows[powercalc]["reason"]
    assert "sensor.smart_plug_energy" not in rows


@pytest.mark.usefixtures("energy")
async def test_powercalc_power_and_energy(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device with only PowerCalc's power and energy gets its energy.

    Never an integral of PowerCalc's power, and its power is no measurement.
    """
    _sensor_on_new_device(hass, "lamp_temperature", "Lamp", "°C", {})
    estimate = add_powercalc_energy(hass, "lamp_energy", "Lamp", power="lamp_power")

    result = await call(_NAME, hass_admin_user)
    rows = _by_id(result.data["devices"])

    assert rows[estimate]["recommendation"] == "add_existing"
    assert rows[estimate]["estimate"] is True
    assert "sensor.lamp_power" not in rows
    assert all("measured power" not in row["reason"] for row in result.data["devices"])


@pytest.mark.usefixtures("energy")
async def test_powercalc_power_without_its_energy_sensor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's power alone gets the advice to turn its energy on.

    Not an integral: PowerCalc makes its own energy sensor. Also next to a
    power sensor of the device that measures, and next to its meter.
    """
    _sensor_on_new_device(hass, "lamp_temperature", "Lamp", "°C", {})
    lamp = add_powercalc_power(hass, "lamp_power", "Lamp")
    washer = add_powercalc_power(hass, "washer_powercalc_power", "Washing machine")
    plug = add_powercalc_power(hass, "plug_powercalc_power", "Smart plug")

    result = await call(_NAME, hass_admin_user)
    rows = _by_id(result.data["devices"])

    assert "sensor.smart_plug_energy" not in rows
    assert "sensor.smart_plug_energy" in rows[plug]["alternatives"]
    for power in (lamp, washer, plug):
        assert rows[power]["recommendation"] == "turn_on_powercalc_energy"
        assert rows[power]["power_entity_id"] == power
        assert "create energy sensor" in rows[power]["reason"]
        assert "not an integral helper" in rows[power]["reason"]
    assert "sensor.washing_machine_power" not in rows
    assert rows[washer]["alternatives"] == ["sensor.washing_machine_power"]


@pytest.mark.usefixtures("energy")
async def test_powercalc_energy_the_dashboard_would_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device whose PowerCalc energy is not taken gets no integral either."""
    estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")
    get_instance(hass).entity_filter = lambda entity_id: entity_id != estimate

    result = await call(_NAME, hass_admin_user)

    skipped = _by_id(result.data["skipped"])
    assert estimate in skipped["sensor.washing_machine_power"]["reason"]
    assert "PowerCalc" in skipped["sensor.washing_machine_power"]["reason"]
    assert "sensor.washing_machine_power" not in _by_id(result.data["devices"])


@pytest.mark.usefixtures("energy")
async def test_a_powercalc_group_without_a_device_is_one_device(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test PowerCalc's group power and energy, on no device, are one device.

    Its energy goes on, its power is no second row. Once its energy is on
    the dashboard, its power is no gap at all, and no rejection either.
    """
    estimate = add_powercalc_energy(
        hass, "group_energy", None, "group", power="group_power"
    )

    result = await call(_NAME, hass_admin_user)

    rows = _by_id(result.data["devices"])
    assert rows[estimate]["recommendation"] == "add_existing"
    assert "sensor.group_power" not in rows
    assert not result.data["skipped"]

    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": estimate},
            ]
        },
    )

    result = await call(_NAME, hass_admin_user)

    assert "sensor.group_power" not in _by_id(result.data["devices"])
    assert not result.data["skipped"]


@pytest.mark.usefixtures("energy")
async def test_powercalc_power_with_an_integral_made_from_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an integral of PowerCalc's power does not hide PowerCalc.

    The integral is off the dashboard: the advice is still to turn on
    PowerCalc's own energy sensor, not to add the integral.
    """
    _sensor_on_new_device(hass, "lamp_temperature", "Lamp", "°C", {})
    power = add_powercalc_power(hass, "lamp_power", "Lamp")
    state = hass.states.get(power)
    assert state is not None
    integral = await energy_tools.async_make_integral(hass, state, "Lamp energy")
    assert isinstance(integral, str)

    result = await call(_NAME, hass_admin_user)

    rows = _by_id(result.data["devices"])
    assert rows[power]["recommendation"] == "turn_on_powercalc_energy"
    assert integral not in rows


@pytest.mark.usefixtures("energy")
async def test_an_integral_of_unavailable_powercalc_power_is_no_meter(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an integral of PowerCalc's power stays PowerCalc's while that is down.

    Without a device, and with its source unavailable, the registry still
    says the source is PowerCalc's: the integral is never offered to add.
    """
    power = add_powercalc_power(hass, "group_power", None, "group")
    state = hass.states.get(power)
    assert state is not None
    integral = await energy_tools.async_make_integral(hass, state, "Group energy")
    assert isinstance(integral, str)
    assert er.async_get(hass).async_get(integral).device_id is None
    hass.states.async_set(power, "unavailable", {})
    set_sensor(hass, integral.removeprefix("sensor."), "3", "kWh", ENERGY)

    result = await call(_NAME, hass_admin_user)

    assert integral not in _by_id(result.data["devices"])


@pytest.mark.usefixtures("energy")
async def test_powercalc_power_that_is_no_estimate(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's power from a real power sensor is not called an estimate."""
    power = add_powercalc_power(
        hass, "washer_powercalc_power", "Washing machine", "real_power"
    )

    result = await call(_NAME, hass_admin_user)

    row = _by_id(result.data["devices"])[power]
    assert row["recommendation"] == "turn_on_powercalc_energy"
    assert row["estimate"] is False
    assert "estimate" not in row["reason"]


@pytest.mark.usefixtures("energy")
async def test_a_device_whose_meter_the_dashboard_would_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device that measures its energy gets no integral of its power.

    Its meter is not taken as it is: that is said, not made around.
    """
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.smart_plug_energy"
    )

    result = await call(_NAME, hass_admin_user)

    (skipped,) = result.data["skipped"]
    assert skipped["entity_id"] == "sensor.smart_plug_power"
    assert "sensor.smart_plug_energy" in skipped["reason"]


@pytest.mark.usefixtures("energy")
async def test_what_the_dashboard_would_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test energy sensors the dashboard would refuse are not offered."""
    # Measured without a last reset, and in a unit that is no energy.
    set_sensor(
        hass, "smart_plug_energy", "3", "kWh", {**ENERGY, "state_class": "measurement"}
    )
    set_sensor(hass, "solar_production", "3", "W", ENERGY)
    set_sensor(hass, "attic_energy", "3", "kWh", ENERGY)
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.attic_energy"
    )

    result = await call(_NAME, hass_admin_user)

    assert not {
        "sensor.smart_plug_energy",
        "sensor.solar_production",
        "sensor.attic_energy",
    } & set(_ids(result.data["devices"]))


@pytest.mark.usefixtures("energy")
async def test_the_dashboards_own_power_sensors_are_no_gap(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the power sensors the energy dashboard made itself are left out."""
    er.async_get(hass).async_get_or_create(
        "sensor", "energy", "grid_power_inverted", suggested_object_id="inverted"
    )
    set_sensor(hass, "inverted", "-800", "W", POWER)

    result = await call(_NAME, hass_admin_user)

    assert "sensor.inverted" not in _ids(result.data["devices"])


@pytest.mark.usefixtures("energy")
async def test_limit(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test each list is cut to the limit, and says how many there are."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["devices_total"] == 4  # noqa: PLR2004
    assert _ids(result.data["devices"]) == ["sensor.dishwasher_power"]


@pytest.mark.usefixtures("energy")
async def test_gaps_without_a_user(call: CallTool) -> None:
    """Test reading needs no user, as other read-only tools."""
    result = await call(_NAME, None)

    assert not result.error


@pytest.mark.usefixtures("energy")
async def test_gaps_are_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is told no."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]


@pytest.mark.usefixtures("energy")
async def test_next_steps_counts_devices(hass: HomeAssistant) -> None:
    """Test the queue of next steps counts devices, the way the tool lists them.

    The smart plug has a power and an energy sensor, and is one device. The
    skipped ones are no step.
    """
    (source,) = (
        source for source in next_steps.SOURCES if source.name == "energy_gaps"
    )
    steps = await source.read(hass, llm_context(None))

    (step,) = steps
    assert step.count == 4  # noqa: PLR2004
    assert step.unit == "devices"
    assert "Smart plug" in step.fact

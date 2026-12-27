"""Tests for the energy.add_device and energy.remove_device actions.

The energy dashboard is Home Assistant's own, with its recorder and its
preferences, holding a grid connection and the fridge as an individual
device. What the actions write is read back from its manager, and every
write is counted: a call that changes nothing writes nothing.
"""

# pylint: disable=redefined-outer-name,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_add_external_statistics
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.util import dt as dt_util

from custom_components.spook.energy_dashboard import core_format
from custom_components.spook.energy_dashboard import devices as energy_devices
from custom_components.spook.energy_dashboard import tools as energy_tools
from custom_components.spook.ectoplasms.energy.services import (
    add_device,
    remove_device,
)
import pytest
from tests.ectoplasms.energy.tools.conftest import ENERGY, POWER, before, set_sensor
from tests.energy_settings_helpers import async_save_energy, energy_lists

if TYPE_CHECKING:
    from collections.abc import Iterator
    from unittest.mock import MagicMock

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

pytestmark = pytest.mark.usefixtures("spook_translations")

FRIDGE = {"stat_consumption": "sensor.fridge_energy", "name": "Fridge"}
SMART_PLUG = "sensor.smart_plug_energy"
HEAT_PUMP = "sensor.heat_pump_energy"
COMPRESSOR = "sensor.heat_pump_compressor_energy"
SUPPLIER = "supplier:energy_used"


# What a write of the electricity devices hands the energy manager: the list
# itself, or all devices when it keeps them by resource.
_WRITTEN = "devices" if core_format.BY_RESOURCE else "device_consumption"


@pytest.fixture(autouse=True)
def actions(hass: HomeAssistant, energy: EnergyManager) -> None:
    """Register both actions, once the energy dashboard is there."""
    _ = energy
    assert add_device.SpookService(hass).async_register()
    assert remove_device.SpookService(hass).async_register()

    # A heat pump that meters itself, and its compressor, metered on its own.
    set_sensor(hass, "heat_pump_energy", "812", "kWh", ENERGY)
    set_sensor(hass, "heat_pump_compressor_energy", "655", "kWh", ENERGY)


@pytest.fixture
def writes(energy: EnergyManager) -> Iterator[MagicMock]:
    """Count the writes to the energy preferences."""
    with patch.object(energy, "async_update", wraps=energy.async_update) as update:
        yield update


async def _add(hass: HomeAssistant, **data: Any) -> None:
    """Add individual devices, the way an automation does."""
    await hass.services.async_call("energy", "add_device", data, blocking=True)


async def _remove(hass: HomeAssistant, **data: Any) -> None:
    """Remove individual devices, the way an automation does."""
    await hass.services.async_call("energy", "remove_device", data, blocking=True)


def _devices(energy: EnergyManager) -> list[dict[str, Any]]:
    """Return the individual devices on the energy dashboard."""
    assert energy.data is not None
    return list(energy_lists(energy)["device_consumption"])


async def test_a_new_smart_plug(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device goes on after the others, with the rest left be."""
    preferences = before(energy)

    await _add(
        hass,
        stat_consumption=SMART_PLUG,
        name="Desk",
        stat_rate="sensor.smart_plug_power",
    )

    assert _devices(energy) == [
        FRIDGE,
        {
            "stat_consumption": SMART_PLUG,
            "name": "Desk",
            "stat_rate": "sensor.smart_plug_power",
        },
    ]
    assert energy.data is not None
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]
    assert energy_lists(energy)["device_consumption_water"] == []
    assert writes.call_count == 1
    assert set(writes.call_args.args[0]) == {_WRITTEN}


async def test_a_heat_pump_inside_the_main_meter(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test devices can say they are part of a device on the list."""
    await _add(hass, stat_consumption=HEAT_PUMP)

    await _add(hass, stat_consumption=[COMPRESSOR], included_in_stat=HEAT_PUMP)

    assert _devices(energy) == [
        FRIDGE,
        {"stat_consumption": HEAT_PUMP},
        {"stat_consumption": COMPRESSOR, "included_in_stat": HEAT_PUMP},
    ]


async def test_a_made_energy_sensor_brings_its_power_along(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test an energy sensor made from a power sensor shows that power, like the tool."""
    power = hass.states.get("sensor.washing_machine_power")
    assert power is not None
    made = await energy_tools.async_make_integral(hass, power, "Washing machine")
    assert isinstance(made, str)

    await _add(hass, stat_consumption=made)

    assert _devices(energy)[-1] == {
        "stat_consumption": made,
        "stat_rate": "sensor.washing_machine_power",
    }


async def test_asked_again_writes_nothing(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device on the list with what is asked is no change, and no error."""
    await _add(hass, stat_consumption=SMART_PLUG, name="Desk")
    preferences = before(energy)
    writes.reset_mock()

    await _add(hass, stat_consumption=SMART_PLUG, name="Desk")
    await _add(hass, stat_consumption=[SMART_PLUG, "sensor.fridge_energy"])

    assert writes.call_count == 0
    assert before(energy) == preferences


async def test_a_device_on_the_list_gets_what_is_given(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test given fields change a device on the list, and only those."""
    await _add(hass, stat_consumption="sensor.fridge_energy", name="Kitchen fridge")

    assert _devices(energy) == [
        {"stat_consumption": "sensor.fridge_energy", "name": "Kitchen fridge"}
    ]
    assert writes.call_count == 1
    writes.reset_mock()

    # Empty, or null in YAML, takes it away again.
    await _add(hass, stat_consumption="sensor.fridge_energy", name="")

    assert _devices(energy) == [{"stat_consumption": "sensor.fridge_energy"}]
    assert writes.call_count == 1


async def test_a_device_on_the_list_is_not_checked_again(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test a device on the list gets its name, whatever its sensor says now."""
    hass.states.async_set("sensor.fridge_energy", "unavailable")

    await _add(hass, stat_consumption="sensor.fridge_energy", name="Old fridge")

    assert _devices(energy) == [
        {"stat_consumption": "sensor.fridge_energy", "name": "Old fridge"}
    ]


@pytest.mark.parametrize(
    ("statistic_id", "message"),
    [
        ("light.kitchen", r"light\.kitchen is not a sensor"),
        ("sensor.nothing_here", r"There is no sensor\.nothing_here"),
        ("sensor.washing_machine_power", "measures power"),
        (
            "sensor.living_room_temperature",
            "has device class none, and an individual device",
        ),
        ("sensor.gas_meter", "has device class gas"),
        ("sensor.grid_import", "not as an individual device"),
        (SUPPLIER, r"There is no supplier:energy_used"),
    ],
)
async def test_what_does_not_fit_is_refused(
    hass: HomeAssistant,
    energy: EnergyManager,
    writes: MagicMock,
    statistic_id: str,
    message: str,
) -> None:
    """Test what does not fit is refused, and none of the list goes on."""
    preferences = before(energy)

    with pytest.raises(ServiceValidationError, match=message):
        await _add(hass, stat_consumption=[SMART_PLUG, statistic_id])

    assert writes.call_count == 0
    assert before(energy) == preferences


@pytest.mark.parametrize(
    ("state", "unit", "attributes", "message"),
    [
        ("unavailable", "kWh", ENERGY, "is unavailable right now"),
        ("3.2", "W", ENERGY, "measures in W, which is not a unit of energy"),
        (
            "3.2",
            "kWh",
            {**ENERGY, "state_class": "measurement"},
            "measurement without a last reset",
        ),
        ("3.2", "kWh", {"device_class": "energy"}, "has state class none"),
    ],
)
async def test_the_dashboards_own_check(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    energy: EnergyManager,
    writes: MagicMock,
    state: str,
    unit: str,
    attributes: dict[str, str],
    message: str,
) -> None:
    """Test what the energy settings would complain about is refused up front."""
    set_sensor(hass, "smart_plug_energy", state, unit, attributes)
    preferences = before(energy)

    with pytest.raises(ServiceValidationError, match=message):
        await _add(hass, stat_consumption=SMART_PLUG)

    assert writes.call_count == 0
    assert before(energy) == preferences


async def test_not_recorded(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a sensor the recorder leaves out is refused."""
    get_instance(hass).entity_filter = lambda entity_id: entity_id != SMART_PLUG

    with pytest.raises(ServiceValidationError, match="recorder's exclude"):
        await _add(hass, stat_consumption=SMART_PLUG)

    assert writes.call_count == 0
    assert _devices(energy) == [FRIDGE]


async def _add_supplier(
    hass: HomeAssistant, unit: str, *, has_sum: bool = True
) -> None:
    """Put the statistics of an energy supplier in, without an entity.

    A running total, or without one: a mean, like a meter that only says
    how much it used in each hour.
    """
    start = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    start -= timedelta(hours=1)
    async_add_external_statistics(
        hass,
        {
            "mean_type": (
                StatisticMeanType.NONE if has_sum else StatisticMeanType.ARITHMETIC
            ),
            "has_sum": has_sum,
            "name": "Energy used",
            "source": "supplier",
            "statistic_id": SUPPLIER,
            "unit_class": None,
            "unit_of_measurement": unit,
        },
        [
            {"start": start, "sum": 1.0, "state": 1.0}
            if has_sum
            else {"start": start, "mean": 1.0, "min": 1.0, "max": 1.0}
        ],
    )
    await async_wait_recording_done(hass)


async def test_statistics_without_a_running_total(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test statistics the energy dashboard cannot draw a total from are refused."""
    await _add_supplier(hass, "kWh", has_sum=False)

    with pytest.raises(ServiceValidationError, match="keep no running total"):
        await _add(hass, stat_consumption=SUPPLIER)

    assert _devices(energy) == [FRIDGE]


async def test_statistics_without_a_sensor_wait_for_the_recorder(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test statistics without a sensor are refused while the recorder is busy.

    Its statistics are all there is to check of one, so a typo would go
    on unchecked. An energy sensor has its state to check, and goes on.
    """
    with patch.object(energy_tools, "async_migration_in_progress", return_value=True):
        with pytest.raises(ServiceValidationError, match="Try again in a moment"):
            await _add(hass, stat_consumption="supplier:typo")

        assert writes.call_count == 0

        await _add(hass, stat_consumption=SMART_PLUG)

    assert _devices(energy) == [FRIDGE, {"stat_consumption": SMART_PLUG}]


async def test_a_sensor_gone_unavailable_while_the_recorder_answered(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a sensor is looked at again, as it is, before it goes on."""
    asked = energy_devices.async_check

    async def _gone_meanwhile(*args: Any, **kwargs: Any) -> Any:
        set_sensor(hass, "smart_plug_energy", "unavailable", "kWh", ENERGY)
        return await asked(*args, **kwargs)

    with (
        patch.object(energy_devices, "async_check", _gone_meanwhile),
        pytest.raises(ServiceValidationError, match="is unavailable right now"),
    ):
        await _add(hass, stat_consumption=SMART_PLUG)

    assert writes.call_count == 0
    assert _devices(energy) == [FRIDGE]


async def test_statistics_without_a_sensor(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test statistics of energy an integration keeps itself go on too."""
    await _add_supplier(hass, "kWh")

    await _add(hass, stat_consumption=SUPPLIER)

    assert _devices(energy)[-1] == {"stat_consumption": SUPPLIER}


async def test_statistics_without_a_sensor_in_another_unit(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test statistics of something other than energy are refused."""
    await _add_supplier(hass, "m³")

    with pytest.raises(ServiceValidationError, match="measures in m³"):
        await _add(hass, stat_consumption=SUPPLIER)

    assert _devices(energy) == [FRIDGE]


async def test_a_device_taken_off_while_the_recorder_answered(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device on the list when asked, gone when written, refuses the call.

    It skipped the checks because it was on the list. Put on again now, it
    would go on unchecked, so nothing goes on, and the removal stays.
    """
    asked = energy_devices.async_check

    async def _removed_meanwhile(*args: Any, **kwargs: Any) -> Any:
        await async_save_energy(energy, {"device_consumption": []})
        return await asked(*args, **kwargs)

    with (
        patch.object(energy_devices, "async_check", _removed_meanwhile),
        pytest.raises(
            ServiceValidationError, match="changed while the devices were checked"
        ),
    ):
        await _add(hass, stat_consumption=["sensor.fridge_energy", SMART_PLUG])

    assert writes.call_count == 1
    assert not _devices(energy)


async def test_counted_twice(hass: HomeAssistant, writes: MagicMock) -> None:
    """Test energy made from a power sensor counted on the dashboard is refused.

    The grid's power sensor is on the dashboard, next to the grid's meter.
    An energy sensor made from it would count that energy again.
    """
    grid_power = hass.states.get("sensor.grid_power")
    assert grid_power is not None
    made = await energy_tools.async_make_integral(hass, grid_power, "Grid energy")
    assert isinstance(made, str)
    writes.reset_mock()

    with pytest.raises(
        ServiceValidationError, match=r"counts the same energy as sensor\.grid_power"
    ):
        await _add(hass, stat_consumption=made)

    assert writes.call_count == 0


async def test_two_energy_sensors_of_one_power_sensor_in_one_call(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test the second energy sensor of the same power sensor is refused.

    The first one goes on with the power sensor along, so that is what the
    second one counts again. Neither goes on: the call is all or nothing.
    """
    power = hass.states.get("sensor.washing_machine_power")
    assert power is not None
    first = await energy_tools.async_make_integral(hass, power, "Washer one")
    assert isinstance(first, str)
    # A second one, made by hand in the helper dialog, the same way.
    second = await energy_tools._async_run_integral_flow(  # noqa: SLF001  # pylint: disable=protected-access
        hass, power, "Washer two"
    )
    assert isinstance(second, str)

    with pytest.raises(
        ServiceValidationError, match=f"{second} counts the same energy as"
    ):
        await _add(hass, stat_consumption=[first, second])

    assert _devices(energy) == [FRIDGE]


@pytest.mark.parametrize(
    ("field", "value"),
    [("name", "Both"), ("stat_rate", "sensor.smart_plug_power")],
)
async def test_a_name_or_power_sensor_is_for_one_device(
    hass: HomeAssistant, energy: EnergyManager, field: str, value: str
) -> None:
    """Test a name or a power sensor for a list of devices is refused."""
    with pytest.raises(ServiceValidationError, match=f"A {field} is for one device"):
        await _add(hass, stat_consumption=[SMART_PLUG, HEAT_PUMP], **{field: value})

    assert _devices(energy) == [FRIDGE]


@pytest.mark.parametrize(
    ("source", "shown"),
    [
        ("sensor.smart_plug_power", "sensor.smart_plug_power"),
        ("sensor.power_in_kwh", None),
        ("sensor.power_without_unit", None),
    ],
)
async def test_only_a_power_sensor_the_settings_page_offers_comes_along(
    hass: HomeAssistant, energy: EnergyManager, source: str, shown: str | None
) -> None:
    """Test the power sensor an energy sensor is made from is checked like a given one.

    Nobody asked for it, so one that does not pass is left off, and the
    device goes on without it.
    """
    set_sensor(hass, "power_in_kwh", "3", "kWh", POWER)
    set_sensor(hass, "power_without_unit", "3", None, POWER)

    with patch.object(energy_devices, "power_sensor_of", return_value=source):
        await _add(hass, stat_consumption=SMART_PLUG)

    expected: dict[str, str] = {"stat_consumption": SMART_PLUG}
    if shown is not None:
        expected["stat_rate"] = shown
    assert _devices(energy) == [FRIDGE, expected]


async def test_no_power_sensor_for_a_made_energy_sensor(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test null in YAML keeps the power sensor of a made energy sensor off."""
    power = hass.states.get("sensor.washing_machine_power")
    assert power is not None
    made = await energy_tools.async_make_integral(hass, power, "Washing machine")
    assert isinstance(made, str)

    await _add(hass, stat_consumption=made, stat_rate=None)

    assert _devices(energy)[-1] == {"stat_consumption": made}


async def test_a_changed_device_keeps_its_place(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test a device on the list that changes stays where it is in the list."""
    await _add(hass, stat_consumption=[SMART_PLUG, HEAT_PUMP])

    await _add(hass, stat_consumption=SMART_PLUG, name="Desk")

    assert _devices(energy) == [
        FRIDGE,
        {"stat_consumption": SMART_PLUG, "name": "Desk"},
        {"stat_consumption": HEAT_PUMP},
    ]


async def test_home_assistant_refuses(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a list Home Assistant's own save would refuse is not written.

    Its save checks the whole list, so a list that was broken before is
    told, rather than written back broken with one more on it.
    """
    broken = [{**FRIDGE, "stat_rate": 5}]
    await async_save_energy(energy, {"device_consumption": broken})  # type: ignore[typeddict-item]
    writes.reset_mock()

    with pytest.raises(
        ServiceValidationError, match="Home Assistant did not take the change"
    ):
        await _add(hass, stat_consumption=SMART_PLUG)

    assert writes.call_count == 0
    assert _devices(energy) == broken


@pytest.mark.parametrize(
    ("stat_rate", "message"),
    [
        ("sensor.nothing_here", r"There is no sensor sensor\.nothing_here"),
        ("sensor.living_room_temperature", "does not measure power"),
        ("sensor.dishwasher_power", r"power sensor of sensor\.fridge_energy already"),
        ("sensor.power_in_kwh", r"measures in kWh, which is not a unit of power"),
        (
            "sensor.power_without_unit",
            r"measures in none, which is not a unit of power",
        ),
    ],
)
async def test_the_power_sensor(
    hass: HomeAssistant, energy: EnergyManager, stat_rate: str, message: str
) -> None:
    """Test a power sensor that is none, not in a unit of power, or taken, is refused.

    The settings page offers a sensor in a unit of power only.
    """
    set_sensor(hass, "power_in_kwh", "3", "kWh", POWER)
    set_sensor(hass, "power_without_unit", "3", None, POWER)
    assert energy.data is not None
    taken = [{**FRIDGE, "stat_rate": "sensor.dishwasher_power"}]
    await async_save_energy(energy, {"device_consumption": taken})  # type: ignore[typeddict-item]

    with pytest.raises(ServiceValidationError, match=message):
        await _add(hass, stat_consumption=SMART_PLUG, stat_rate=stat_rate)

    assert _devices(energy) == taken


async def test_the_upstream_device(hass: HomeAssistant, energy: EnergyManager) -> None:
    """Test a device is only part of a device on the list, never of its own."""
    with pytest.raises(ServiceValidationError, match="Add it first"):
        await _add(hass, stat_consumption=COMPRESSOR, included_in_stat=HEAT_PUMP)

    await _add(hass, stat_consumption=HEAT_PUMP)

    with pytest.raises(ServiceValidationError, match="cannot be part of itself"):
        await _add(
            hass, stat_consumption=[HEAT_PUMP, COMPRESSOR], included_in_stat=HEAT_PUMP
        )

    await _add(hass, stat_consumption=COMPRESSOR, included_in_stat=HEAT_PUMP)
    devices = _devices(energy)

    # The heat pump in its own compressor counts their energy round and round.
    with pytest.raises(
        ServiceValidationError,
        match=rf"{COMPRESSOR} is part of {HEAT_PUMP} already",
    ):
        await _add(hass, stat_consumption=HEAT_PUMP, included_in_stat=COMPRESSOR)

    assert _devices(energy) == devices

    # Null in YAML takes it away again.
    await _add(hass, stat_consumption=COMPRESSOR, included_in_stat=None)

    assert _devices(energy)[-1] == {"stat_consumption": COMPRESSOR}


async def test_a_loop_through_a_device_in_between(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device is never part of one that is part of a device inside it.

    The smart plug in the compressor, the compressor in the heat pump. The
    heat pump in the smart plug closes the loop two devices down.
    """
    await _add(hass, stat_consumption=HEAT_PUMP)
    await _add(hass, stat_consumption=COMPRESSOR, included_in_stat=HEAT_PUMP)
    await _add(hass, stat_consumption=SMART_PLUG, included_in_stat=COMPRESSOR)
    devices = _devices(energy)
    writes.reset_mock()

    with pytest.raises(
        ServiceValidationError, match=rf"{SMART_PLUG} is part of {HEAT_PUMP} already"
    ):
        await _add(hass, stat_consumption=HEAT_PUMP, included_in_stat=SMART_PLUG)

    assert writes.call_count == 0
    assert _devices(energy) == devices


async def test_several_devices_in_one_upstream_device(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test the upstream device goes for every device given, unlike a name."""
    await _add(hass, stat_consumption=HEAT_PUMP)

    await _add(
        hass, stat_consumption=[COMPRESSOR, SMART_PLUG], included_in_stat=HEAT_PUMP
    )

    assert _devices(energy)[-2:] == [
        {"stat_consumption": COMPRESSOR, "included_in_stat": HEAT_PUMP},
        {"stat_consumption": SMART_PLUG, "included_in_stat": HEAT_PUMP},
    ]


async def test_remove_leaves_the_power_sensor_of_another_device(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test removing a device only unhooks the devices that were part of it.

    The old row of the probe counted its energy; the new one shows it as the
    power sensor of the smart plug. That one keeps it.
    """
    await async_save_energy(
        energy,  # type: ignore[typeddict-item]
        {
            "device_consumption": [
                {"stat_consumption": "sensor.probe"},
                {"stat_consumption": SMART_PLUG, "stat_rate": "sensor.probe"},
            ]
        },
    )

    await _remove(hass, stat_consumption="sensor.probe")

    assert _devices(energy) == [
        {"stat_consumption": SMART_PLUG, "stat_rate": "sensor.probe"}
    ]


async def test_remove_a_replaced_device(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device comes off, and everything else stays."""
    await _add(hass, stat_consumption=SMART_PLUG)
    preferences = before(energy)
    writes.reset_mock()

    await _remove(hass, stat_consumption="sensor.fridge_energy")

    assert _devices(energy) == [{"stat_consumption": SMART_PLUG}]
    assert energy.data is not None
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]
    assert writes.call_count == 1
    assert set(writes.call_args.args[0]) == {_WRITTEN}


async def test_remove_one_that_is_not_there_writes_nothing(
    hass: HomeAssistant, energy: EnergyManager, writes: MagicMock
) -> None:
    """Test a device not on the list is no change, and no error."""
    preferences = before(energy)

    await _remove(hass, stat_consumption=[SMART_PLUG, "sensor.grid_import"])

    assert writes.call_count == 0
    assert before(energy) == preferences


async def test_remove_the_upstream_device(
    hass: HomeAssistant, energy: EnergyManager
) -> None:
    """Test the devices that were part of it stay on, and stop saying so.

    What the energy settings do when the device is deleted there.
    """
    await _add(hass, stat_consumption=HEAT_PUMP)
    await _add(hass, stat_consumption=COMPRESSOR, included_in_stat=HEAT_PUMP)

    await _remove(hass, stat_consumption=[HEAT_PUMP, SMART_PLUG])

    assert _devices(energy) == [FRIDGE, {"stat_consumption": COMPRESSOR}]


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("add_device", {"stat_consumption": SMART_PLUG}),
        ("remove_device", {"stat_consumption": "sensor.fridge_energy"}),
    ],
)
async def test_only_an_admin_changes_the_energy_dashboard(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    energy: EnergyManager,
    service: str,
    data: dict[str, Any],
) -> None:
    """Test a change to the energy dashboard of everybody takes an administrator."""
    preferences = before(energy)

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "energy",
            service,
            data,
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )

    assert before(energy) == preferences


async def test_the_tool_adds_a_device_inside_another(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test the assistant tool takes the device it is part of, like the action."""
    await call("spook__add_to_energy", hass_admin_user, entity_id=HEAT_PUMP)

    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id=COMPRESSOR,
        included_in=HEAT_PUMP,
    )

    assert not result.error, result.data
    assert result.data["action"] == "added"
    assert result.data["included_in"] == HEAT_PUMP
    assert _devices(energy)[-1] == {
        "stat_consumption": COMPRESSOR,
        "included_in_stat": HEAT_PUMP,
    }


async def test_the_tool_gives_a_device_on_the_list_a_name(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    writes: MagicMock,
    call: CallTool,
) -> None:
    """Test the tool sets what is asked on a device that is on, once."""
    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id="sensor.fridge_energy",
        name="Kitchen fridge",
    )

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert _devices(energy) == [
        {"stat_consumption": "sensor.fridge_energy", "name": "Kitchen fridge"}
    ]

    again = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id="sensor.fridge_energy",
        name="Kitchen fridge",
    )

    assert again.data["action"] == "already_on_dashboard"
    assert again.data["changed"] is False
    assert writes.call_count == 1


async def test_the_tool_refuses_what_the_action_refuses(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test the tool words a refusal of the shared check, and changes nothing."""
    preferences = before(energy)

    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id=SMART_PLUG,
        included_in=HEAT_PUMP,
    )

    assert result.error
    assert result.data["error"] == (
        f"{HEAT_PUMP} is not on the energy dashboard as an individual device. "
        "Add it first, then the devices that are part of it. Nothing changed on "
        "the energy dashboard."
    )
    assert before(energy) == preferences


async def test_the_tool_asks_the_recorder_once(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test the tool hands its check to the shared code, rather than asking again."""
    with patch.object(
        energy_tools, "get_metadata", wraps=energy_tools.get_metadata
    ) as asked:
        result = await call(
            "spook__add_to_energy", hass_admin_user, entity_id=SMART_PLUG
        )

    assert not result.error, result.data
    assert _devices(energy)[-1] == {"stat_consumption": SMART_PLUG}
    assert asked.call_count == 1


async def test_the_tool_changes_a_device_whose_sensor_is_unavailable(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the tool renames a device on the list, as the action does, sensor or not."""
    hass.states.async_set("sensor.fridge_energy", "unavailable")

    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id="sensor.fridge_energy",
        name="Old fridge",
    )

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert _devices(energy) == [
        {"stat_consumption": "sensor.fridge_energy", "name": "Old fridge"}
    ]


@pytest.mark.parametrize(
    ("included_in", "outcome"),
    [
        (" ", None),
        (f"  {HEAT_PUMP.upper()} ", HEAT_PUMP),
    ],
)
async def test_the_tool_trims_the_upstream_device(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    included_in: str,
    outcome: str | None,
) -> None:
    """Test a blank upstream device is refused, and a padded one is read."""
    await call("spook__add_to_energy", hass_admin_user, entity_id=HEAT_PUMP)

    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id=COMPRESSOR,
        included_in=included_in,
    )

    if outcome is None:
        assert result.error
        assert "'included_in' is empty" in result.data["error"]
        assert _devices(energy)[-1] == {"stat_consumption": HEAT_PUMP}
        return

    assert not result.error, result.data
    assert _devices(energy)[-1] == {
        "stat_consumption": COMPRESSOR,
        "included_in_stat": outcome,
    }


async def test_the_tool_takes_part_of_for_a_device_only(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a source is never part of a device."""
    result = await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id="sensor.solar_production",
        included_in="sensor.fridge_energy",
        **{"as": "solar"},
    )

    assert result.error
    assert "Only an individual device" in result.data["error"]
    assert _devices(energy) == [FRIDGE]


async def test_the_tool_removes_a_device(
    hass_admin_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test the tool takes a device off, and says what stopped being part of it."""
    await call("spook__add_to_energy", hass_admin_user, entity_id=HEAT_PUMP)
    await call(
        "spook__add_to_energy",
        hass_admin_user,
        entity_id=COMPRESSOR,
        included_in=HEAT_PUMP,
    )

    result = await call(
        "spook__remove_energy_device", hass_admin_user, entity_id=HEAT_PUMP
    )

    assert not result.error, result.data
    assert result.data["action"] == "removed"
    assert result.data["no_longer_part_of"] == [COMPRESSOR]
    assert _devices(energy) == [FRIDGE, {"stat_consumption": COMPRESSOR}]


async def test_the_tool_removes_nothing_that_is_not_a_device(
    hass_admin_user: MockUser, writes: MagicMock, call: CallTool
) -> None:
    """Test the grid stays, and the tool says where it is."""
    result = await call(
        "spook__remove_energy_device", hass_admin_user, entity_id="sensor.grid_import"
    )

    assert not result.error
    assert result.data["action"] == "not_on_dashboard"
    assert result.data["changed"] is False
    assert "part of a grid connection" in result.data["note"]
    assert writes.call_count == 0


async def test_the_remove_tool_is_for_administrators(
    hass_read_only_user: MockUser, energy: EnergyManager, call: CallTool
) -> None:
    """Test a user who is not an administrator removes nothing."""
    result = await call(
        "spook__remove_energy_device",
        hass_read_only_user,
        entity_id="sensor.fridge_energy",
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert _devices(energy) == [FRIDGE]

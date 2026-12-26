"""Tests for the spook__energy_setup tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.recorder import get_instance
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

from custom_components.spook.energy_dashboard import planning as energy_planning
from custom_components.spook.energy_dashboard import tools as energy_tools

from custom_components.spook.ectoplasms.energy.tools.energy_setup import MAX_SENSORS
import probatio
import pytest
from tests.ectoplasms.energy.tools.conftest import (
    ENERGY,
    POWER,
    PREFERENCES,
    add_powercalc_energy,
    add_powercalc_power,
    before,
    integral_entries,
    set_sensor,
)
from tests.energy_settings_helpers import async_save_energy, energy_lists, hold_energy

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__energy_setup"


async def _setup(call: CallTool, user: MockUser | None, **args: Any) -> ToolResult:
    """Plan, and carry the plan out with its token, the way a model does.

    A plan that adds nothing has no token: that plan is the answer.
    """
    plan = await call(_NAME, user, **args)
    if plan.error or "confirm" not in plan.data:
        return plan
    return await call(_NAME, user, **args, confirm=plan.data["confirm"])


def _rows(result: ToolResult) -> list[dict[str, Any]]:
    """Return the devices of an answer: how each went, or the plan."""
    return result.data.get("results") or result.data["plan"]


def _made_from(hass: HomeAssistant, power_entity_id: str) -> str:
    """Return the entity ID of the energy sensor made from a power sensor.

    An integral helper names its source in its state.
    """
    (state,) = (
        state
        for state in hass.states.async_all("sensor")
        if state.attributes.get("source") == power_entity_id
    )
    return state.entity_id


async def test_energy_setup(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test each power sensor gets its energy sensor, and goes on as a device.

    Made seconds ago, the energy sensors have no value or statistics yet.
    They go on all the same, the dashboard counts them from when they do,
    and the answer says what the energy settings say meanwhile.
    """
    preferences = before(energy)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", "sensor.dishwasher_power"],
    )

    assert not result.error, result.data
    assert result.data["total"] == 2  # noqa: PLR2004
    assert result.data["energy_sensors_made"] == 2  # noqa: PLR2004
    assert result.data["added"] == 2  # noqa: PLR2004
    assert "fills in over the next hours" in result.data["note"]

    washing_machine = _made_from(hass, "sensor.washing_machine_power")
    dishwasher = _made_from(hass, "sensor.dishwasher_power")
    first, second = _rows(result)
    assert first["power_entity_id"] == "sensor.washing_machine_power"
    assert first["energy_entity_id"] == washing_machine
    assert first["energy_sensor_made"] is True
    assert first["status"] == "added"
    assert any("no value yet" in warning for warning in first["warnings"])
    assert second["energy_entity_id"] == dishwasher

    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == [
        *preferences["device_consumption"],
        {
            "stat_consumption": washing_machine,
            "stat_rate": "sensor.washing_machine_power",
        },
        {"stat_consumption": dishwasher, "stat_rate": "sensor.dishwasher_power"},
    ]
    assert energy_lists(energy)["energy_sources"] == preferences["energy_sources"]


async def test_twice_changes_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test asking again plans nothing, has no token, and says it is done."""
    await _setup(call, hass_admin_user, entity_ids=["sensor.washing_machine_power"])
    preferences = before(energy)

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    assert not result.error
    assert result.data["will_add"] == 0
    assert "confirm" not in result.data
    (row,) = _rows(result)
    assert row["status"] == "already_on_dashboard"
    assert row["energy_sensor_made"] is False
    assert len(integral_entries(hass)) == 1
    assert energy_lists(energy) == preferences


async def test_a_sensor_made_before_is_used(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor with an energy sensor gets that one on the dashboard."""
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = _rows(result)
    assert row["status"] == "added"
    assert row["energy_sensor_made"] is False
    assert row["energy_entity_id"] == made.data["entity_id"]
    assert len(integral_entries(hass)) == 1
    assert energy.data is not None
    assert (
        energy_lists(energy)["device_consumption"][-1]["stat_consumption"]
        == (made.data["entity_id"])
    )


async def test_a_power_sensor_and_its_energy_sensor_go_on_once(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test asking for both names of one energy sensor puts it on once.

    The power sensor stands for the energy sensor made from it. Both would
    put that one on, and the dashboard would count its energy twice.
    """
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )
    preferences = before(energy)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", made.data["entity_id"]],
    )

    first, second = _rows(result)
    assert first["status"] == "added"
    assert second["status"] == "skipped"
    assert "once is enough" in second["reason"]
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == [
        *preferences["device_consumption"],
        {
            "stat_consumption": made.data["entity_id"],
            "stat_rate": "sensor.washing_machine_power",
        },
    ]


async def test_the_settings_of_a_sensor_put_on_once_go_along(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the settings given for the name that went off go to the one that stays.

    Both name one device. Part of the fridge as the energy sensor, it is
    part of the fridge as the power sensor too, or the fridge counts its
    energy a second time.
    """
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )
    preferences = before(energy)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", made.data["entity_id"]],
        settings=[
            {
                "entity_id": made.data["entity_id"],
                "included_in": "sensor.fridge_energy",
                "name": "Washer",
            }
        ],
    )

    assert not result.error, result.data
    first, second = _rows(result)
    assert first["status"] == "added"
    assert first["included_in"] == "sensor.fridge_energy"
    assert first["name"] == "Washer"
    assert second["status"] == "skipped"
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == [
        *preferences["device_consumption"],
        {
            "stat_consumption": made.data["entity_id"],
            "stat_rate": "sensor.washing_machine_power",
            "name": "Washer",
            "included_in_stat": "sensor.fridge_energy",
        },
    ]


async def test_two_answers_for_a_sensor_put_on_once(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test two different settings for the two names of one device take it off."""
    made = await call(
        "spook__create_energy_sensor",
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
    )
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", made.data["entity_id"]],
        settings=[
            {"entity_id": "sensor.washing_machine_power", "name": "Washer"},
            {"entity_id": made.data["entity_id"], "name": "Laundry"},
        ],
    )

    first, _ = result.data["plan"]
    assert first["status"] == "skipped"
    assert "two name settings, Washer and Laundry" in first["reason"]
    assert "confirm" not in result.data
    assert energy_lists(energy) == preferences


async def test_two_names_for_a_device_on_the_dashboard_already(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test two names for a device on the dashboard leave it, and what is part of it.

    It keeps what it has there whatever it is asked, so two answers change
    nothing. Taking it off the plan would take a new device part of it
    along, while it stays right where it is.
    """
    estimate = add_powercalc_energy(hass, "hue_estimate", "Washing machine")
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.fridge_energy", estimate],
        settings=[
            {"entity_id": "sensor.fridge_energy", "name": "Fridge"},
            {"entity_id": "sensor.fridge_energy", "name": "Cooler"},
            {"entity_id": estimate, "included_in": "sensor.fridge_energy"},
        ],
    )

    assert not result.error, result.data
    fridge, hue = result.data["plan"]
    assert fridge["status"] == "already_on_dashboard"
    assert hue["status"] == "will_add"
    assert hue["included_in"] == "sensor.fridge_energy"
    assert energy_lists(energy) == preferences


async def test_a_power_sensor_gone_unavailable_while_making_the_one_before(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a sensor that went unavailable meanwhile fails, and the rest goes on.

    Making a helper takes a while. An unavailable sensor has no unit, so
    there is nothing to make energy from.
    """
    make = energy_planning.async_make_integral

    async def _make_and_lose_the_dishwasher(*args: Any) -> Any:
        made = await make(*args)
        hass.states.async_set("sensor.dishwasher_power", "unavailable")
        return made

    monkeypatch.setattr(
        energy_planning, "async_make_integral", _make_and_lose_the_dishwasher
    )

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", "sensor.dishwasher_power"],
    )

    assert not result.error, result.data
    first, second = _rows(result)
    assert first["status"] == "added"
    assert second["status"] == "failed"
    assert "unavailable right now" in second["reason"]
    assert [entry.options["source"] for entry in integral_entries(hass)] == [
        "sensor.washing_machine_power"
    ]
    assert energy.data is not None
    assert (
        energy_lists(energy)["device_consumption"][-1]["stat_rate"]
        == "sensor.washing_machine_power"
    )


async def test_a_device_it_is_part_of_taken_off_while_making(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test nothing is saved part of a device that left the dashboard meanwhile.

    Home Assistant stores the link all the same, and the washing machine
    would then count on its own. The helper made is said to be made.
    """
    make = energy_planning.async_make_integral

    async def _make_and_take_the_fridge_off(*args: Any) -> Any:
        made = await make(*args)
        await async_save_energy(energy, {"device_consumption": []})
        return made

    monkeypatch.setattr(
        energy_planning, "async_make_integral", _make_and_take_the_fridge_off
    )

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power"],
        settings=[
            {
                "entity_id": "sensor.washing_machine_power",
                "included_in": "sensor.fridge_energy",
            }
        ],
    )

    (row,) = _rows(result)
    assert row["status"] == "failed"
    assert row["energy_sensor_made"] is True
    assert "sensor.fridge_energy is not on the energy dashboard" in row["reason"]
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == []


async def test_says_per_sensor_what_was_not_done(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test what cannot be done is skipped with why, and the rest goes on."""
    preferences = before(energy)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=[
            "sensor.smart_plug_power",
            "sensor.heater_power",
            "sensor.grid_power",
            "sensor.nothing_here",
            "sensor.fridge_energy",
            "sensor.living_room_temperature",
            "sensor.washing_machine_power",
            # Asked twice, done once.
            " Sensor.Washing_Machine_Power ",
        ],
    )

    assert not result.error
    rows = {row["entity_id"]: row for row in _rows(result)}
    assert len(rows) == result.data["total"] == 7  # noqa: PLR2004
    assert {entity_id: row["status"] for entity_id, row in rows.items()} == {
        "sensor.smart_plug_power": "skipped",
        "sensor.heater_power": "skipped",
        "sensor.grid_power": "skipped",
        "sensor.nothing_here": "skipped",
        "sensor.fridge_energy": "already_on_dashboard",
        "sensor.living_room_temperature": "skipped",
        "sensor.washing_machine_power": "added",
    }
    assert "sensor.smart_plug_energy" in rows["sensor.smart_plug_power"]["reason"]
    assert "BTU/h" in rows["sensor.heater_power"]["reason"]
    assert "twice" in rows["sensor.grid_power"]["reason"]
    assert "There is no sensor" in rows["sensor.nothing_here"]["reason"]
    assert "device class none" in rows["sensor.living_room_temperature"]["reason"]

    # Only the washing machine got a sensor, and only it went on.
    assert [entry.options["source"] for entry in integral_entries(hass)] == [
        "sensor.washing_machine_power"
    ]
    assert energy.data is not None
    assert len(energy_lists(energy)["device_consumption"]) == (
        len(preferences["device_consumption"]) + 1
    )


async def test_what_the_dashboard_would_not_take(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an energy sensor the recorder leaves out is made, and not added."""
    get_instance(hass).entity_filter = lambda entity_id: "washing" not in entity_id
    preferences = before(energy)

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = _rows(result)
    assert row["status"] == "skipped"
    assert row["energy_sensor_made"] is True
    assert "recorder's exclude" in row["reason"]
    assert result.data["added"] == 0
    assert "none went on the energy dashboard" in result.data["note"]
    assert energy_lists(energy) == preferences


async def test_home_assistant_refuses(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a save Home Assistant does not take fails every row, saving nothing."""
    broken = copy.deepcopy(PREFERENCES)
    broken["device_consumption"] = [{"name": "No meter"}]
    hold_energy(energy, broken)
    preferences = before(energy)

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = _rows(result)
    assert row["status"] == "failed"
    assert "nothing was saved" in row["reason"]
    assert row["energy_sensor_made"] is True
    assert len(integral_entries(hass)) == 1
    assert energy_lists(energy) == preferences


@pytest.mark.usefixtures("energy")
async def test_at_most_so_many(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the list of power sensors is not endless, nor empty."""
    with pytest.raises(probatio.Invalid):
        await _setup(
            call,
            hass_admin_user,
            entity_ids=[f"sensor.p{index}" for index in range(MAX_SENSORS + 1)],
        )
    with pytest.raises(probatio.Invalid):
        await _setup(call, hass_admin_user, entity_ids=[])


async def test_setup_is_for_administrators(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a user who is not an administrator makes and adds nothing."""
    preferences = before(energy)

    result = await _setup(
        call, hass_read_only_user, entity_ids=["sensor.washing_machine_power"]
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert not integral_entries(hass)
    assert energy_lists(energy) == preferences


async def test_setup_needs_a_user(
    hass: HomeAssistant, energy: EnergyManager, call: CallTool
) -> None:
    """Test a request without a user makes and adds nothing."""
    preferences = before(energy)

    result = await _setup(call, None, entity_ids=["sensor.washing_machine_power"])

    assert result.error
    assert "no user" in result.data["error"]
    assert not integral_entries(hass)
    assert energy_lists(energy) == preferences


@pytest.mark.usefixtures("energy")
async def test_energy_setup_with_two_power_sensors_on_one_device(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test the energy sensor made for one channel does not block the next.

    It joins the device of its power sensor. That is energy made from
    power, not the device measuring its own.
    """
    washer = er.async_get(hass).async_get("sensor.washing_machine_power")
    assert washer is not None
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        "washing_machine_heater_power",
        suggested_object_id="washing_machine_heater_power",
        device_id=washer.device_id,
    )
    set_sensor(hass, "washing_machine_heater_power", "2000", "W", POWER)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=[
            "sensor.washing_machine_power",
            "sensor.washing_machine_heater_power",
        ],
    )

    assert not result.error, result.data
    assert [row["status"] for row in _rows(result)] == ["added", "added"]
    assert len(integral_entries(hass)) == 2  # noqa: PLR2004


async def test_energy_setup_with_an_energy_sensor_counted_already(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an existing energy sensor of a power sensor counted already stays off."""
    grid_power = hass.states.get("sensor.grid_power")
    assert grid_power is not None
    made = await energy_tools.async_make_integral(hass, grid_power, "Grid energy")
    assert isinstance(made, str)
    preferences = before(energy)

    result = await _setup(call, hass_admin_user, entity_ids=["sensor.grid_power"])

    (row,) = _rows(result)
    assert row["status"] == "skipped"
    assert "twice" in row["reason"]
    assert before(energy) == preferences


async def test_energy_setup_uses_the_energy_sensor_on_the_dashboard(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor with two energy sensors keeps the one on the dashboard."""
    washer = hass.states.get("sensor.washing_machine_power")
    assert washer is not None
    first = await energy_tools.async_make_integral(hass, washer, "Washer one")
    # A second one, the way the helper dialog makes it: no tool makes two.
    # pylint: disable-next=protected-access
    second = await energy_tools._async_run_integral_flow(  # noqa: SLF001
        hass, washer, "Washer two"
    )
    assert isinstance(first, str)
    assert isinstance(second, str)
    on_dashboard = max(first, second)
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *energy_lists(energy)["device_consumption"],
                {"stat_consumption": on_dashboard},
            ]
        },
    )
    preferences = before(energy)

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = _rows(result)
    assert row["status"] == "already_on_dashboard"
    assert row["energy_entity_id"] == on_dashboard
    assert before(energy) == preferences


async def test_two_energy_sensors_made_from_one_power_sensor_go_on_once(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test two helpers made from one power sensor are one device, not two.

    Their entity IDs differ, the energy they count does not.
    """
    washer = hass.states.get("sensor.washing_machine_power")
    assert washer is not None
    first = await energy_tools.async_make_integral(hass, washer, "Washer one")
    # pylint: disable-next=protected-access
    second = await energy_tools._async_run_integral_flow(  # noqa: SLF001
        hass, washer, "Washer two"
    )
    assert isinstance(first, str)
    assert isinstance(second, str)
    preferences = before(energy)

    result = await _setup(call, hass_admin_user, entity_ids=[first, second])

    assert not result.error, result.data
    added, skipped = _rows(result)
    assert added["status"] == "added"
    assert skipped["status"] == "skipped"
    assert "count the same energy" in skipped["reason"]
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"] == [
        *preferences["device_consumption"],
        {"stat_consumption": first, "stat_rate": "sensor.washing_machine_power"},
    ]


async def test_energy_setup_leaves_a_helper_of_a_device_that_measures_itself(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a helper made by hand on a device with its own meter stays off.

    In a batch, such a device is left alone, made by hand or not.
    """
    plug = hass.states.get("sensor.smart_plug_power")
    assert plug is not None
    made = await energy_tools.async_make_integral(hass, plug, "Plug energy")
    assert isinstance(made, str)
    preferences = before(energy)

    result = await _setup(call, hass_admin_user, entity_ids=["sensor.smart_plug_power"])

    (row,) = _rows(result)
    assert row["status"] == "skipped"
    assert "sensor.smart_plug_energy" in row["reason"]
    assert before(energy) == preferences


async def test_the_plan_changes_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test without confirm it makes and adds nothing, and shows the plan.

    Per device: the sensor that goes on, measured, integral or estimate, the
    name the dashboard shows, and what it is part of.
    """
    estimate = add_powercalc_energy(hass, "hue_estimate", "Washing machine")
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[
            "sensor.dishwasher_power",
            "sensor.smart_plug_energy",
            estimate,
        ],
        settings=[
            {"entity_id": "sensor.smart_plug_energy", "name": "Desk"},
            {"entity_id": estimate, "included_in": "sensor.fridge_energy"},
        ],
    )

    assert not result.error, result.data
    assert result.data["action"] == "nothing_changed"
    assert result.data["will_add"] == 3  # noqa: PLR2004
    assert result.data["will_make"] == 1
    assert result.data["confirm"]
    dishwasher, plug, hue = result.data["plan"]
    assert dishwasher == {
        "entity_id": "sensor.dishwasher_power",
        "status": "will_add",
        "kind": "integral",
        "power_entity_id": "sensor.dishwasher_power",
        "energy_entity_id": None,
        "energy_sensor_to_make": "Dishwasher energy",
        "energy_sensor_made": False,
        "included_in": None,
        "name": "Dishwasher energy",
    }
    assert plug["kind"] == "measured"
    assert plug["name"] == "Desk"
    assert hue["kind"] == "estimate"
    assert hue["included_in"] == "sensor.fridge_energy"

    assert not integral_entries(hass)
    assert energy_lists(energy) == preferences


async def test_confirm_does_the_plan(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a device part of another one on the same plan gets that one's energy.

    The upstream device is named by its power sensor: its energy sensor is
    only made when the plan is carried out.
    """
    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", "sensor.dishwasher_power"],
        settings=[
            {
                "entity_id": "sensor.dishwasher_power",
                "included_in": "sensor.washing_machine_power",
                "name": "Dishes",
            }
        ],
    )

    assert not result.error, result.data
    assert result.data["action"] == "carried_out"
    assert result.data["added"] == 2  # noqa: PLR2004
    washing_machine = _made_from(hass, "sensor.washing_machine_power")
    dishwasher = _made_from(hass, "sensor.dishwasher_power")
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-2:] == [
        {
            "stat_consumption": washing_machine,
            "stat_rate": "sensor.washing_machine_power",
        },
        {
            "stat_consumption": dishwasher,
            "stat_rate": "sensor.dishwasher_power",
            "name": "Dishes",
            "included_in_stat": washing_machine,
        },
    ]


async def test_confirm_refuses_another_plan(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a token of another plan, or a plan that changed since, does nothing."""
    plan = await call(_NAME, hass_admin_user, entity_ids=["sensor.smart_plug_energy"])
    preferences = before(energy)

    wrong = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.smart_plug_energy"],
        confirm="not-the-token",
    )
    other = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.smart_plug_energy"],
        settings=[{"entity_id": "sensor.smart_plug_energy", "name": "Desk"}],
        confirm=plan.data["confirm"],
    )

    assert wrong.error
    assert "not the plan" in wrong.data["error"]
    assert other.error
    assert energy_lists(energy) == preferences

    # Put on by hand in between: the plan the person saw is no more.
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                *preferences["device_consumption"],
                {"stat_consumption": "sensor.smart_plug_energy"},
            ]
        },
    )
    changed = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.smart_plug_energy"],
        confirm=plan.data["confirm"],
    )

    assert changed.error
    assert "not the plan" in changed.data["error"]


@pytest.mark.parametrize(
    ("included_in", "reason"),
    [
        ("sensor.nothing_here", "not on the energy dashboard as an individual"),
        ("sensor.smart_plug_energy", "part of itself"),
        ("sensor.grid_import", "not on the energy dashboard as an individual"),
    ],
)
async def test_included_in_that_cannot_be(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    included_in: str,
    reason: str,
) -> None:
    """Test a device is only part of a device on the dashboard, or on the plan."""
    preferences = before(energy)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.smart_plug_energy"],
        settings=[
            {"entity_id": "sensor.smart_plug_energy", "included_in": included_in}
        ],
    )

    (row,) = result.data["plan"]
    assert row["status"] == "skipped"
    assert reason in row["reason"]
    assert "confirm" not in result.data
    assert energy_lists(energy) == preferences


@pytest.mark.usefixtures("energy")
async def test_included_in_a_loop(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test two devices that are each part of the other are both refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", "sensor.dishwasher_power"],
        settings=[
            {
                "entity_id": "sensor.washing_machine_power",
                "included_in": "sensor.dishwasher_power",
            },
            {
                "entity_id": "sensor.dishwasher_power",
                "included_in": "sensor.washing_machine_power",
            },
        ],
    )

    assert [row["status"] for row in result.data["plan"]] == ["skipped", "skipped"]
    assert all("part of itself" in row["reason"] for row in result.data["plan"])


async def test_included_in_the_power_sensor_of_a_device_on_the_dashboard(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the power sensor of a device on the dashboard stands for it too.

    Asked for along, it is on the dashboard already. Its power sensor names
    it the same way it would name a device that goes on with the plan.
    """
    await _setup(call, hass_admin_user, entity_ids=["sensor.washing_machine_power"])
    washer = _made_from(hass, "sensor.washing_machine_power")

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power", "sensor.dishwasher_power"],
        settings=[
            {
                "entity_id": "sensor.dishwasher_power",
                "included_in": "sensor.washing_machine_power",
            }
        ],
    )

    assert not result.error, result.data
    listed, added = _rows(result)
    assert listed["status"] == "already_on_dashboard"
    assert added["status"] == "added"
    assert added["included_in"] == washer
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-1]["included_in_stat"] == washer


async def test_included_in_a_device_on_the_dashboard_that_is_unavailable(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a device on the dashboard is there to be part of, even when off the plan.

    The fridge is unavailable now, so asking for it takes it off the plan.
    It stays on the dashboard all the same, the way it does when it is not
    asked for at all.
    """
    set_sensor(hass, "fridge_energy", "unavailable", None)

    result = await _setup(
        call,
        hass_admin_user,
        entity_ids=["sensor.fridge_energy", "sensor.dishwasher_power"],
        settings=[
            {
                "entity_id": "sensor.dishwasher_power",
                "included_in": "sensor.fridge_energy",
            }
        ],
    )

    assert not result.error, result.data
    fridge, dishwasher = _rows(result)
    assert fridge["status"] == "skipped"
    assert dishwasher["status"] == "added"
    assert energy.data is not None
    assert (
        energy_lists(energy)["device_consumption"][-1]["included_in_stat"]
        == "sensor.fridge_energy"
    )


@pytest.mark.usefixtures("energy")
async def test_settings_for_a_sensor_not_asked_for(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test settings for a sensor that is not on the plan are refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=["sensor.washing_machine_power"],
        settings=[{"entity_id": "sensor.dishwasher_power", "name": "Dishes"}],
    )

    assert result.error
    assert "sensor.dishwasher_power" in result.data["error"]


async def test_names_the_dashboard_shows_already(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a default name the dashboard shows already gets the area along.

    Three speakers on the plan, one called like a device on the dashboard:
    each gets its room. Without a room, the plan says so, and asks for a name.
    """
    for object_id, device, area in (
        ("kitchen_speaker_power", "Kitchen speaker", "Kitchen"),
        ("attic_speaker_power", "Attic speaker", "Attic"),
        ("garage_speaker_power", "Garage speaker", None),
    ):
        config_entry = MockConfigEntry(domain="test")
        config_entry.add_to_hass(hass)
        made = dr.async_get(hass).async_get_or_create(
            config_entry_id=config_entry.entry_id,
            identifiers={("test", device)},
            name=device,
        )
        if area is not None:
            dr.async_get(hass).async_update_device(
                made.id, area_id=ar.async_get(hass).async_get_or_create(area).id
            )
        er.async_get(hass).async_get_or_create(
            "sensor",
            "test",
            object_id,
            suggested_object_id=object_id,
            device_id=made.id,
        )
        set_sensor(
            hass, object_id, "5", "W", {**POWER, "friendly_name": "Speaker power"}
        )
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                {"stat_consumption": "sensor.fridge_energy", "name": "Speaker energy"}
            ]
        },
    )

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[
            "sensor.kitchen_speaker_power",
            "sensor.attic_speaker_power",
            "sensor.garage_speaker_power",
        ],
    )

    kitchen, attic, garage = result.data["plan"]
    assert kitchen["name"] == "Speaker energy (Kitchen)"
    assert attic["name"] == "Speaker energy (Attic)"
    assert garage["name"] == "Speaker energy"
    assert any("no area" in warning for warning in garage["warnings"])


def _assert_follows(
    hass: HomeAssistant, gap: dict[str, Any], sensor: str, row: dict[str, Any]
) -> None:
    """Assert setup, asked for a sensor of a device, does what gaps said of it.

    A meter of the device that is not PowerCalc's goes on as asked, with a
    warning naming PowerCalc's pick: it can count what PowerCalc does not.
    """
    entry = er.async_get(hass).async_get(sensor)
    assert entry is not None
    state = hass.states.get(sensor)
    assert state is not None
    powercalc_gap = gap["recommendation"] == "turn_on_powercalc_energy" or (
        er.async_get(hass).async_get(gap["entity_id"]).platform == "powercalc"
    )
    a_meter = state.attributes.get(
        "device_class"
    ) == "energy" and entry.platform not in {"powercalc", "integration"}

    if powercalc_gap and a_meter:
        assert row["status"] == "will_add", (sensor, row)
        assert row["energy_entity_id"] == sensor, (sensor, row)
        assert any("Ask the person" in warning for warning in row["warnings"])
    elif gap["recommendation"] == "add_existing":
        assert row["status"] == "will_add", (sensor, row)
        assert row["energy_entity_id"] == gap["entity_id"], (sensor, row)
        assert (row["kind"] == "estimate") is gap["estimate"]
    elif gap["recommendation"] == "turn_on_powercalc_energy":
        assert row["status"] == "skipped", (sensor, row)
        assert "create energy sensor" in row["reason"], (sensor, row)
    else:
        assert gap["recommendation"] == "create_integral"
        assert row["kind"] == "integral"
        assert row["energy_sensor_to_make"], (sensor, row)


def _rename(hass: HomeAssistant, entity_id: str, name: str) -> None:
    """Give a sensor another friendly name, keeping the rest of its state."""
    state = hass.states.get(entity_id)
    assert state is not None
    hass.states.async_set(
        entity_id, state.state, {**state.attributes, "friendly_name": name}
    )


def _device_named(hass: HomeAssistant, name: str, *, meter: str | None = None) -> None:
    """Put a device of its own in the house, with a meter of its own if given.

    The meter is an energy sensor, by its object ID.
    """
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", name)}, name=name
    )
    if meter is None:
        return
    er.async_get(hass).async_get_or_create(
        "sensor",
        "test",
        meter,
        suggested_object_id=meter,
        config_entry=entry,
        device_id=device.id,
    )
    set_sensor(hass, meter, "2", "kWh", ENERGY)


async def test_powercalc_energy_goes_on_for_a_power_sensor_that_measures(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test PowerCalc's energy goes on, not an integral of the measured power.

    PowerCalc goes first, always: the device is not skipped for it, and no
    integral is made next to it.
    """
    estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")

    plan = await call(
        _NAME, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = plan.data["plan"]
    assert row["status"] == "will_add"
    assert row["kind"] == "estimate"
    assert row["energy_entity_id"] == estimate
    assert row["power_entity_id"] == "sensor.washing_machine_power"
    assert "energy_sensor_to_make" not in row
    assert plan.data["will_make"] == 0
    assert any(estimate in warning for warning in row["warnings"])

    result = await _setup(
        call, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    assert _rows(result)[0]["status"] == "added"
    assert not integral_entries(hass)
    assert energy.data is not None
    assert energy_lists(energy)["device_consumption"][-1] == {
        "stat_consumption": estimate,
        "stat_rate": "sensor.washing_machine_power",
    }


async def test_powercalc_power_and_energy_only(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test PowerCalc's power of a device that measures nothing adds its energy."""
    _device_named(hass, "Lamp")
    estimate = add_powercalc_energy(hass, "lamp_energy", "Lamp", power="lamp_power")

    result = await _setup(call, hass_admin_user, entity_ids=["sensor.lamp_power"])

    (row,) = _rows(result)
    assert row["status"] == "added"
    assert row["kind"] == "estimate"
    assert row["energy_entity_id"] == estimate
    assert not integral_entries(hass)
    assert energy.data is not None
    assert (
        energy_lists(energy)["device_consumption"][-1]["stat_consumption"] == estimate
    )


async def test_powercalc_power_without_its_energy_sensor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test PowerCalc's power alone makes no integral: its energy is turned on."""
    _device_named(hass, "Lamp")
    power = add_powercalc_power(hass, "lamp_power", "Lamp")
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_ids=[power])

    (row,) = result.data["plan"]
    assert row["status"] == "skipped"
    assert "create energy sensor" in row["reason"]
    assert "not an integral helper" in row["reason"]
    assert "confirm" not in result.data
    assert not integral_entries(hass)
    assert energy_lists(energy) == preferences


@pytest.mark.usefixtures("energy")
async def test_a_meter_of_a_device_with_powercalc_goes_on_with_a_warning(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a meter asked for by name goes on, with PowerCalc's pick named.

    Not swapped: the meter can count what PowerCalc does not, like a smart
    plug's meter next to PowerCalc's estimate of the plug's own use.
    """
    estimate = add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")

    result = await call(_NAME, hass_admin_user, entity_ids=["sensor.smart_plug_energy"])

    (row,) = result.data["plan"]
    assert row["status"] == "will_add"
    assert row["kind"] == "measured"
    assert row["energy_entity_id"] == "sensor.smart_plug_energy"
    (warning,) = (warning for warning in row["warnings"] if estimate in warning)
    assert "Ask the person" in warning


@pytest.mark.usefixtures("energy")
async def test_powercalc_counted_power_is_not_counted_again(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor counted on the dashboard brings no PowerCalc energy along.

    The washing machine's power is the power sensor of the fridge there:
    its energy is counted. PowerCalc's energy of it would count it twice.
    """
    add_powercalc_energy(hass, "washer_estimate", "Washing machine")
    await async_save_energy(
        energy,
        {
            "device_consumption": [
                {
                    "stat_consumption": "sensor.fridge_energy",
                    "stat_rate": "sensor.washing_machine_power",
                }
            ]
        },
    )

    result = await call(
        _NAME, hass_admin_user, entity_ids=["sensor.washing_machine_power"]
    )

    (row,) = result.data["plan"]
    assert row["status"] == "skipped"
    assert "counted there" in row["reason"]


@pytest.mark.usefixtures("energy")
async def test_powercalc_that_is_no_estimate_is_not_measured(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's energy from a real power sensor is not called measured."""
    powercalc = add_powercalc_energy(
        hass, "smart_plug_powercalc", "Smart plug", "real_power"
    )

    result = await call(_NAME, hass_admin_user, entity_ids=[powercalc])

    (row,) = result.data["plan"]
    assert row["kind"] == "powercalc"


async def _a_house_with_powercalc(hass: HomeAssistant) -> None:
    """Put PowerCalc in the house every way the energy tools tell apart."""
    add_powercalc_energy(hass, "smart_plug_estimate", "Smart plug")
    add_powercalc_power(hass, "washer_powercalc_power", "Washing machine")
    _device_named(hass, "Kettle", meter="kettle_energy")
    add_powercalc_power(hass, "kettle_powercalc_power", "Kettle")
    _device_named(hass, "Lamp")
    add_powercalc_energy(hass, "lamp_energy", "Lamp", power="lamp_power")

    # By name, the B one comes first, by entity ID the A one.
    _device_named(hass, "Desk")
    add_powercalc_energy(hass, "desk_a_energy", "Desk")
    add_powercalc_energy(hass, "desk_b_energy", "Desk")
    _rename(hass, "sensor.desk_a_energy", "Zz desk")
    _rename(hass, "sensor.desk_b_energy", "Aa desk")

    # The first by name is not recorded, so the dashboard would not take it.
    _device_named(hass, "Porch")
    add_powercalc_energy(hass, "porch_a_energy", "Porch")
    add_powercalc_energy(hass, "porch_b_energy", "Porch")
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.porch_a_energy"
    )

    # An integral of PowerCalc's power, off the dashboard.
    _device_named(hass, "Attic lamp")
    add_powercalc_power(hass, "attic_lamp_power", "Attic lamp")
    attic_state = hass.states.get("sensor.attic_lamp_power")
    assert attic_state is not None
    made = await energy_tools.async_make_integral(hass, attic_state, "Attic energy")
    assert isinstance(made, str)


@pytest.mark.usefixtures("energy")
async def test_gaps_and_setup_agree(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the energy sensor gaps recommends is the one setup puts on.

    Asked with any sensor of the device, setup picks what gaps picked: on a
    house with PowerCalc next to meters, PowerCalc alone, PowerCalc's power
    without its energy, and devices without PowerCalc. With two energy
    sensors of PowerCalc, the same one: by name, and only one the energy
    dashboard takes. An integral of PowerCalc's power does not hide it.
    """
    await _a_house_with_powercalc(hass)

    gaps = await call("spook__energy_gaps", hass_admin_user)
    devices = {row["device"]: row for row in gaps.data["devices"]}
    assert set(devices) >= {
        "Smart plug",
        "Washing machine",
        "Kettle",
        "Lamp",
        "Dishwasher",
        "Desk",
        "Porch",
        "Attic lamp",
    }

    # Every sensor of each device, one plan per sensor.
    entity_registry = er.async_get(hass)
    for device_name, gap in devices.items():
        if device_name is None:
            continue
        entry = entity_registry.async_get(gap["entity_id"])
        assert entry is not None
        sensors = [
            other.entity_id
            for other in er.async_entries_for_device(entity_registry, entry.device_id)
            if (state := hass.states.get(other.entity_id)) is not None
            and state.attributes.get("device_class") in {"power", "energy"}
        ]
        for sensor in sensors:
            plan = await call(_NAME, hass_admin_user, entity_ids=[sensor])
            (row,) = plan.data["plan"]
            _assert_follows(hass, gap, sensor, row)

    assert devices["Desk"]["entity_id"] == "sensor.desk_b_energy"
    assert devices["Porch"]["entity_id"] == "sensor.porch_b_energy"
    assert devices["Attic lamp"]["recommendation"] == "turn_on_powercalc_energy"
    assert devices["Smart plug"]["entity_id"] == "sensor.smart_plug_estimate"
    assert devices["Lamp"]["entity_id"] == "sensor.lamp_energy"
    assert devices["Washing machine"]["recommendation"] == "turn_on_powercalc_energy"
    assert devices["Kettle"]["recommendation"] == "turn_on_powercalc_energy"
    assert devices["Dishwasher"]["recommendation"] == "create_integral"


@pytest.mark.usefixtures("energy")
async def test_powercalc_in_yaml_without_a_device_gets_no_integral(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test PowerCalc's power set up in YAML, on no device, is still PowerCalc's.

    No device and no config entry to group it by: alone, it is found all the
    same. Gaps and setup both say to turn its energy sensor on.
    """
    power = add_powercalc_power(hass, "yaml_powercalc_power", None, None)

    gaps = await call("spook__energy_gaps", hass_admin_user)
    plan = await call(_NAME, hass_admin_user, entity_ids=[power])

    row = {row["entity_id"]: row for row in gaps.data["devices"]}[power]
    assert row["recommendation"] == "turn_on_powercalc_energy"
    (planned,) = plan.data["plan"]
    assert planned["status"] == "skipped"
    assert "create energy sensor" in planned["reason"]
    assert not integral_entries(hass)


@pytest.mark.usefixtures("energy")
async def test_the_integral_helpers_are_read_once_per_plan(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a plan reads the integral helpers once, not once per lookup.

    Each read walks every helper there is, on the event loop.
    """
    add_powercalc_energy(hass, "washer_estimate", "Washing machine")
    reads = 0
    read = energy_tools.integral_helpers

    def _counted(hass: HomeAssistant) -> dict[str, list[str]]:
        nonlocal reads
        reads += 1
        return read(hass)

    for module in (energy_tools, energy_planning):
        monkeypatch.setattr(module, "integral_helpers", _counted)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_ids=[
            "sensor.washing_machine_power",
            "sensor.smart_plug_energy",
            "sensor.dishwasher_power",
        ],
    )

    assert not result.error, result.data
    assert reads == 1


def _utility_meter_of(hass: HomeAssistant, source: str, object_id: str) -> str:
    """Make a utility meter helper of a sensor, on its device, the way the dialog does."""
    entry = MockConfigEntry(domain="utility_meter", options={"source": source})
    entry.add_to_hass(hass)
    source_entry = er.async_get(hass).async_get(source)
    assert source_entry is not None
    meter = er.async_get(hass).async_get_or_create(
        "sensor",
        "utility_meter",
        object_id,
        suggested_object_id=object_id,
        config_entry=entry,
        device_id=source_entry.device_id,
    )
    set_sensor(hass, object_id, "0.4", "kWh", ENERGY)
    return meter.entity_id


@pytest.mark.usefixtures("energy")
async def test_a_utility_meter_of_powercalc_is_powercalc(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a utility meter fed by PowerCalc's energy is PowerCalc's, never measured.

    Asked for by name, PowerCalc's own goes on in its place. Asked for
    with PowerCalc's own, it goes on once: both count the same energy.
    """
    estimate = add_powercalc_energy(hass, "washer_estimate", "Washing machine")
    daily = _utility_meter_of(hass, estimate, "washer_daily")

    alone = await call(_NAME, hass_admin_user, entity_ids=[daily])
    both = await call(_NAME, hass_admin_user, entity_ids=[estimate, daily])

    (row,) = alone.data["plan"]
    assert row["energy_entity_id"] == estimate
    assert row["kind"] == "estimate"
    assert both.data["will_add"] == 1
    assert [row["energy_entity_id"] for row in both.data["plan"]] == [
        estimate,
        estimate,
    ]


@pytest.mark.usefixtures("energy")
async def test_an_integral_of_unavailable_powercalc_power_is_not_measured(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an integral of PowerCalc's power is skipped while PowerCalc is down.

    Not offered as a meter: PowerCalc makes its own energy sensor.
    """
    power = add_powercalc_power(hass, "group_power", None, "group")
    state = hass.states.get(power)
    assert state is not None
    integral = await energy_tools.async_make_integral(hass, state, "Group energy")
    assert isinstance(integral, str)
    hass.states.async_set(power, "unavailable", {})
    set_sensor(hass, integral.removeprefix("sensor."), "3", "kWh", ENERGY)

    result = await call(_NAME, hass_admin_user, entity_ids=[integral])

    (row,) = result.data["plan"]
    assert row["status"] == "skipped"
    assert row["kind"] != "measured"
    assert power in row["reason"]


@pytest.mark.usefixtures("energy")
async def test_a_utility_meter_of_a_powercalc_group_without_a_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a utility meter of a PowerCalc group on no device finds the group.

    Grouped with PowerCalc's entry through its source, so PowerCalc's own
    energy sensor goes on in its place: PowerCalc is not down.
    """
    group = add_powercalc_energy(hass, "group_energy", None, "group")
    daily = _utility_meter_of(hass, group, "group_daily")

    result = await call(_NAME, hass_admin_user, entity_ids=[daily])

    (row,) = result.data["plan"]
    assert row["status"] == "will_add", row
    assert row["energy_entity_id"] == group

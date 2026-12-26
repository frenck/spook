"""Tests for the spook__create_energy_sensor tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.components.integration.sensor import (
    PLATFORM_SCHEMA as INTEGRAL_PLATFORM_SCHEMA,
)
from homeassistant.components.recorder import get_instance
from homeassistant.components.sensor import DATA_COMPONENT as SENSOR_COMPONENT

import pytest
from tests.ectoplasms.energy.tools.conftest import (
    add_powercalc_energy,
    add_powercalc_power,
    before,
    integral_entries,
    set_sensor,
)
from tests.energy_settings_helpers import energy_lists

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.energy.data import EnergyManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.energy.tools.conftest import CallTool

_NAME = "spook__create_energy_sensor"


async def test_create_energy_sensor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor in W gets an energy sensor in kWh, on its device."""
    preferences = before(energy)

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )

    assert not result.error, result.data
    assert result.data["action"] == "made"
    assert result.data["changed"] is True
    assert result.data["name"] == "Washing machine energy"
    entity_id = result.data["entity_id"]
    assert "spook__add_to_energy" in result.data["note"]

    # Made through the helper's own flow, with the settings for the dashboard.
    (entry,) = integral_entries(hass)
    assert entry.title == "Washing machine energy"
    assert entry.options["source"] == "sensor.washing_machine_power"
    assert entry.options["method"] == "left"
    assert entry.options["unit_prefix"] == "k"
    assert entry.options["unit_time"] == "h"
    assert entry.options["round"] == 3  # noqa: PLR2004
    assert entry.options["max_sub_interval"] == {"hours": 0, "minutes": 5, "seconds": 0}

    # The answer says what it chose, the same as the helper holds, and why.
    settings = result.data["settings"]
    for setting in ("method", "unit_prefix", "unit_time", "round", "max_sub_interval"):
        assert settings[setting] == entry.options[setting], setting
        assert settings["why"][setting], setting
    assert "five minutes" in settings["why"]["max_sub_interval"]
    assert "kWh" in settings["why"]["unit_prefix"]

    state = hass.states.get(entity_id)
    assert state is not None
    assert state.attributes["unit_of_measurement"] == "kWh"
    assert state.attributes["device_class"] == "energy"
    assert state.attributes["state_class"] == "total"

    # On the device of the power sensor, where the user looks for it.
    registry_entry = er.async_get(hass).async_get(entity_id)
    assert registry_entry is not None
    assert registry_entry.config_entry_id == entry.entry_id
    device = dr.async_get(hass).async_get(registry_entry.device_id)
    assert device is not None
    assert device.name == "Washing machine"

    # The energy dashboard is not touched.
    assert energy_lists(energy) == preferences


async def test_counts_energy(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    freezer: object,
) -> None:
    """Test the new sensor counts what the power sensor uses, in kWh."""
    _ = energy
    made = await call(_NAME, hass_admin_user, entity_id="sensor.washing_machine_power")

    set_sensor(hass, "washing_machine_power", "1000", "W", {"device_class": "power"})
    freezer.tick(3600)  # type: ignore[attr-defined]
    set_sensor(hass, "washing_machine_power", "0", "W", {"device_class": "power"})
    await hass.async_block_till_done()

    state = hass.states.get(made.data["entity_id"])
    assert state is not None
    assert float(state.state) == pytest.approx(1.0)


async def test_kilowatts_need_no_prefix(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor in kW gives kWh without a prefix."""
    _ = energy
    result = await call(_NAME, hass_admin_user, entity_id="sensor.dishwasher_power")

    assert not result.error, result.data
    assert result.data["settings"]["unit_prefix"] is None
    (entry,) = integral_entries(hass)
    assert "unit_prefix" not in entry.options
    state = hass.states.get(result.data["entity_id"])
    assert state is not None
    assert state.attributes["unit_of_measurement"] == "kWh"


async def test_a_name_can_be_given(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the caller names the new sensor."""
    _ = energy
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="sensor.washing_machine_power",
        name="Laundry",
    )

    assert not result.error, result.data
    assert result.data["name"] == "Laundry"
    assert integral_entries(hass)[0].title == "Laundry"


async def test_twice_makes_one(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test asking again hands back the sensor there is, and makes nothing."""
    _ = energy
    first = await call(_NAME, hass_admin_user, entity_id="sensor.washing_machine_power")
    second = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )

    assert not second.error
    assert second.data["action"] == "already_made"
    assert second.data["changed"] is False
    assert second.data["entity_id"] == first.data["entity_id"]
    assert "not on the energy dashboard yet" in second.data["note"]
    assert len(integral_entries(hass)) == 1


async def test_says_when_the_device_measures_energy_itself(
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a device with an energy sensor of its own is pointed out."""
    _ = energy
    result = await call(_NAME, hass_admin_user, entity_id="sensor.smart_plug_power")

    assert not result.error
    assert result.data["energy_sensors_on_device"] == ["sensor.smart_plug_energy"]
    assert "sensor.smart_plug_energy" in result.data["note"]


async def test_a_power_sensor_of_powercalc_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test no integral of PowerCalc's power: PowerCalc makes its own energy."""
    _ = energy
    power = add_powercalc_power(hass, "washer_powercalc_power", "Washing machine")

    result = await call(_NAME, hass_admin_user, entity_id=power)

    assert result.error
    assert "create energy sensor" in result.data["error"]
    assert "Nothing was made" in result.data["error"]
    assert not integral_entries(hass)


async def test_powercalc_power_with_its_energy_names_that_one(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test PowerCalc's power with its energy sensor is refused, naming it."""
    _ = energy
    estimate = add_powercalc_energy(
        hass, "washer_estimate", "Washing machine", power="washer_powercalc_power"
    )

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washer_powercalc_power"
    )

    assert result.error
    assert estimate in result.data["error"]
    assert "turn" not in result.data["error"].casefold()
    assert "Nothing was made" in result.data["error"]
    assert not integral_entries(hass)


async def test_powercalc_power_names_the_energy_sensor_the_dashboard_takes(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test the refusal names PowerCalc's pick, not one the dashboard would not take."""
    _ = energy
    add_powercalc_energy(
        hass, "washer_a_energy", "Washing machine", power="washer_powercalc_power"
    )
    usable = add_powercalc_energy(hass, "washer_b_energy", "Washing machine")
    get_instance(hass).entity_filter = lambda entity_id: (
        entity_id != "sensor.washer_a_energy"
    )

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washer_powercalc_power"
    )

    assert result.error
    assert usable in result.data["error"]
    assert "sensor.washer_a_energy" not in result.data["error"]
    assert not integral_entries(hass)


@pytest.mark.parametrize(
    ("entity_id", "message"),
    [
        ("not an entity", "is not an entity ID"),
        ("light.kitchen", "is a light entity"),
        ("sensor.nothing_here", "There is no sensor sensor.nothing_here"),
        ("sensor.fridge_energy", "measures energy already"),
        ("sensor.living_room_temperature", "is not a power sensor"),
        ("sensor.heater_power", "measures power in BTU/h"),
        ("sensor.grid_power", "count the same energy twice"),
    ],
)
async def test_refusals(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
    entity_id: str,
    message: str,
) -> None:
    """Test what makes no energy sensor is refused, and nothing is made."""
    preferences = before(energy)

    result = await call(_NAME, hass_admin_user, entity_id=entity_id)

    assert result.error
    assert message in result.data["error"]
    assert not integral_entries(hass)
    assert energy_lists(energy) == preferences


async def test_unavailable_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a power sensor that is unavailable is not guessed at."""
    _ = energy
    hass.states.async_set("sensor.washing_machine_power", "unavailable")

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )

    assert result.error
    assert "unavailable right now" in result.data["error"]
    assert not integral_entries(hass)


async def test_create_is_for_administrators(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test a user who is not an administrator makes nothing."""
    _ = energy
    result = await call(
        _NAME, hass_read_only_user, entity_id="sensor.washing_machine_power"
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert not integral_entries(hass)


async def test_create_needs_a_user(
    hass: HomeAssistant, energy: EnergyManager, call: CallTool
) -> None:
    """Test a request without a user makes nothing."""
    _ = energy
    result = await call(_NAME, None, entity_id="sensor.washing_machine_power")

    assert result.error
    assert "no user" in result.data["error"]
    assert not integral_entries(hass)


@pytest.mark.usefixtures("energy")
async def test_two_requests_at_once_make_one(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test two calls for the same power sensor, close together, make one sensor."""
    results = await asyncio.gather(
        call(_NAME, hass_admin_user, entity_id="sensor.washing_machine_power"),
        call(_NAME, hass_admin_user, entity_id="sensor.washing_machine_power"),
    )

    # The second waited for the first, or came after it: told it was made
    # just now, or that it is there already. Never a second one.
    assert len(integral_entries(hass)) == 1
    answers = sorted(
        "just_now" if result.error else result.data["action"] for result in results
    )
    assert answers in (["just_now", "made"], ["already_made", "made"])
    for result in results:
        if result.error:
            assert "just now" in result.data["error"]


async def test_an_integral_helper_in_yaml_without_a_unique_id(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an integral helper made in YAML counts, also without a unique ID.

    It is not in the entity registry, only running on its platform.
    """
    # The sensor component is up already, so the platform is loaded the way
    # a sensor entry of configuration.yaml loads it.
    await hass.data[SENSOR_COMPONENT].async_setup_platform(
        "integration",
        INTEGRAL_PLATFORM_SCHEMA(
            {
                "platform": "integration",
                "name": "Washer yaml energy",
                "source": "sensor.washing_machine_power",
                "unit_prefix": "k",
                "method": "left",
            }
        ),
    )
    await hass.async_block_till_done()
    assert hass.states.get("sensor.washer_yaml_energy") is not None
    assert er.async_get(hass).async_get("sensor.washer_yaml_energy") is None
    preferences = before(energy)

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )

    assert not result.error, result.data
    assert result.data["action"] == "already_made"
    assert result.data["entity_id"] == "sensor.washer_yaml_energy"
    assert not integral_entries(hass)
    assert before(energy) == preferences


async def test_an_integral_helper_that_has_no_sensor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    energy: EnergyManager,
    call: CallTool,
) -> None:
    """Test an integral helper without its sensor is not made again.

    It may have failed to set up. Asked again, the tool points at it
    rather than making one more.
    """
    _ = energy
    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )
    assert not result.error, result.data
    entity_registry = er.async_get(hass)
    entity_registry.async_remove(result.data["entity_id"])

    result = await call(
        _NAME, hass_admin_user, entity_id="sensor.washing_machine_power"
    )

    assert result.error
    assert "has no sensor" in result.data["error"]
    assert len(integral_entries(hass)) == 1

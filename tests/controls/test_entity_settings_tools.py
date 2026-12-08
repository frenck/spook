"""Tests for the tool that changes the settings of the entity settings dialog."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.components.lock import LockEntity
from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.components.switch import SwitchEntity
from homeassistant.components.weather import WeatherEntity
from homeassistant.const import UnitOfPower, UnitOfTemperature
from homeassistant.helpers import entity_registry as er

from tests.controls.entity_settings_helpers import async_set_up_entities, options
from tests.tool_helpers import SPOOK_CREDIT, async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

TOOL = "spook__update_entity_settings"
POWER = "sensor.solar_power"
FRONT_DOOR = "lock.front_door"
PLUG = "switch.heater"
WEATHER = "weather.garden"
KEYPAD = "4711"


class _SolarPower(SensorEntity):
    """What the panels deliver, in watts."""

    _attr_should_poll = False
    _attr_name = "Solar power"
    _attr_unique_id = "solar_power"
    _attr_device_class = SensorDeviceClass.POWER
    _attr_native_unit_of_measurement = UnitOfPower.WATT
    _attr_native_value = 2400


class _FrontDoor(LockEntity):
    """A lock with a four digit keypad."""

    _attr_should_poll = False
    _attr_name = "Front door"
    _attr_unique_id = "front_door"
    _attr_code_format = r"^\d{4}$"
    _attr_is_locked = True


class _Heater(SwitchEntity):
    """The plug the heater is on."""

    _attr_should_poll = False
    _attr_name = "Heater"
    _attr_unique_id = "heater"
    _attr_is_on = False


class _Garden(WeatherEntity):
    """The weather in the garden."""

    _attr_should_poll = False
    _attr_name = "Garden"
    _attr_unique_id = "garden"
    _attr_condition = "cloudy"
    _attr_native_temperature = 12
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS


@pytest.fixture
async def house(hass: HomeAssistant) -> None:
    """Set up a sensor, a lock and a switch, and Spook's tools."""
    await async_set_up_entities(
        hass,
        {
            "sensor": [_SolarPower()],
            "lock": [_FrontDoor()],
            "switch": [_Heater()],
            "weather": [_Garden()],
        },
    )
    await async_set_up_spook_tools(hass)


@pytest.mark.usefixtures("house")
async def test_each_entity_gets_the_settings_of_its_domain(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test one call sets a unit, a code and a device class, and hides the code."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_ids=[POWER, FRONT_DOOR, PLUG],
        unit_of_measurement="kW",
        default_code=KEYPAD,
        device_class="outlet",
    )

    assert not result.error, result.data
    assert result.data == {
        "changed": [
            {"entity_id": POWER, "settings": ["unit_of_measurement"]},
            {"entity_id": FRONT_DOOR, "settings": ["default_code"]},
            {"entity_id": PLUG, "settings": ["device_class"]},
        ],
        "credit": SPOOK_CREDIT,
    }
    assert KEYPAD not in str(result.data)
    assert options(hass, POWER, "sensor")["unit_of_measurement"] == "kW"
    assert options(hass, FRONT_DOOR, "lock") == {"default_code": KEYPAD}
    entry = er.async_get(hass).async_get(PLUG)
    assert entry is not None
    assert entry.device_class == "outlet"


@pytest.mark.usefixtures("house")
async def test_one_refusal_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a switch that cannot be a garage leaves the sensor alone too."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_ids=[POWER, PLUG],
        unit_of_measurement="kW",
        device_class="garage",
    )

    assert result.error
    assert PLUG in result.data["error"]
    assert "Nothing was changed" in result.data["error"]
    assert "unit_of_measurement" not in options(hass, POWER, "sensor")


@pytest.mark.usefixtures("house")
async def test_a_code_that_does_not_fit_is_never_repeated(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the refusal names the lock, not the code."""
    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_ids=[FRONT_DOOR], default_code="hunter2"
    )

    assert result.error
    assert FRONT_DOOR in result.data["error"]
    assert "hunter2" not in result.data["error"]
    assert result.data["error"].count("Nothing was changed") == 1
    assert result.data["error"].endswith(". Nothing was changed.")
    assert options(hass, FRONT_DOOR, "lock") == {}


@pytest.mark.usefixtures("house")
async def test_a_weather_unit_core_does_not_know_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the tool checks weather units like the action does.

    The tool's schema takes any text. Home Assistant would store a unit it
    does not know and ignore it, and the tool would say it changed.
    """
    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_ids=[WEATHER], temperature_unit="kelvin"
    )

    assert result.error
    assert WEATHER in result.data["error"]
    assert "kelvin" in result.data["error"]
    assert options(hass, WEATHER, "weather") == {}


@pytest.mark.usefixtures("house")
async def test_something_that_is_not_an_entity_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a word without a domain is refused like an unknown entity."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_ids=[POWER, "heater"],
        unit_of_measurement="kW",
    )

    assert result.error
    assert result.data["error"] == "Entity heater not found. Nothing was changed."
    assert "unit_of_measurement" not in options(hass, POWER, "sensor")


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("entity_ids", "settings", "said"),
    [
        # Nothing to change at all.
        ([POWER], {}, "Nothing to change"),
        # A sensor has no device class to pick.
        ([POWER], {"device_class": "outlet"}, "Not one of the settings given"),
        # The plug takes the device class, nobody takes the code.
        ([PLUG], {"device_class": "outlet", "default_code": KEYPAD}, "None of these"),
    ],
)
async def test_settings_that_fit_no_entity_are_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_ids: list[str],
    settings: dict[str, str],
    said: str,
) -> None:
    """Test a setting or entity left over is refused, instead of skipped."""
    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_ids=entity_ids, **settings
    )

    assert result.error
    assert said in result.data["error"]
    entry = er.async_get(hass).async_get(PLUG)
    assert entry is not None
    assert entry.device_class is None


@pytest.mark.usefixtures("house")
async def test_for_administrators_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an administrator changes nothing."""
    result = await async_call_tool(
        hass, TOOL, hass_read_only_user, entity_ids=[POWER], unit_of_measurement="kW"
    )

    assert result.error
    assert "unit_of_measurement" not in options(hass, POWER, "sensor")

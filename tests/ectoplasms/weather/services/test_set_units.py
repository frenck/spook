"""Tests for the weather set_units service."""
# pylint: disable=redefined-outer-name

from __future__ import annotations

import re
from typing import TYPE_CHECKING

import pytest
import voluptuous as vol

from homeassistant.components.weather import DOMAIN, WeatherEntity
from homeassistant.const import UnitOfPressure, UnitOfSpeed, UnitOfTemperature
from homeassistant.exceptions import HomeAssistantError, Unauthorized

from custom_components.spook.ectoplasms.weather.services import set_units
from tests.controls.entity_settings_helpers import (
    async_call,
    async_set_up_entities,
    options,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from pytest_homeassistant.common import MockUser

pytestmark = pytest.mark.usefixtures("spook_translations")

HOME = "weather.home"
ACTION = "weather.set_units"


class _Weather(WeatherEntity):
    """The weather at home, in metric."""

    _attr_should_poll = False
    _attr_name = "Home"
    _attr_unique_id = "home"
    _attr_condition = "sunny"
    _attr_native_temperature = 20
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_native_pressure = 1013
    _attr_native_pressure_unit = UnitOfPressure.HPA
    _attr_native_wind_speed = 16
    _attr_native_wind_speed_unit = UnitOfSpeed.KILOMETERS_PER_HOUR


@pytest.fixture
async def weather(hass: HomeAssistant) -> None:
    """Set up the weather at home, and the action."""
    await async_set_up_entities(hass, {DOMAIN: [_Weather()]})
    set_units.SpookService(hass).async_register()


def _state(hass: HomeAssistant) -> State:
    """Return the state of the weather at home."""
    state = hass.states.get(HOME)
    assert state is not None
    return state


@pytest.mark.usefixtures("weather")
async def test_mph_and_inches_of_mercury(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the units land in the options and the state is converted."""
    await async_call(
        hass,
        hass_admin_user,
        ACTION,
        {"entity_id": HOME, "wind_speed_unit": "mph", "pressure_unit": "inHg"},
    )

    assert options(hass, HOME, DOMAIN) == {
        "wind_speed_unit": "mph",
        "pressure_unit": "inHg",
    }
    attributes = _state(hass).attributes
    assert attributes["wind_speed_unit"] == "mph"
    assert attributes["pressure_unit"] == "inHg"
    assert attributes["wind_speed"] == pytest.approx(9.94, abs=0.01)
    # Left out, so left alone.
    assert attributes["temperature_unit"] == "°C"


@pytest.mark.usefixtures("weather")
async def test_units_set_earlier_stay(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a second call merges with the first, rather than replacing it."""
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": HOME, "temperature_unit": "°F"}
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": HOME, "pressure_unit": "inHg"}
    )

    assert options(hass, HOME, DOMAIN) == {
        "temperature_unit": "°F",
        "pressure_unit": "inHg",
    }


@pytest.mark.usefixtures("weather")
async def test_null_takes_one_unit_away(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test null clears that one unit, and keeps the others."""
    await async_call(
        hass,
        hass_admin_user,
        ACTION,
        {"entity_id": HOME, "temperature_unit": "°F", "pressure_unit": "inHg"},
    )
    await async_call(
        hass, hass_admin_user, ACTION, {"entity_id": HOME, "temperature_unit": None}
    )

    assert options(hass, HOME, DOMAIN) == {"pressure_unit": "inHg"}
    assert _state(hass).attributes["temperature_unit"] == "°C"


@pytest.mark.usefixtures("weather")
async def test_a_unit_core_does_not_take_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a wind speed in a unit Home Assistant does not take is refused."""
    with pytest.raises(vol.Invalid):
        await async_call(
            hass, hass_admin_user, ACTION, {"entity_id": HOME, "wind_speed_unit": "°F"}
        )

    assert options(hass, HOME, DOMAIN) == {}


@pytest.mark.usefixtures("weather")
async def test_no_unit_at_all_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a call without a single unit says so, instead of doing nothing."""
    with pytest.raises(HomeAssistantError, match="at least one unit"):
        await async_call(hass, hass_admin_user, ACTION, {"entity_id": HOME})


@pytest.mark.usefixtures("weather")
async def test_for_admins_only(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an admin cannot change it."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass,
            hass_read_only_user,
            ACTION,
            {"entity_id": HOME, "temperature_unit": "°F"},
        )

    assert options(hass, HOME, DOMAIN) == {}


@pytest.mark.usefixtures("weather")
async def test_an_unknown_weather_entity_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an unknown weather entity leaves the known one alone."""
    with pytest.raises(HomeAssistantError, match=re.escape("weather.nope")):
        await async_call(
            hass,
            hass_admin_user,
            ACTION,
            {"entity_id": [HOME, "weather.nope"], "temperature_unit": "°F"},
        )

    assert options(hass, HOME, DOMAIN) == {}

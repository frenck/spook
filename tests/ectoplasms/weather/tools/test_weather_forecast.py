"""Tests for the spook__weather_forecast tool.

On real weather entities, see `weather_helpers.py`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import UnitOfSpeed, UnitOfTemperature
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.llm_tools import base as llm_tools
import pytest

from ..weather_helpers import (
    CABIN,
    DRY,
    HOME,
    RAIN,
    Weather,
    async_set_up_weather,
    hourly,
    units_change_while_asked,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

pytestmark = pytest.mark.freeze_time("2026-06-17 08:00:00+00:00")

_NAME = "spook__weather_forecast"
WARM = {**DRY, "native_temperature": 20, "native_wind_speed": 18}


@pytest.fixture
async def weather(hass: HomeAssistant) -> dict[str, Weather]:
    """Set up the weather at home and at the cabin, in Amsterdam, and the tools."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    start = dt_util.utcnow()
    home = Weather(
        "Home", forecasts={"hourly": hourly(start, *[WARM] * 3, RAIN, *[WARM] * 30)}
    )
    cabin = Weather(
        "Cabin",
        forecasts={"hourly": hourly(start, *[WARM] * 30)},
        temperature_unit=UnitOfTemperature.FAHRENHEIT,
        wind_speed_unit=UnitOfSpeed.MILES_PER_HOUR,
    )
    await async_set_up_weather(hass, home, cabin)
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)
    return {HOME: home, CABIN: cabin}


async def _call(
    hass: HomeAssistant, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call the tool the way a conversation agent does."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _NAME
    )
    return await tool.async_call(
        hass,
        ToolInput(tool_name=_NAME, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


@pytest.mark.usefixtures("weather")
async def test_slot_by_slot(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test each slot comes with its start, end and what it says."""
    result = await _call(
        hass, hass_admin_user, entity_ids=[HOME], in_the_next="04:00:00"
    )

    assert not result.error
    assert result.data["window_start"] == "2026-06-17T10:00:00+02:00"
    assert result.data["window_end"] == "2026-06-17T14:00:00+02:00"
    home = result.data["entities"][HOME]
    assert home["forecast_type"] == "hourly"
    assert home["covers_the_whole_window"] is True
    assert home["units"] == {
        "temperature": "°C",
        "wind_speed": "km/h",
        "precipitation": "mm",
        "pressure": "hPa",
    }
    assert [slot["condition"] for slot in home["slots"]] == [
        "sunny",
        "sunny",
        "sunny",
        "rainy",
    ]
    assert home["slots"][3] == {
        "start": "2026-06-17T13:00:00+02:00",
        "end": "2026-06-17T14:00:00+02:00",
        "condition": "rainy",
        "precipitation": 1.2,
        "precipitation_probability": 80,
    }


@pytest.mark.usefixtures("weather")
async def test_in_the_units_of_the_weather_entity(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test numbers come in the units the weather entity shows, and say which.

    The cabin's service talks Fahrenheit and miles per hour, Home Assistant
    shows it the metric way, and so does the tool.
    """
    result = await _call(hass, hass_admin_user, entity_ids=[CABIN], period="today")

    cabin = result.data["entities"][CABIN]
    assert cabin["units"]["temperature"] == "°C"
    assert cabin["units"]["wind_speed"] == "km/h"
    assert cabin["slots"][0]["temperature"] == -6.7  # noqa: PLR2004
    assert cabin["slots"][0]["wind_speed"] == 28.97  # noqa: PLR2004


async def test_units_that_change_while_asked(
    hass: HomeAssistant, hass_admin_user: MockUser, weather: dict[str, Weather]
) -> None:
    """Test the units said are the ones the forecast came back in."""
    units_change_while_asked(hass, weather[HOME], UnitOfTemperature.FAHRENHEIT)

    result = await _call(hass, hass_admin_user, entity_ids=[HOME], period="today")

    home = result.data["entities"][HOME]
    assert home["units"]["temperature"] == UnitOfTemperature.FAHRENHEIT
    assert home["slots"][0]["temperature"] == 68.0  # noqa: PLR2004


@pytest.mark.usefixtures("weather")
async def test_every_weather_entity_for_the_day_ahead(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test without entities or a window, every weather entity for 24 hours."""
    result = await _call(hass, hass_admin_user)

    assert set(result.data["entities"]) == {HOME, CABIN}
    assert result.data["window_end"] == "2026-06-18T10:00:00+02:00"
    assert len(result.data["entities"][HOME]["slots"]) == 24  # noqa: PLR2004


@pytest.mark.usefixtures("weather")
async def test_past_the_forecast(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a window past the forecast says the forecast does not cover it."""
    result = await _call(
        hass, hass_admin_user, entity_ids=[HOME], in_the_next="72:00:00"
    )

    assert result.data["entities"][HOME]["covers_the_whole_window"] is False


async def test_a_failing_weather_entity(
    hass: HomeAssistant, hass_admin_user: MockUser, weather: dict[str, Weather]
) -> None:
    """Test one weather entity that fails leaves the other answering."""
    weather[CABIN].fails = True

    result = await _call(hass, hass_admin_user)

    assert result.data["entities"][HOME]["slots"]
    assert result.data["entities"][CABIN] == {
        "error": f"{CABIN} could not give its forecast: The weather service is down"
    }


@pytest.mark.usefixtures("weather")
@pytest.mark.parametrize(
    ("tool_args", "message"),
    [
        ({"entity_ids": ["sensor.outside"]}, "is not a weather entity"),
        ({"in_the_next": "soon"}, "is not a time to look ahead"),
        ({"in_the_next": "01:00:00", "period": "today"}, "Give one window"),
    ],
)
async def test_what_is_wrong_is_said(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    tool_args: dict[str, Any],
    message: str,
) -> None:
    """Test a model hears what is wrong with what it asked."""
    result = await _call(hass, hass_admin_user, **tool_args)

    assert result.error
    assert message in result.data["error"]


@pytest.mark.usefixtures("weather")
async def test_only_for_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator is refused, like every tool."""
    result = await _call(hass, hass_read_only_user)

    assert result.error


@pytest.mark.usefixtures("weather")
async def test_without_a_user(hass: HomeAssistant) -> None:
    """Test the forecast tells nothing about people, so it answers without a user."""
    result = await _call(hass, None, entity_ids=[HOME])

    assert not result.error
    assert result.data["entities"][HOME]["slots"]

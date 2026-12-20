"""Tests for the forecast of a weather entity, kept in memory.

A real weather entity, see `weather_helpers.py`, so the subscription and the
unit conversion are Home Assistant's own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.components.weather import WeatherEntityFeature
from homeassistant.const import UnitOfTemperature
from homeassistant.util import dt as dt_util

from custom_components.spook.ectoplasms.weather.forecast import ForecastNotKnownError
from custom_components.spook.ectoplasms.weather.forecast_cache import (
    DATA_FORECASTS,
    async_use_forecast,
)
import pytest

from .weather_helpers import DRY, HOME, RAIN, Weather, async_set_up_weather, hourly

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.freeze_time("2026-06-17 08:00:00+00:00")


def _home(**kwargs: object) -> Weather:
    """Return the weather at home, with an hourly forecast of dry, then rain."""
    kwargs.setdefault("forecasts", {"hourly": hourly(dt_util.utcnow(), DRY, RAIN)})
    return Weather("Home", **kwargs)  # type: ignore[arg-type]


def _reason(err: pytest.ExceptionInfo[ForecastNotKnownError]) -> str:
    return str(err.value.translation_key)


async def test_the_first_forecast_is_asked_for(hass: HomeAssistant) -> None:
    """Test subscribing does not fetch, so the first forecast is asked for once."""
    weather = _home()
    await async_set_up_weather(hass, weather)

    entry, release = async_use_forecast(hass, HOME)
    await entry.async_wait_for_first()

    forecast = entry.async_forecast()
    assert forecast.forecast_type == "hourly"
    assert [slot.values["condition"] for slot in forecast.slots] == ["sunny", "rainy"]
    assert forecast.units["temperature_unit"] == UnitOfTemperature.CELSIUS
    assert weather.asked == {"hourly": 1}
    release()


async def test_shared_and_let_go(hass: HomeAssistant) -> None:
    """Test two users share one forecast, let go with the last of them."""
    weather = _home()
    await async_set_up_weather(hass, weather)

    first, release_first = async_use_forecast(hass, HOME)
    second, release_second = async_use_forecast(hass, HOME)
    assert first is second
    assert weather.asked == {"hourly": 1}

    release_first()
    assert HOME in hass.data[DATA_FORECASTS]

    release_second()
    assert DATA_FORECASTS not in hass.data
    # Nobody subscribed any more.
    assert weather._forecast_listeners["hourly"] == []  # noqa: SLF001  # pylint: disable=protected-access


@pytest.mark.parametrize(
    ("features", "expected"),
    [
        (
            WeatherEntityFeature.FORECAST_DAILY | WeatherEntityFeature.FORECAST_HOURLY,
            "hourly",
        ),
        (
            WeatherEntityFeature.FORECAST_DAILY
            | WeatherEntityFeature.FORECAST_TWICE_DAILY,
            "twice_daily",
        ),
        (WeatherEntityFeature.FORECAST_DAILY, "daily"),
    ],
)
async def test_the_finest_forecast(
    hass: HomeAssistant, features: WeatherEntityFeature, expected: str
) -> None:
    """Test hourly is taken when there, then twice daily, then daily."""
    start = dt_util.utcnow()
    every_type = {
        "hourly": hourly(start, DRY),
        "twice_daily": hourly(start, {**DRY, "is_daytime": True}),
        "daily": hourly(start, DRY),
    }
    weather = _home(features=features, forecasts=every_type)
    await async_set_up_weather(hass, weather)

    entry, release = async_use_forecast(hass, HOME)

    assert entry.async_forecast().forecast_type == expected
    assert weather.asked == {expected: 1}
    release()


async def test_a_push_comes_in(hass: HomeAssistant) -> None:
    """Test a pushed forecast replaces the one in memory, and is told."""
    weather = _home()
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)
    heard: list[None] = []
    stop = entry.async_listen(lambda: heard.append(None))

    weather.forecasts["hourly"] = hourly(dt_util.utcnow(), RAIN, RAIN)
    await weather.async_push()

    assert [slot.values["condition"] for slot in entry.async_forecast().slots] == [
        "rainy",
        "rainy",
    ]
    assert len(heard) == 1

    # The same forecast again is nothing new.
    await weather.async_push()
    assert len(heard) == 1
    stop()
    release()


async def test_the_units_of_the_state(hass: HomeAssistant) -> None:
    """Test a forecast in °F comes in the unit the entity shows, asked or pushed."""
    start = dt_util.utcnow()
    weather = _home(
        forecasts={"hourly": hourly(start, {"native_temperature": 50})},
        temperature_unit=UnitOfTemperature.FAHRENHEIT,
    )
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)

    assert entry.async_forecast().slots[0].values["temperature"] == 10.0  # noqa: PLR2004
    assert entry.async_forecast().units["temperature_unit"] == "°C"

    weather.forecasts["hourly"] = hourly(start, {"native_temperature": 59})
    await weather.async_push()
    assert entry.async_forecast().slots[0].values["temperature"] == 15.0  # noqa: PLR2004
    release()


async def test_a_platform_that_never_pushes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a state change asks again once the forecast is half an hour old."""
    weather = _home()
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)
    assert weather.asked["hourly"] == 1

    freezer.tick(timedelta(minutes=29))
    weather.change("cloudy")
    await hass.async_block_till_done()
    assert weather.asked["hourly"] == 1

    freezer.tick(timedelta(minutes=1))
    weather.forecasts["hourly"] = hourly(dt_util.utcnow(), RAIN)
    weather.change("rainy")
    await hass.async_block_till_done()
    assert weather.asked["hourly"] == 2  # noqa: PLR2004
    assert entry.async_forecast().slots[0].values["condition"] == "rainy"

    # Asked just now: the next state change waits its half hour again.
    weather.change("pouring")
    await hass.async_block_till_done()
    assert weather.asked["hourly"] == 2  # noqa: PLR2004
    release()


async def test_pushes_keep_it_fresh(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a platform that pushes is never asked again on a state change."""
    weather = _home()
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)

    freezer.tick(timedelta(minutes=20))
    await weather.async_push()
    freezer.tick(timedelta(minutes=20))
    weather.change("cloudy")
    await hass.async_block_till_done()

    # Once for the first forecast, once for the push.
    assert weather.asked["hourly"] == 2  # noqa: PLR2004
    assert entry.async_forecast()
    release()


async def test_the_entity_comes_later(hass: HomeAssistant) -> None:
    """Test a weather entity set up after the forecast is asked for."""
    entry, release = async_use_forecast(hass, HOME)

    with pytest.raises(ForecastNotKnownError) as err:
        entry.async_forecast()
    assert _reason(err) == "forecast_no_entity"

    weather = _home()
    await async_set_up_weather(hass, weather)
    await hass.async_block_till_done()

    assert entry.async_forecast().forecast_type == "hourly"
    assert weather.asked == {"hourly": 1}
    release()


async def test_no_forecast_at_all(hass: HomeAssistant) -> None:
    """Test a weather entity without a forecast says so."""
    await async_set_up_weather(hass, _home(features=0))
    entry, release = async_use_forecast(hass, HOME)

    with pytest.raises(ForecastNotKnownError) as err:
        entry.async_forecast()

    assert _reason(err) == "forecast_not_supported"
    release()


async def test_no_forecast_given(hass: HomeAssistant) -> None:
    """Test a weather entity that gives nothing, and later something."""
    weather = _home(forecasts={"hourly": None})
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)

    with pytest.raises(ForecastNotKnownError) as err:
        entry.async_forecast()
    assert _reason(err) == "forecast_none"

    weather.forecasts["hourly"] = hourly(dt_util.utcnow(), DRY)
    await weather.async_push()
    assert entry.async_forecast().slots

    # Pushing nothing again takes it away: it is not the forecast any more.
    weather.forecasts["hourly"] = None
    await weather.async_push()
    with pytest.raises(ForecastNotKnownError):
        entry.async_forecast()
    release()


async def test_a_failing_platform(hass: HomeAssistant) -> None:
    """Test a weather service that fails leaves the forecast not known, nothing more."""
    weather = _home()
    weather.fails = True
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)
    await entry.async_wait_for_first()

    with pytest.raises(ForecastNotKnownError) as err:
        entry.async_forecast()

    assert _reason(err) == "forecast_none"
    release()

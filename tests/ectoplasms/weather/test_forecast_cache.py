"""Tests for the forecast of a weather entity, kept in memory.

A real weather entity, see `weather_helpers.py`, so the subscription and the
unit conversion are Home Assistant's own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.weather import WeatherEntityFeature
from homeassistant.const import UnitOfTemperature
from homeassistant.helpers import entity_registry as er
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


class _SlowWeather(Weather):
    """A weather service that answers an ask only once the test lets it.

    It answers with what it said when it was asked, so a slow answer is an
    old one. Pushes are not held up once `holding` is off.
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Initialize the slow weather service."""
        super().__init__(*args, **kwargs)
        self.holding = True
        self.gate = asyncio.Event()

    async def _async_forecast(self, forecast_type: str) -> list[Any] | None:
        said = await super()._async_forecast(forecast_type)
        if self.holding:
            await self.gate.wait()
        return said


def _replace(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    old: Weather,
    replacement: Weather,
) -> None:
    """Put a new entity object in the place of the old one, like a reload does.

    The new one is found from the next state change of the entity on.
    """
    replacement.hass = hass
    replacement.entity_id = HOME
    monkeypatch.setattr(
        "custom_components.spook.ectoplasms.weather.forecast_cache.weather_entity",
        lambda _hass, _entity_id: replacement,
    )
    old.change("cloudy")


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
    assert not weather._forecast_listeners["hourly"]  # noqa: SLF001  # pylint: disable=protected-access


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


async def test_a_push_while_asking(hass: HomeAssistant) -> None:
    """Test an answer to an ask that comes after a push does not undo the push."""
    weather = _SlowWeather(
        "Home", forecasts={"hourly": hourly(dt_util.utcnow(), DRY, RAIN)}
    )
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)

    weather.holding = False
    weather.forecasts["hourly"] = hourly(dt_util.utcnow(), RAIN, RAIN)
    await weather.async_push()
    weather.gate.set()
    await hass.async_block_till_done()

    assert [slot.values["condition"] for slot in entry.async_forecast().slots] == [
        "rainy",
        "rainy",
    ]
    release()


async def test_a_new_entity_object_while_asking(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a reload while the old entity object is still asked asks the new one."""
    old = _SlowWeather("Home", forecasts={"hourly": hourly(dt_util.utcnow(), DRY)})
    await async_set_up_weather(hass, old)
    entry, release = async_use_forecast(hass, HOME)

    new = _home(forecasts={"hourly": hourly(dt_util.utcnow(), RAIN)})
    _replace(hass, monkeypatch, old, new)
    await hass.async_block_till_done()
    old.gate.set()
    await hass.async_block_till_done()

    assert new.asked == {"hourly": 1}
    assert entry.async_forecast().slots[0].values["condition"] == "rainy"
    release()


async def test_a_new_entity_object_with_another_forecast(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the slots of an hourly forecast do not pass for a daily one."""
    old = _home()
    await async_set_up_weather(hass, old)
    entry, release = async_use_forecast(hass, HOME)
    assert entry.async_forecast().forecast_type == "hourly"

    new = _SlowWeather(
        "Home",
        features=WeatherEntityFeature.FORECAST_DAILY,
        forecasts={"daily": hourly(dt_util.utcnow(), RAIN)},
    )
    _replace(hass, monkeypatch, old, new)
    await hass.async_block_till_done()

    with pytest.raises(ForecastNotKnownError) as err:
        entry.async_forecast()
    assert _reason(err) == "forecast_none"

    new.gate.set()
    await hass.async_block_till_done()
    assert entry.async_forecast().forecast_type == "daily"
    release()


async def test_other_units_in_the_settings(hass: HomeAssistant) -> None:
    """Test a change of units asks again, and the units go with the forecast."""
    weather = _home(
        forecasts={"hourly": hourly(dt_util.utcnow(), {"native_temperature": 10})}
    )
    await async_set_up_weather(hass, weather)
    entry, release = async_use_forecast(hass, HOME)
    assert entry.async_forecast().units["temperature_unit"] == "°C"

    er.async_get(hass).async_update_entity_options(
        HOME, "weather", {"temperature_unit": UnitOfTemperature.FAHRENHEIT}
    )
    await hass.async_block_till_done()

    forecast = entry.async_forecast()
    assert forecast.units["temperature_unit"] == UnitOfTemperature.FAHRENHEIT
    assert forecast.slots[0].values["temperature"] == 50.0  # noqa: PLR2004
    assert weather.asked["hourly"] == 2  # noqa: PLR2004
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

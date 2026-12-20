"""Weather entities with a forecast, set up the way an integration does.

A real `WeatherEntity`, so the forecast goes through Home Assistant's own
unit conversion and subscription, the way a weather integration's does. The
test decides what the forecast says, whether the entity pushes it, and
counts how often it was asked.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.weather import (
    DOMAIN as WEATHER_DOMAIN,
    WeatherEntity,
    WeatherEntityFeature,
)
from homeassistant.const import UnitOfLength, UnitOfSpeed, UnitOfTemperature
from homeassistant.helpers import entity_registry as er

from tests.controls.entity_settings_helpers import async_set_up_entities

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from homeassistant.core import HomeAssistant

HOME = "weather.home"
CABIN = "weather.cabin"

EVERY_FORECAST = (
    WeatherEntityFeature.FORECAST_HOURLY
    | WeatherEntityFeature.FORECAST_TWICE_DAILY
    | WeatherEntityFeature.FORECAST_DAILY
)


class Weather(WeatherEntity):  # pylint: disable=too-many-instance-attributes
    """A weather service, in metric unless told otherwise.

    Its forecast is whatever the test puts in `forecasts`, by type, in the
    native units the entity says it has. `asked` counts the asks per type.
    `while_asked` runs while it is asked, for what happens meanwhile.
    """

    _attr_should_poll = False
    _attr_condition = "sunny"
    _attr_native_temperature = 20
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_native_wind_speed_unit = UnitOfSpeed.KILOMETERS_PER_HOUR
    _attr_native_precipitation_unit = UnitOfLength.MILLIMETERS

    def __init__(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        name: str,
        *,
        features: WeatherEntityFeature | int = EVERY_FORECAST,
        forecasts: dict[str, list[dict[str, Any]] | None] | None = None,
        temperature_unit: str = UnitOfTemperature.CELSIUS,
        wind_speed_unit: str = UnitOfSpeed.KILOMETERS_PER_HOUR,
        precipitation_unit: str = UnitOfLength.MILLIMETERS,
    ) -> None:
        """Initialize the weather service."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = WeatherEntityFeature(features)
        self._attr_native_temperature_unit = temperature_unit
        self._attr_native_wind_speed_unit = wind_speed_unit
        self._attr_native_precipitation_unit = precipitation_unit
        self.forecasts: dict[str, list[dict[str, Any]] | None] = forecasts or {}
        self.asked: Counter[str] = Counter()
        self.fails = False
        self.while_asked: Callable[[], Awaitable[None]] | None = None

    async def _async_forecast(self, forecast_type: str) -> list[Any] | None:
        """Return the forecast of a type, as the test set it."""
        self.asked[forecast_type] += 1
        if self.while_asked is not None:
            await self.while_asked()
        if self.fails:
            message = "The weather service is down"
            raise ConnectionError(message)
        forecast = self.forecasts.get(forecast_type)
        return None if forecast is None else [dict(entry) for entry in forecast]

    async def async_forecast_hourly(self) -> list[Any] | None:
        """Return the hourly forecast."""
        return await self._async_forecast("hourly")

    async def async_forecast_twice_daily(self) -> list[Any] | None:
        """Return the twice daily forecast."""
        return await self._async_forecast("twice_daily")

    async def async_forecast_daily(self) -> list[Any] | None:
        """Return the daily forecast."""
        return await self._async_forecast("daily")

    async def async_push(self) -> None:
        """Push the forecast to whoever subscribed, the way a coordinator does."""
        await self.async_update_listeners(None)

    def change(self, condition: str) -> None:
        """Change the current weather, which writes a new state."""
        self._attr_condition = condition
        self.async_write_ha_state()


def units_change_while_asked(
    hass: HomeAssistant, weather: Weather, temperature_unit: str
) -> None:
    """Change the temperature unit in the settings, while the entity is asked."""

    async def _change() -> None:
        er.async_get(hass).async_update_entity_options(
            weather.entity_id, WEATHER_DOMAIN, {"temperature_unit": temperature_unit}
        )
        await hass.async_block_till_done()

    weather.while_asked = _change


async def async_set_up_weather(hass: HomeAssistant, *weathers: Weather) -> None:
    """Set up weather services as entities of an integration."""
    await async_set_up_entities(hass, {WEATHER_DOMAIN: list(weathers)})


def hourly(start: datetime, *slots: dict[str, Any]) -> list[dict[str, Any]]:
    """Return an hourly forecast from a moment on, one slot per hour."""
    return [
        {"datetime": (start + timedelta(hours=hour)).isoformat(), **values}
        for hour, values in enumerate(slots)
    ]


def every(
    start: datetime, step: timedelta, *slots: dict[str, Any]
) -> list[dict[str, Any]]:
    """Return a forecast from a moment on, one slot per step."""
    return [
        {"datetime": (start + step * index).isoformat(), **values}
        for index, values in enumerate(slots)
    ]


DRY = {"condition": "sunny", "native_precipitation": 0, "precipitation_probability": 0}
RAIN = {
    "condition": "rainy",
    "native_precipitation": 1.2,
    "precipitation_probability": 80,
}

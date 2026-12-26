"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WEATHER_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when a value of the forecast the others do not name is expected to meet a threshold."""

    trigger = "weather_expected"
    options_schema = WEATHER_OPTIONS

"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WEATHER_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when a value of the forecast the others do not name is expected to meet a threshold."""

    condition = "weather_expected"
    options_schema = WEATHER_OPTIONS

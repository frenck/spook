"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import RAIN_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when rain is expected: any precipitation, snow and hail included."""

    trigger = "rain_expected"
    options_schema = RAIN_OPTIONS

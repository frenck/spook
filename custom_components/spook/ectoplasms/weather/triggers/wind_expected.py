"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WIND_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when the wind is expected to meet a threshold: gusts when the forecast has them, else the wind speed."""

    trigger = "wind_expected"
    options_schema = WIND_OPTIONS

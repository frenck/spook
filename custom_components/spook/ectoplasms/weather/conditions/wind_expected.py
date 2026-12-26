"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WIND_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when the wind is expected to meet a threshold: gusts when the forecast has them, else the wind speed."""

    condition = "wind_expected"
    options_schema = WIND_OPTIONS

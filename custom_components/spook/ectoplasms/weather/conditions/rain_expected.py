"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import RAIN_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when rain is expected: any precipitation, snow and hail included."""

    condition = "rain_expected"
    options_schema = RAIN_OPTIONS

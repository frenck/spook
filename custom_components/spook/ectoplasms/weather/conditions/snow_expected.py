"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WINDOW_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when snow is expected."""

    condition = "snow_expected"
    options_schema = WINDOW_OPTIONS

"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WINDOW_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when thunder is expected."""

    condition = "thunder_expected"
    options_schema = WINDOW_OPTIONS

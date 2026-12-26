"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import WINDOW_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when thunder is expected."""

    trigger = "thunder_expected"
    options_schema = WINDOW_OPTIONS

"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import DRY_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when a dry stretch of at least a given time is expected."""

    trigger = "dry_expected"
    options_schema = DRY_OPTIONS

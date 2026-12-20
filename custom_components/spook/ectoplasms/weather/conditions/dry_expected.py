"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import DRY_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when a dry stretch of at least a given time is expected."""

    condition = "dry_expected"
    options_schema = DRY_OPTIONS

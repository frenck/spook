"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import TEMPERATURE_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when the temperature is expected to meet a threshold: heat today, frost tonight."""

    condition = "temperature_expected"
    options_schema = TEMPERATURE_OPTIONS

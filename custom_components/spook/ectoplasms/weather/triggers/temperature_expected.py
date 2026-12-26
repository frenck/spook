"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import TEMPERATURE_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when the temperature is expected to meet a threshold: heat today, frost tonight."""

    trigger = "temperature_expected"
    options_schema = TEMPERATURE_OPTIONS

"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import UV_OPTIONS, ForecastTrigger


class SpookTrigger(ForecastTrigger):
    """Spook trigger that fires when the UV index is expected to meet a threshold."""

    trigger = "uv_expected"
    options_schema = UV_OPTIONS

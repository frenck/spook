"""Spook - Your homie."""

from __future__ import annotations

from ..forecast_forms import UV_OPTIONS, ForecastCondition


class SpookCondition(ForecastCondition):
    """Spook condition that passes when the UV index is expected to meet a threshold."""

    condition = "uv_expected"
    options_schema = UV_OPTIONS

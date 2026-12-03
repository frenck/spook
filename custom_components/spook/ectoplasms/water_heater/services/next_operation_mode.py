"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractWaterHeaterCycleService


class SpookService(AbstractWaterHeaterCycleService):
    """Water heater service that steps a water heater to its next operation mode."""

    service = "next_operation_mode"
    direction = 1

"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractWaterHeaterCycleService


class SpookService(AbstractWaterHeaterCycleService):
    """Water heater service that steps a water heater back to its previous operation mode."""

    service = "previous_operation_mode"
    direction = -1

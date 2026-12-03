"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import FAN_MODE, AbstractClimateCycleService


class SpookService(AbstractClimateCycleService):
    """Climate service that steps a thermostat back to its previous fan mode."""

    service = "previous_fan_mode"
    setting = FAN_MODE
    direction = -1

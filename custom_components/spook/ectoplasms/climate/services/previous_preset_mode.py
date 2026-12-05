"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import PRESET_MODE, AbstractClimateCycleService


class SpookService(AbstractClimateCycleService):
    """Climate service that steps a thermostat back to its previous preset mode."""

    service = "previous_preset_mode"
    setting = PRESET_MODE
    direction = -1

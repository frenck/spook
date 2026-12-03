"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import HVAC_MODE, AbstractClimateCycleService


class SpookService(AbstractClimateCycleService):
    """Climate service that steps a thermostat back to its previous HVAC mode."""

    service = "previous_hvac_mode"
    setting = HVAC_MODE
    direction = -1

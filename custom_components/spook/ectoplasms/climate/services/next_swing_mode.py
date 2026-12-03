"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SWING_MODE, AbstractClimateCycleService


class SpookService(AbstractClimateCycleService):
    """Climate service that steps a thermostat to its next swing mode."""

    service = "next_swing_mode"
    setting = SWING_MODE
    direction = 1

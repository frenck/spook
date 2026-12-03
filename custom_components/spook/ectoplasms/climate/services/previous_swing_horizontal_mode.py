"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SWING_HORIZONTAL_MODE, AbstractClimateCycleService


class SpookService(AbstractClimateCycleService):
    """Climate service that steps the horizontal swing back one."""

    service = "previous_swing_horizontal_mode"
    setting = SWING_HORIZONTAL_MODE
    direction = -1

"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractFanCycleService


class SpookService(AbstractFanCycleService):
    """Fan service that steps a fan to its next preset mode."""

    service = "next_preset_mode"
    direction = 1

"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractFanCycleService


class SpookService(AbstractFanCycleService):
    """Fan service that steps a fan back to its previous preset mode."""

    service = "previous_preset_mode"
    direction = -1

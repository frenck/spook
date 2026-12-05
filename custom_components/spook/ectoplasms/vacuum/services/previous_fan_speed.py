"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractVacuumCycleService


class SpookService(AbstractVacuumCycleService):
    """Vacuum service that steps a vacuum back to its previous fan speed."""

    service = "previous_fan_speed"
    direction = -1

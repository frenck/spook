"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractVacuumCycleService


class SpookService(AbstractVacuumCycleService):
    """Vacuum service that steps a vacuum to its next fan speed."""

    service = "next_fan_speed"
    direction = 1

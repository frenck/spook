"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractHumidifierCycleService


class SpookService(AbstractHumidifierCycleService):
    """Humidifier service that steps a humidifier to its next mode."""

    service = "next_mode"
    direction = 1

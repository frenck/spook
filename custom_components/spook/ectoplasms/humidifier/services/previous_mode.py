"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractHumidifierCycleService


class SpookService(AbstractHumidifierCycleService):
    """Humidifier service that steps a humidifier back to its previous mode."""

    service = "previous_mode"
    direction = -1

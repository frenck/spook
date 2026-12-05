"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SOUND_MODE, AbstractMediaPlayerCycleService


class SpookService(AbstractMediaPlayerCycleService):
    """Media player service that steps a player back to its previous sound mode."""

    service = "previous_sound_mode"
    setting = SOUND_MODE
    direction = -1

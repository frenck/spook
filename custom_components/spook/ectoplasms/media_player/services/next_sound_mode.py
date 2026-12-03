"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SOUND_MODE, AbstractMediaPlayerCycleService


class SpookService(AbstractMediaPlayerCycleService):
    """Media player service that steps a player to its next sound mode."""

    service = "next_sound_mode"
    setting = SOUND_MODE
    direction = 1

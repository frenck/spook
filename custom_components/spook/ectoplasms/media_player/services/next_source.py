"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SOURCE, AbstractMediaPlayerCycleService


class SpookService(AbstractMediaPlayerCycleService):
    """Media player service that steps a player to its next source."""

    service = "next_source"
    setting = SOURCE
    direction = 1

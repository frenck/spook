"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import SOURCE, AbstractMediaPlayerCycleService


class SpookService(AbstractMediaPlayerCycleService):
    """Media player service that steps a player back to its previous source."""

    service = "previous_source"
    setting = SOURCE
    direction = -1

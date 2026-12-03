"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractCycleEffectService


class SpookService(AbstractCycleEffectService):
    """Light service that steps what is already lit to its previous effect."""

    service = "previous_effect"
    direction = -1

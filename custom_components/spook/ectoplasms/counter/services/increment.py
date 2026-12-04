"""Spook - Your homie."""

from __future__ import annotations

from ..stepping import AbstractStepCounterService


class SpookService(AbstractStepCounterService):
    """Counter service that counts up a step, or by an amount."""

    service = "increment"
    direction = 1

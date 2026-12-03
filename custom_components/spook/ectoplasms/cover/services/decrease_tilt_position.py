"""Spook - Your homie."""

from __future__ import annotations

from ..stepping import AbstractStepTiltPositionService


class SpookService(AbstractStepTiltPositionService):
    """Cover service that turns its slats a step down."""

    service = "decrease_tilt_position"
    direction = -1

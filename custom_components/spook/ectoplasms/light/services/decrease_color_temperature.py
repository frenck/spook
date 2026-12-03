"""Spook - Your homie."""

from __future__ import annotations

from ..stepping import AbstractStepColorTemperatureService


class SpookService(AbstractStepColorTemperatureService):
    """Light service that makes the white of what is already lit warmer.

    Down in kelvin, so more orange, towards candlelight. It stops at the
    warmest each light goes.
    """

    service = "decrease_color_temperature"
    direction = -1

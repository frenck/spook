"""Spook - Your homie."""

from __future__ import annotations

from ..stepping import AbstractStepColorTemperatureService


class SpookService(AbstractStepColorTemperatureService):
    """Light service that makes the white of what is already lit cooler.

    Up in kelvin, so bluer, the way a daylight lamp is a higher number than a
    candle. Lights that are off stay off.
    """

    service = "increase_color_temperature"
    direction = 1

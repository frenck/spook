"""Spook - Your homie."""

from __future__ import annotations

from ..stepping import AbstractStepHumidityService


class SpookService(AbstractStepHumidityService):
    """Climate service that turns a thermostat's target humidity a step down."""

    service = "decrease_humidity"
    direction = -1

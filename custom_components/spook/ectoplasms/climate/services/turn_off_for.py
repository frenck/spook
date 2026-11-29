"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.climate import HVACMode

from ..holding import AbstractClimateHoldService


class SpookService(AbstractClimateHoldService):
    """Climate service that turns thermostats off for a while, not for good.

    And back in the mode each had, rather than in whatever mode it picks.
    """

    service = "turn_off_for"
    state = HVACMode.OFF.value

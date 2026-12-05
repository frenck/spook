"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import STATE_ON

from ..holding import AbstractClimateHoldService


class SpookService(AbstractClimateHoldService):
    """Climate service that turns thermostats on for a while, not for good."""

    service = "turn_on_for"
    state = STATE_ON

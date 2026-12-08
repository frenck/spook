"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.light import DOMAIN
from homeassistant.const import STATE_ON

from ....controls.holding import AbstractHoldService


class SpookService(AbstractHoldService):
    """Light service that turns lights on for a while, not for good."""

    domain = DOMAIN
    service = "turn_on_for"
    state = STATE_ON

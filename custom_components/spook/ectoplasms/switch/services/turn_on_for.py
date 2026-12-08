"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.switch import DOMAIN
from homeassistant.const import STATE_ON

from ....controls.holding import AbstractHoldService


class SpookService(AbstractHoldService):
    """Switch service that turns switches on for a while, not for good."""

    domain = DOMAIN
    service = "turn_on_for"
    state = STATE_ON

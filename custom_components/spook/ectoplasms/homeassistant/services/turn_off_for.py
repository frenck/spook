"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import STATE_OFF

from ....controls.holding import AbstractHoldService


class SpookService(AbstractHoldService):
    """Home Assistant service that turns things off for a while, not for good.

    The dehumidifier off while the windows are open, the Christmas lights
    off for the night. Turned off by hand, they stay off until somebody
    remembers, and a script with a delay forgets them at the first restart.
    """

    service = "turn_off_for"
    state = STATE_OFF

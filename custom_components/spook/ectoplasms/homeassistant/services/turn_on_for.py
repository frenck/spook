"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.const import STATE_ON

from ....controls.holding import AbstractHoldService


class SpookService(AbstractHoldService):
    """Home Assistant service that turns things on for a while, not for good.

    The bathroom fan for fifteen minutes, the porch light until the guests
    are in. The usual way is a script with a delay in it, one per thing to
    time, and a restart in the middle of the delay leaves the fan running
    with nothing left to stop it.
    """

    service = "turn_on_for"
    state = STATE_ON

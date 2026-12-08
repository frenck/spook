"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....frontend.star_ask import async_get_star_ask

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Remember the user answered the ask for a star, for good.

    A star or a no thanks, it is the same answer: Spook never asks that user
    again, on any device. Which of the two it was, Spook does not keep.
    """

    command = "spook/star_ask/answer"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Remember it, and answer with nothing."""
        async_get_star_ask(hass).async_answer(connection.user.id)
        connection.send_result(msg["id"])

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....system.sessions import async_describe_sessions

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List every user's sessions and long-lived access tokens.

    Administrators only: who is signed in, and from which address, is not
    for everybody to see.
    """

    command = "spook/sessions/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every user, and where each is signed in."""
        connection.send_result(
            msg["id"],
            await async_describe_sessions(hass, connection.refresh_token_id),
        )

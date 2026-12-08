"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_ALLOWED, ERR_NOT_FOUND

from ....base.websocket import AbstractSpookWebSocketCommand
from ....system.sessions import ERR_CURRENT_SESSION, async_describe_sessions, is_shown

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Remove one session or long-lived access token, of any user."""

    command = "spook/sessions/remove"
    admin_only = True

    # The token's ID, from `spook/sessions/list`. Never the token itself.
    schema = {vol.Required("token_id"): vol.All(str, vol.Length(min=1))}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Remove it, and answer with every user's sessions as they are now.

        Whoever used it is signed out on the spot: Home Assistant closes the
        connections that run on it, and the next request fails. Only what
        the list shows can go. The session asking is refused, since Home
        Assistant would close this very connection before the answer.
        """
        token = hass.auth.async_get_refresh_token(msg["token_id"])

        if token is None:
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, "There is no such session or token."
            )
            return

        if not is_shown(token):
            connection.send_error(
                msg["id"],
                ERR_NOT_ALLOWED,
                "That token belongs to Home Assistant itself, and stays.",
            )
            return

        if token.id == connection.refresh_token_id:
            connection.send_error(
                msg["id"],
                ERR_CURRENT_SESSION,
                "That is the session you are using. Sign out to end it.",
            )
            return

        hass.auth.async_remove_refresh_token(token)
        connection.send_result(
            msg["id"],
            await async_describe_sessions(hass, connection.refresh_token_id),
        )

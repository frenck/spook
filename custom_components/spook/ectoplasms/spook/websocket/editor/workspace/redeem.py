"""Redeem a browser handoff on a negotiated editor connection."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import REDEEM
from ....editor.handoff import redeem
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Resolve a one-use ticket for the same administrator."""

    command = REDEEM
    admin_only = True
    schema = {vol.Required("ticket"): str}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck editor access after resolving the saved address."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            document = await redeem(hass, connection.user.id, msg["ticket"])
            check()
            if document is None:
                connection.send_error(msg["id"], "not_found", "Document unavailable.")
                return
            connection.send_result(msg["id"], document)

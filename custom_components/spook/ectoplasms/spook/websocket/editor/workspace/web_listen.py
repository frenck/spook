"""Receive browser handoffs on one negotiated web editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import WEB_LISTEN
from ....editor.session import editor_request
from ....editor.studio_handoff import open_what_waits
from ....editor.web_handoff import async_listen

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Subscribe a web editor to handoffs sent directly to it."""

    command = WEB_LISTEN
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Register after checking this connection's negotiation."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            if session := async_listen(hass, connection, msg["id"]):
                open_what_waits(hass, connection.user.id, session)

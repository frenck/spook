"""Deliver a handoff from Home Assistant to a selected web editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.access import ERR_VSCODE_NOWHERE, nowhere, refuse
from ....editor.capabilities import WEB_SEND
from ....editor.web_handoff import dispatch

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Send an existing ticket without requiring browser negotiation."""

    command = WEB_SEND
    admin_only = True
    schema = {
        vol.Required("session"): vol.All(str, vol.Match(r"^[0-9a-f]{12}\Z")),
        vol.Required("ticket"): vol.All(str, vol.Match(r"^[0-9a-f]{48}\Z")),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Do not reveal whether someone else's ticket or session exists."""
        # A page cannot know where VS Code connects from, only that it never
        # does: a ticket no VS Code can redeem.
        if nowhere(hass):
            refuse(connection, msg["id"], ERR_VSCODE_NOWHERE)
            return

        if not dispatch(hass, connection.user.id, msg["session"], msg["ticket"]):
            connection.send_error(msg["id"], "not_found", "Handoff unavailable.")
            return
        connection.send_result(msg["id"])

"""Hand a saved document from Home Assistant to Studio Code Server."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.access import ERR_VSCODE_NOWHERE, nowhere, refuse
from ....editor.capabilities import STUDIO_SEND
from ....editor.studio_handoff import send_to_studio

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Send an existing ticket without requiring browser negotiation.

    Without a session it waits for the next window of Studio Code Server that
    connects.
    """

    command = STUDIO_SEND
    admin_only = True
    schema = {
        vol.Required("ticket"): vol.All(str, vol.Match(r"^[0-9a-f]{48}\Z")),
        vol.Optional("session"): vol.All(str, vol.Match(r"^[0-9a-f]{12}\Z")),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Do not reveal whether the ticket or the window is what is missing."""
        # A page cannot know where VS Code connects from, only that it never
        # does: a ticket no VS Code can redeem.
        if nowhere(hass):
            refuse(connection, msg["id"], ERR_VSCODE_NOWHERE)
            return

        if not send_to_studio(
            hass, connection.user.id, msg["ticket"], msg.get("session")
        ):
            connection.send_error(msg["id"], "not_found", "Handoff unavailable.")
            return
        connection.send_result(msg["id"])

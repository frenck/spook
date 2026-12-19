"""Hand a saved document from Home Assistant to the same user's editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.exceptions import Unauthorized

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.handoff import issue, saved_id
from ....editor.session import HANDOFF
from ....editor.web_handoff import sessions

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Issue a ticket from the Home Assistant browser without editor negotiation."""

    command = HANDOFF
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(("automation", "script", "dashboard")),
        vol.Required("key"): str,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return only an opaque ticket for a saved document."""
        if not connection.user.is_admin:
            raise Unauthorized
        kind, key = msg["kind"], msg["key"]
        document_id = await saved_id(hass, kind, key)
        if not connection.user.is_admin:
            raise Unauthorized
        if document_id is None:
            connection.send_error(msg["id"], "not_found", "Document unavailable.")
            return
        token = issue(hass, connection.user.id, kind, key, document_id)
        result: dict[str, Any] = {"ticket": token}
        if recipients := sessions(hass, connection.user.id):
            result["sessions"] = recipients
        connection.send_result(msg["id"], result)

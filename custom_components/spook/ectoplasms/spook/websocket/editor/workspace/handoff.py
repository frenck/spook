"""Hand a saved document from Home Assistant to the same user's editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.exceptions import Unauthorized

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.access import ERR_VSCODE_NOWHERE, nowhere, refuse
from ....editor.capabilities import HANDOFF
from ....editor.handoff import finding_place, issue, saved_document
from ....editor.studio_handoff import studio_app, studio_windows
from ....editor.web_handoff import ticket_answer

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Issue a ticket from the Home Assistant browser without editor negotiation."""

    command = HANDOFF
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(("automation", "script", "scene", "dashboard")),
        vol.Required("key"): str,
        vol.Optional("issue_id"): str,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return only an opaque ticket for a saved document.

        With an issue of Spook, the ticket also remembers where in the
        document that is about. Only whoever redeems it gets to know.
        """
        document = await saved_document(hass, msg["kind"], msg["key"])
        if not connection.user.is_admin:
            raise Unauthorized

        # A page cannot know where VS Code connects from, only that it never
        # does: a ticket no VS Code can redeem. After the read, as the
        # setting can change while Spook reads the file.
        if nowhere(hass):
            refuse(connection, msg["id"], ERR_VSCODE_NOWHERE)
            return

        if document is None:
            connection.send_error(msg["id"], "not_found", "Document unavailable.")
            return

        place = None
        if issue_id := msg.get("issue_id"):
            place = finding_place(hass, document, issue_id)

        token = issue(hass, connection.user.id, document, place)
        answer = ticket_answer(hass, connection.user.id, token)
        if (windows := studio_windows(hass)) is not None:
            answer["studio"] = windows
            answer["studio_app"] = studio_app(hass)
        connection.send_result(msg["id"], answer)

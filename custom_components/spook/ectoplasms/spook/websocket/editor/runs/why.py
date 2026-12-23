"""Tell the editor why an entity is what it is, from the records."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.editor_why import async_editor_why, moment_argument
from ....editor.session import WHY, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Report the chain behind the last change, or the one at a moment."""

    command = WHY
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
        vol.Optional("when"): moment_argument,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and after the records are read."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            answer = await async_editor_why(hass, msg["entity_id"], msg.get("when"))
            check()
            connection.send_result(msg["id"], answer)

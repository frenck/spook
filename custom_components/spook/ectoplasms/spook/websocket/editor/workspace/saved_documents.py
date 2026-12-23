"""Say which things in Home Assistant an editor can open."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.handoff import saved_documents

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Let a page ask once what it can offer Open in VS Code on."""

    command = "spook/editor/saved_documents"
    admin_only = True
    schema = {vol.Required("ids"): vol.All([str], vol.Length(max=1000))}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer by entity ID or dashboard path, as `spook/editor/handoff` takes it.

        What has no saved document is not in the answer.
        """
        documents = await saved_documents(hass, msg["ids"])
        connection.send_result(msg["id"], {"documents": documents})

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......icons.editor_bridge import async_receive_icons

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Answer an icon request from this administrator's editor."""

    command = "spook/editor/icon_response"
    admin_only = True
    schema = {
        vol.Required("request_id"): vol.All(str, vol.Match(r"^[a-f0-9]{32}$")),
        vol.Required("icons"): vol.All(dict, vol.Length(max=20_000)),
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Acknowledge even a reply that came after the editor stopped waiting."""
        async_receive_icons(hass, connection, msg["request_id"], msg["icons"])
        connection.send_result(msg["id"])

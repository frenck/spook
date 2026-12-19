"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ......const import DOMAIN
from ......icons.editor_bridge import async_register_provider

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Let an administrator's dashboard answer their editor's icon requests."""

    command = "spook/editor/icon_provider"
    admin_only = True

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Subscribe independently of the editor's connection."""
        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return
        async_register_provider(hass, entries[0], connection, msg["id"])

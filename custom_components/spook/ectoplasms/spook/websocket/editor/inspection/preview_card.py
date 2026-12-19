"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.inspection import SESSION, async_preview_card

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Forward a draft card to the paired browser."""

    command = "spook/editor/preview_card"
    admin_only = True
    schema = {
        vol.Required("session"): SESSION,
        vol.Required("card"): vol.Any(dict, None),
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Forward a draft card to the paired browser."""
        async_preview_card(hass, connection, msg)

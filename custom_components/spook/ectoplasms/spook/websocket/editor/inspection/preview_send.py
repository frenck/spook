"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import PREVIEW_SEND
from ....editor.inspection import PAIR, async_preview_send

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Hand a message to the other side of a dashboard preview."""

    command = PREVIEW_SEND
    admin_only = True
    schema = {**PAIR, vol.Required("message"): dict}

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Hand a message to the other side of a dashboard preview."""
        async_preview_send(hass, connection, msg)

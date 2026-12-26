"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import INSPECT
from ....editor.inspection import PAIR, async_inspect

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Pair this editor or browser with its peer."""

    command = INSPECT
    admin_only = True
    schema = {**PAIR, vol.Optional("preview"): bool}

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Pair this editor or browser with its peer."""
        async_inspect(hass, connection, msg)

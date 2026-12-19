"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.structure import editor_structure
from ....editor.session import STRUCTURE, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Describe automation and script YAML supported by the connected home."""

    command = STRUCTURE
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Read validators off the event loop and recheck the session."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            structure = await hass.async_add_executor_job(editor_structure)
            check()
            connection.send_result(msg["id"], structure)

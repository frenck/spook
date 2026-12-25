"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.categories import document_categories
from ....editor.session import DOCUMENT_CATEGORIES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List automation and script categories."""

    command = DOCUMENT_CATEGORIES
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return the current assignments for this home."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            connection.send_result(msg["id"], document_categories(hass))

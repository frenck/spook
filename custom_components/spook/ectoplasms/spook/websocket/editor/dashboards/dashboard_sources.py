"""List dashboard sources without sending dashboard contents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.sources import async_sources
from ....editor.session import DASHBOARD_SOURCES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Describe dashboard ownership to a negotiated administrator session."""

    command = DASHBOARD_SOURCES
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session after classifying dashboards."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            sources = await async_sources(hass)
            check()
            connection.send_result(msg["id"], sources)

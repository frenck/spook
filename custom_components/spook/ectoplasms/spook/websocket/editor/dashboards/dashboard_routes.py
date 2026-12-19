"""List saved view destinations without sending dashboard contents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.routes import async_routes
from ....editor.session import DASHBOARD_ROUTES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Offer destinations to a negotiated administrator session."""

    command = DASHBOARD_ROUTES
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session after reading saved views."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            routes = await async_routes(hass)
            check()
            connection.send_result(msg["id"], routes)

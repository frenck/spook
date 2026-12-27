"""List saved view destinations without sending dashboard contents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......dashboards.routes import async_routes
from ....editor.capabilities import DASHBOARD_ROUTES
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Offer destinations to a negotiated administrator session."""

    command = DASHBOARD_ROUTES
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the saved views."""
        return await async_routes(hass)

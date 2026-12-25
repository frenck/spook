"""List dashboard sources without sending dashboard contents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......dashboards.sources import async_sources
from ....editor.capabilities import DASHBOARD_SOURCES
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Describe dashboard ownership to a negotiated administrator session."""

    command = DASHBOARD_SOURCES
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Classify the dashboards."""
        return await async_sources(hass)

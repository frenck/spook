"""List the logs an editor can open."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......system.logs import async_list_logs
from ....editor.capabilities import LOG_LIST
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Name the logs of this home, without reading any."""

    command = LOG_LIST
    admin_only = True

    @override
    async def async_answer(
        self, hass: HomeAssistant, msg: dict[str, Any]
    ) -> dict[str, Any]:
        """Return what each log is called, or why it is not there."""
        return {"logs": await async_list_logs(hass)}

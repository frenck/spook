"""Provide managed YAML documents for an explicit editor audit."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.editor_snapshot import async_snapshot
from ....editor.session import AUDIT, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_MAX_FILES: Final = 500
_MAX_BYTES: Final = 4 * 1024 * 1024


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read managed configurations for a negotiated administrator session."""

    command = AUDIT
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session before returning configuration data."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await async_snapshot(
                hass, max_files=_MAX_FILES, max_bytes=_MAX_BYTES
            )
            check()
            connection.send_result(msg["id"], result)

"""Find literal text in managed documents using one read per editor file."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.editor_snapshot import async_snapshot
from ....editor.session import SEARCH, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_MAX_FILES: Final = 100
_MAX_BYTES: Final = 2 * 1024 * 1024


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Search for a negotiated administrator session."""

    command = SEARCH
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, str.strip, vol.Length(min=1, max=200)),
        vol.Optional("include_scenes", default=False): bool,
    }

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
                hass,
                max_files=_MAX_FILES,
                max_bytes=_MAX_BYTES,
                query=msg["query"],
                include_scenes=msg["include_scenes"],
            )
            check()
            connection.send_result(msg["id"], result)

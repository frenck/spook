"""Change a managed dashboard icon without changing its configuration."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.editor import DASHBOARDS
from ......icons.editor_icons import ICON_ID
from ....editor.capabilities import DASHBOARD_ICON
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Set or clear the icon of one named dashboard."""

    command = DASHBOARD_ICON
    admin_only = True
    schema = {
        vol.Required("key"): vol.All(str, vol.Length(min=1)),
        vol.Required("icon"): vol.Any(None, vol.All(str, vol.Match(ICON_ID))),
        vol.Required("revision"): vol.All(str, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Require a compatible administrator session at write time."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            document = await DASHBOARDS.async_change_icon(
                hass, msg["key"], msg["revision"], msg["icon"], check_access=check
            )
            check()
            connection.send_result(
                msg["id"], {**asdict(document), "ownership": "managed"}
            )

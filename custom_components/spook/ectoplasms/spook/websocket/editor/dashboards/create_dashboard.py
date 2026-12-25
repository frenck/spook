"""Create a private storage dashboard from an editor draft."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.editor import DASHBOARDS
from ....editor.capabilities import CREATE_DASHBOARD
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Create and open one dashboard."""

    command = CREATE_DASHBOARD
    admin_only = True
    schema = {
        vol.Required("url_path"): vol.All(str, vol.Length(min=1)),
        vol.Required("title"): vol.All(str, vol.Length(min=1)),
        vol.Required("config"): dict,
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
            document = await DASHBOARDS.async_create(
                hass, msg["url_path"], msg["title"], msg["config"], check_access=check
            )
            check()
            connection.send_result(
                msg["id"], {**asdict(document), "ownership": "managed"}
            )

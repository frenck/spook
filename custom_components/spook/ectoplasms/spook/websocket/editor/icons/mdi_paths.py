"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......icons.composing import read_mdi_paths
from ....editor.session import MDI_PATHS, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Return only the MDI paths needed for the visible editor."""

    command = MDI_PATHS
    admin_only = True
    schema = {
        vol.Required("names"): vol.All(
            [vol.All(str, vol.Match(r"^[a-z0-9-]{1,100}$"))],
            vol.Length(min=1, max=64),
        )
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Read the installed frontend's icon chunks off the event loop."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            paths = await hass.async_add_executor_job(read_mdi_paths, msg["names"])
            check()
            connection.send_result(msg["id"], paths)

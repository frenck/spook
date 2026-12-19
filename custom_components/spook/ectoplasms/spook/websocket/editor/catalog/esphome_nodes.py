"""Look up ESPHome nodes without disclosing connection details."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.esphome import async_builder_apps, async_nodes
from ....editor.session import ESPHOME_NODES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Match device IDs with unique ESPHome node names."""

    command = ESPHOME_NODES
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Resolve the current identities when the user asks for a file."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            nodes = async_nodes(hass)
            connection.send_result(
                msg["id"], {"nodes": nodes, "builders": async_builder_apps(hass, nodes)}
            )

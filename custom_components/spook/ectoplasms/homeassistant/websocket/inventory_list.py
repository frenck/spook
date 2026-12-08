"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....house.inventory import async_get_inventory

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List every device and entity, for the export in Spook's panel."""

    command = "spook/inventory/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every device and every entity, one row each.

        The rows are what `homeassistant.list_devices_and_entities` responds
        with. The panel makes the file out of them: the browser does that
        work, not Home Assistant.
        """
        connection.send_result(msg["id"], async_get_inventory(hass))

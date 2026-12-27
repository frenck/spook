"""Find text in the configuration folder, on the home."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder_search import search
from ....editor.capabilities import FOLDER_SEARCH
from ....editor.config_folder import folder_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Search the text files. What is closed is not searched, or named."""

    command = FOLDER_SEARCH
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, vol.Length(min=1, max=200)),
        # Folders right in the configuration folder to leave out.
        vol.Optional("skip", default=[]): vol.All(
            [vol.All(str, vol.Length(max=255))], vol.Length(max=20)
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the lines, and if there can be more."""
        with folder_request(hass, connection, msg["id"]) as access:
            found = await access.run(search, msg["query"], msg["skip"])
            connection.send_result(msg["id"], found)

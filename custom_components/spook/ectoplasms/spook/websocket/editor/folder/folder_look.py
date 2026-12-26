"""Say what one path of the configuration folder is now."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import MAX_PATH
from ......writing.config_folder_files import look
from ....editor.capabilities import FOLDER_LOOK
from ....editor.config_folder import folder_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Look at one file or folder, with the hash of its text when asked.

    The hash is how VS Code finds out if a write arrived when the answer to
    it did not. It looks, and never writes again on its own.
    """

    command = FOLDER_LOOK
    admin_only = True
    schema = {
        vol.Required("path"): vol.All(str, vol.Length(max=MAX_PATH)),
        vol.Optional("hash", default=False): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what is there."""
        with folder_request(hass, connection, msg["id"]) as access:
            entry = await access.run(look, msg["path"], digest=msg["hash"])
            connection.send_result(msg["id"], {"entry": entry})

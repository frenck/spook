"""Read a file of the configuration folder, one part at a time."""

from __future__ import annotations

from base64 import b64encode
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import MAX_PATH
from ......writing.config_folder_files import MAX_FILE, read_part
from ....editor.capabilities import FOLDER_READ
from ....editor.config_folder import folder_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.config_folder import ConfigFolder


def _read(
    folder: ConfigFolder, path: str, offset: int, marker: str | None
) -> dict[str, Any]:
    """Read a part and make it text, which is what a message holds."""
    now, size, part = read_part(folder, path, offset, marker)
    return {"marker": now, "size": size, "data": b64encode(part).decode()}


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read the part of a file from an offset."""

    command = FOLDER_READ
    admin_only = True
    schema = {
        vol.Required("path"): vol.All(str, vol.Length(min=1, max=MAX_PATH)),
        vol.Optional("offset", default=0): vol.All(int, vol.Range(min=0, max=MAX_FILE)),
        vol.Optional("marker"): vol.All(str, vol.Length(max=128)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the part, the size of the whole file and its marker."""
        with folder_request(hass, connection, msg["id"]) as access:
            part = await access.run(
                _read, msg["path"], msg["offset"], msg.get("marker")
            )
            connection.send_result(msg["id"], part)

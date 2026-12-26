"""Read files of the configuration folder, one part of each at a time."""

from __future__ import annotations

from base64 import b64encode
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import (
    MAX_PATH,
    FolderRefusedError,
    Reason,
    refusing,
)
from ......writing.config_folder_files import CHUNK, MAX_FILE, read_part
from ....editor.capabilities import FOLDER_READ
from ....editor.config_folder import folder_request, refusal

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.config_folder import ConfigFolder

_MAX_FILES: Final = 100


def _read(
    folder: ConfigFolder, files: list[dict[str, Any]], still_there: Callable[[], None]
) -> list[dict[str, Any]]:
    """Read a part of each file on its own: one that went says nothing of the others.

    An answer holds less than two parts. For the rest it is busy: VS Code asks again.
    """
    parts: list[dict[str, Any]] = []
    length = 0
    for asked in files:
        if length >= CHUNK:
            parts.append({"refused": Reason.BUSY})
            continue

        # Nobody waits for the rest once the editor is gone.
        still_there()
        try:
            with refusing():
                marker, size, part = read_part(
                    folder, asked["path"], asked["offset"], asked.get("marker")
                )
        except FolderRefusedError as err:
            parts.append(refusal(err))
            continue

        length += len(part)
        parts.append({"marker": marker, "size": size, "data": b64encode(part).decode()})

    return parts


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read the part of each file from an offset."""

    command = FOLDER_READ
    admin_only = True
    schema = {
        vol.Required("files"): vol.All(
            # The length first: Home Assistant looks at every item in its loop.
            list,
            vol.Length(min=1, max=_MAX_FILES),
            [
                {
                    vol.Required("path"): vol.All(str, vol.Length(min=1, max=MAX_PATH)),
                    vol.Optional("offset", default=0): vol.All(
                        int, vol.Range(min=0, max=MAX_FILE)
                    ),
                    vol.Optional("marker"): vol.All(str, vol.Length(max=128)),
                }
            ],
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer in the same order: a part, the size of the file and its marker."""
        with folder_request(hass, connection, msg["id"]) as access:
            files = await access.run(_read, msg["files"], access.check)
            connection.send_result(msg["id"], {"files": files})

"""Say what is in folders of the configuration folder."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import MAX_PATH, FolderRefusedError, Reason
from ......writing.config_folder_files import MAX_LISTED, list_folder
from ....editor.capabilities import FOLDER_LIST
from ....editor.config_folder import folder_request, refusal

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.config_folder import ConfigFolder

# As many as somebody can have open in the Explorer without losing the way.
_MAX_FOLDERS: Final = 200


def _list(folder: ConfigFolder, asked: dict[str, str | None]) -> list[dict[str, Any]]:
    """List each folder on its own: one that went says nothing about the others.

    One answer takes about as much as the largest folder. After that, the rest
    is busy, and VS Code asks for those again. The first always gets its answer.
    """
    listed = []
    looked_at = 0
    for path, marker in asked.items():
        if looked_at >= MAX_LISTED:
            listed.append({"path": path, "refused": Reason.BUSY})
            continue

        try:
            answer, things = list_folder(folder, path, marker)
            looked_at += things
            listed.append(answer)
        except FolderRefusedError as err:
            listed.append({"path": path, **refusal(err)})
        except FileNotFoundError, NotADirectoryError:
            listed.append({"path": path, "refused": "missing"})
        except OSError:
            listed.append({"path": path, "refused": "denied"})

    return listed


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List the folders somebody has open, a listing for each.

    One request for all of them. A folder that is as it was since its marker
    comes back without what is in it, so VS Code can ask again now and then
    without asking about files.
    """

    command = FOLDER_LIST
    admin_only = True
    schema = {
        vol.Required("folders"): vol.All(
            [
                {
                    vol.Required("path"): vol.All(str, vol.Length(max=MAX_PATH)),
                    vol.Optional("marker"): vol.All(str, vol.Length(max=64)),
                }
            ],
            vol.Length(min=1, max=_MAX_FOLDERS),
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the listings, each folder once."""
        with folder_request(hass, connection, msg["id"]) as access:
            folders = await access.run(
                _list,
                {asked["path"]: asked.get("marker") for asked in msg["folders"]},
            )
            connection.send_result(msg["id"], {"folders": folders})

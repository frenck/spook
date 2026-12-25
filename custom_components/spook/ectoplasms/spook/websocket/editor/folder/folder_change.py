"""Make, rename, copy and delete in the configuration folder."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import MAX_PATH
from ......writing.config_folder_copying import copy
from ......writing.config_folder_deleting import Kept, Seen, delete
from ......writing.config_folder_files import make_folder, rename
from ....editor.capabilities import FOLDER_CHANGE
from ....editor.config_folder import folder_request
from ....editor.config_folder_kept import async_keep, replacing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.config_folder import ConfigFolder

_PATH = vol.All(str, vol.Length(min=1, max=MAX_PATH))


def _delete(
    folder: ConfigFolder,
    kept: list[Kept],
    path: str,
    change: dict[str, Any],
    check: Callable[[], None],
) -> None:
    """Delete, and hand over what is kept through the list.

    When access went while this ran, there is no answer, and the file still
    has to go.
    """
    seen = Seen(**change["delete"])
    if file := delete(folder, path, seen, check, recursive=change["recursive"]):
        kept.append(file)


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change what is where. None of these writes over something."""

    command = FOLDER_CHANGE
    admin_only = True
    schema = {
        vol.Required("path"): _PATH,
        vol.Required("change"): vol.Any(
            {vol.Required("make"): True},
            {vol.Required("rename"): _PATH},
            {vol.Required("copy"): _PATH},
            {
                # What somebody saw there when they said yes.
                vol.Required("delete"): {
                    vol.Required("folder"): bool,
                    vol.Optional("link"): bool,
                    vol.Optional("marker"): vol.All(str, vol.Length(max=128)),
                },
                vol.Required("recursive"): bool,
            },
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Do the one thing, and answer when it is done."""
        path: str = msg["path"]
        change: dict[str, Any] = msg["change"]

        with folder_request(hass, connection, msg["id"]) as access:
            if "make" in change:
                await access.change((), make_folder, path, access.check)
            elif "rename" in change:
                to = change["rename"]
                async with replacing(hass, connection.user.id, to):
                    await access.change((path, to), rename, path, to, access.check)
            elif "copy" in change:
                to = change["copy"]
                async with replacing(hass, connection.user.id, to):
                    await access.change((to,), copy, path, to, access.check)
            else:
                kept: list[Kept] = []
                try:
                    await access.change(
                        (path,), _delete, kept, path, change, access.check
                    )
                finally:
                    for file in kept:
                        await async_keep(hass, connection.user.id, path, file)

            connection.send_result(msg["id"], {"done": True})

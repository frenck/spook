"""Write a file of the configuration folder that fits in one message."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.config_folder import MAX_PATH
from ......writing.config_folder_drafts import finish_draft, start_draft
from ....editor.capabilities import FOLDER_WRITE
from ....editor.config_folder import (
    BASE64_PART,
    EXPECTED,
    async_seen,
    decode_part,
    folder_request,
)
from ....editor.config_folder_kept import replacing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.config_folder import ConfigFolder
    from ......writing.config_folder_deleting import Kept


def _write(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    folder: ConfigFolder,
    path: str,
    data: str,
    seen: str | None,
    check: Callable[[], None],
    *,
    replaces: Kept | None,
) -> dict[str, Any]:
    """Write all of it next to the file, and swap."""
    text = decode_part(data)
    draft = start_draft(folder, path, len(text))
    try:
        draft.add(0, text)
        return finish_draft(folder, draft, seen, check, replaces)
    finally:
        draft.drop()


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Write a file, when what is there is still what somebody saw."""

    command = FOLDER_WRITE
    admin_only = True
    schema = {
        vol.Required("path"): vol.All(str, vol.Length(min=1, max=MAX_PATH)),
        vol.Required("data"): BASE64_PART,
        vol.Required("expected"): EXPECTED,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what the file is now."""
        with folder_request(hass, connection, msg["id"]) as access:
            expected = msg["expected"]
            async with replacing(hass, expected.get("aside")) as replaces:
                seen = await async_seen(access, msg["path"], expected)
                written = await access.change(
                    (msg["path"],),
                    _write,
                    msg["path"],
                    msg["data"],
                    seen,
                    access.check,
                    replaces=replaces,
                )
            connection.send_result(msg["id"], written)

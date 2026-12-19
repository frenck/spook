"""List the managed documents a home can open as files."""

from __future__ import annotations

from contextlib import suppress
import re
from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....dashboards.editor import DASHBOARDS
from ....dashboards.tools import dashboards
from ....writing.managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    NotEditableError,
)
from ..editor import FILES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


async def _files(hass: HomeAssistant) -> list[dict[str, str]]:
    """Return addresses only. Opening a file reads its latest saved revision."""
    files: list[dict[str, str]] = []
    for editor in (AUTOMATIONS, SCRIPTS):
        with suppress(NotEditableError):
            entities = await editor.async_files(hass)
            files.extend(
                {"kind": editor.kind.domain, "id": entity_id, "key": key}
                for entity_id, key in entities.items()
            )
    for path in dashboards(hass) or {}:
        if path and re.fullmatch(r"[a-z0-9_-]+", path):
            with suppress(NotEditableError, InvalidDraftError):
                await DASHBOARDS.async_open(hass, path)
                files.append({"kind": "dashboard", "id": path, "key": path})
    return files


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Expose the managed file index to a negotiated administrator session."""

    command = FILES
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session after reading the editor files."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            files = await _files(hass)
            check()
            connection.send_result(msg["id"], files)

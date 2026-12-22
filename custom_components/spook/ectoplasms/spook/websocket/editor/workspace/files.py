"""List the managed documents a home can open as files."""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.editor import DASHBOARDS
from ......writing.config_writing import ConfigConflictError, ConfigStorageError
from ......writing.managed_editor import (
    AUTOMATIONS,
    SCENES,
    SCRIPTS,
    InvalidDraftError,
    NotEditableError,
)
from ....editor.session import FILES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


async def _files(hass: HomeAssistant, *, include_scenes: bool) -> list[dict[str, str]]:
    """Return addresses only. Opening a file reads its latest saved revision."""
    files: list[dict[str, str]] = []
    editors = (
        (AUTOMATIONS, SCRIPTS, SCENES) if include_scenes else (AUTOMATIONS, SCRIPTS)
    )
    for editor in editors:
        # One unreadable file must not hide the documents of the others. Say so:
        # an editor would take documents that are gone from the list as deleted.
        try:
            entities = await editor.async_files(hass)
        except NotEditableError:
            files.append({"kind": editor.kind.domain, "unreadable": "not_editable"})
        except ConfigStorageError:
            files.append({"kind": editor.kind.domain, "unreadable": "storage_error"})
        else:
            files.extend(
                {"kind": editor.kind.domain, "id": entity_id, "key": key}
                for entity_id, (key, _) in entities.items()
            )
    for path in DASHBOARDS.paths(hass):
        with suppress(
            NotEditableError, InvalidDraftError, ConfigConflictError, ConfigStorageError
        ):
            await DASHBOARDS.async_open(hass, path)
            files.append({"kind": "dashboard", "id": path, "key": path})
    return files


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Expose the managed file index to a negotiated administrator session."""

    command = FILES
    admin_only = True
    schema = {vol.Optional("include_scenes", default=False): bool}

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
            files = await _files(hass, include_scenes=msg["include_scenes"])
            check()
            connection.send_result(msg["id"], files)

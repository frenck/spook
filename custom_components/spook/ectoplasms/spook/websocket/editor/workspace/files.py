"""List the managed documents a home can open as files."""

from __future__ import annotations

from contextlib import suppress
from typing import TYPE_CHECKING, Any, override

from ......dashboards.editor import DASHBOARDS
from ......writing.config_writing import ConfigConflictError, ConfigStorageError
from ......writing.managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    NotEditableError,
)
from ....editor.capabilities import FILES
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def _files(hass: HomeAssistant) -> list[dict[str, str]]:
    """Return addresses only. Opening a file reads its latest saved revision."""
    files: list[dict[str, str]] = []
    for editor in (AUTOMATIONS, SCRIPTS):
        # One unreadable file must not hide the documents of the others. Say so:
        # an editor would take documents that are gone from the list as deleted.
        try:
            index = await editor.async_index(hass)
        except NotEditableError:
            files.append({"kind": editor.kind.domain, "unreadable": "not_editable"})
        except ConfigStorageError:
            files.append({"kind": editor.kind.domain, "unreadable": "storage_error"})
        else:
            # Two with the same ID do not open, but they are not gone either.
            files.extend(
                {"kind": editor.kind.domain, "id": entity_id, "key": key}
                for entity_id, (key, _) in (*index.files.items(), *index.twins.items())
            )
    for path in DASHBOARDS.paths(hass):
        with suppress(
            NotEditableError, InvalidDraftError, ConfigConflictError, ConfigStorageError
        ):
            await DASHBOARDS.async_open(hass, path)
            files.append({"kind": "dashboard", "id": path, "key": path})
    return files


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Expose the managed file index to a negotiated administrator session."""

    command = FILES
    admin_only = True

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the index of the editor files."""
        return await _files(hass)

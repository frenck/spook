"""Find literal text in managed documents using one read per editor file."""

from __future__ import annotations

from contextlib import suppress
import json
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....dashboards.editor import DASHBOARDS
from ....writing.config_writing import without_id
from ....writing.managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    NotEditableError,
)
from ..editor import SEARCH, editor_request

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ....writing.managed_editor import Document

_MAX_FILES: Final = 100
_MAX_BYTES: Final = 2 * 1024 * 1024


def _candidate(query: str) -> str:
    """Allow YAML list markers and quoted values. The client checks the rendered line."""
    line = query.casefold().removeprefix("- ").strip()
    key, separator, value = line.partition(": ")
    if separator:
        return key.strip("'\"") + separator + value.strip("'\"")
    return line.strip("'\"") or line


def _matches(config: dict[str, Any], query: str) -> bool:
    """Search keys, values and adjacent key-value pairs, without expanding aliases."""
    pending: list[tuple[str, Any]] = [("", config)]
    seen: set[int] = set()
    while pending:
        prefix, value = pending.pop()
        if isinstance(value, (dict, list)):
            if query in prefix:
                return True
            if id(value) in seen:
                continue
            seen.add(id(value))
            if isinstance(value, dict):
                pending.extend(
                    (f"{key}: ".casefold(), child) for key, child in value.items()
                )
            else:
                pending.extend(("", child) for child in value)
        else:
            text = "null" if value is None else str(value).casefold()
            if query in prefix + text:
                return True
    return False


async def _matches_in_home(
    hass: HomeAssistant, query: str
) -> AsyncIterator[tuple[str, str, Document]]:
    """Use only the sources available through the managed file explorer."""
    candidate = _candidate(query)
    for editor in (AUTOMATIONS, SCRIPTS):
        with suppress(NotEditableError):
            entities = await editor.async_files(hass)
            for entity_id, (key, item) in entities.items():
                if _matches(without_id(item), candidate):
                    with suppress(InvalidDraftError):
                        yield editor.kind.domain, entity_id, editor.document(key, item)
    for path in DASHBOARDS.paths(hass):
        with suppress(NotEditableError, InvalidDraftError):
            document = await DASHBOARDS.async_open(hass, path)
            if _matches(document.config, candidate):
                yield "dashboard", path, document


async def _search(hass: HomeAssistant, query: str) -> dict[str, Any]:
    """Mark results partial only when a matching document was omitted."""
    files = []
    remaining = _MAX_BYTES
    truncated = False
    async for kind, identifier, document in _matches_in_home(hass, query):
        if len(files) >= _MAX_FILES:
            truncated = True
            break
        file = {
            "kind": kind,
            "id": identifier,
            "key": document.key,
            "revision": document.revision,
            "config": document.config,
        }
        size = len(json.dumps(file)) + 1
        if size > remaining:
            truncated = True
            continue
        remaining -= size
        files.append(file)
    return {"files": files, "truncated": truncated}


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Search for a negotiated administrator session."""

    command = SEARCH
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, str.strip, vol.Length(min=1, max=200))
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session before returning configuration data."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await _search(hass, msg["query"])
            check()
            connection.send_result(msg["id"], result)

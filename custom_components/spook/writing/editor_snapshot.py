"""Read bounded snapshots of the managed documents available to the editor."""

from __future__ import annotations

from contextlib import suppress
import json
from typing import TYPE_CHECKING, Any

from ..dashboards.editor import DASHBOARDS
from .config_writing import without_id
from .managed_editor import AUTOMATIONS, SCRIPTS, InvalidDraftError, NotEditableError

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.core import HomeAssistant

    from .managed_editor import Document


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
    hass: HomeAssistant, query: str | None
) -> AsyncIterator[tuple[str, str, Document]]:
    """Use only the sources available through the managed file explorer."""
    candidate = _candidate(query) if query else None
    for editor in (AUTOMATIONS, SCRIPTS):
        with suppress(NotEditableError):
            entities = await editor.async_files(hass)
            for entity_id, (key, item) in entities.items():
                if candidate is None or _matches(without_id(item), candidate):
                    with suppress(InvalidDraftError):
                        yield editor.kind.domain, entity_id, editor.document(key, item)
    for path in DASHBOARDS.paths(hass):
        with suppress(NotEditableError, InvalidDraftError):
            document = await DASHBOARDS.async_open(hass, path)
            if candidate is None or _matches(document.config, candidate):
                yield "dashboard", path, document


async def async_snapshot(
    hass: HomeAssistant, *, max_files: int, max_bytes: int, query: str | None = None
) -> dict[str, Any]:
    """Mark results partial only when a matching document was omitted."""
    files = []
    remaining = max_bytes - len('{"files": [], "truncated": false}')
    truncated = False
    async for kind, identifier, document in _matches_in_home(hass, query):
        if len(files) >= max_files:
            truncated = True
            break
        file = {
            "kind": kind,
            "id": identifier,
            "key": document.key,
            "revision": document.revision,
            "config": document.config,
        }
        size = len(json.dumps(file)) + (2 if files else 0)
        if size > remaining:
            truncated = True
            continue
        remaining -= size
        files.append(file)
    return {"files": files, "truncated": truncated}

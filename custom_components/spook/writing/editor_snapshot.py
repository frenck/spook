"""Read bounded snapshots of the managed documents available to the editor."""

from __future__ import annotations

from decimal import Decimal
from itertools import batched
import json
import re
from typing import TYPE_CHECKING, Any

from ..dashboards.editor import DASHBOARDS
from .config_writing import ConfigConflictError, ConfigStorageError, without_id
from .managed_editor import (
    InvalidDraftError,
    NotEditableError,
    editors,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.core import HomeAssistant

    from .managed_editor import Document, Index, ManagedEditor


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
            if query in prefix or (
                not value
                and query in prefix + ("[]" if isinstance(value, list) else "{}")
            ):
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
            if (
                isinstance(value, str)
                and "\n" in value
                and any(query in prefix + marker for marker in ("|-", "|+", ">-", ">+"))
            ):
                return True
            # JavaScript omits leading zeros in exponents and may render
            # small numbers as decimal literals where Python uses an exponent.
            if isinstance(value, float) and "e" in text:
                normalized = re.sub(r"e([+-])0", r"e\1", text)
                if query in prefix + normalized or query in prefix + format(
                    Decimal(text), "f"
                ):
                    return True
    return False


type _File = tuple[dict[str, Any], int]


def _file(kind: str, identifier: str, document: Document) -> _File:
    """Size the same JSON the editor will receive."""
    file = {
        "kind": kind,
        "id": identifier,
        "key": document.key,
        "revision": document.revision,
        "config": document.config,
    }
    return file, len(json.dumps(file))


def _batch(
    editor: ManagedEditor,
    candidate: str | None,
    items: tuple[tuple[str, tuple[str, dict[str, Any]]], ...],
) -> list[_File | None]:
    """Scan detached configurations and compute their revisions off the event loop."""
    matches: list[_File | None] = []
    for entity_id, (key, item) in items:
        if candidate and not _matches(without_id(item), candidate):
            continue
        try:
            matches.append(
                _file(editor.kind.domain, entity_id, editor.document(key, item))
            )
        except InvalidDraftError:
            matches.append(None)
    return matches


def _skips_a_match(index: Index, candidate: str | None) -> bool:
    """Return whether one that shares its key would be in the result."""
    return any(
        not candidate or _matches(without_id(item), candidate)
        for _, twins in index.twins.values()
        for item in twins
    )


def _dashboard(path: str, document: Document, candidate: str | None) -> _File | None:
    if candidate and not _matches(document.config, candidate):
        return None
    return _file("dashboard", path, document)


async def _matches_in_home(
    hass: HomeAssistant, query: str | None, *, include_scenes: bool
) -> AsyncIterator[_File | None]:
    """Use only editable sources. A missing result marks an incomplete search."""
    candidate = _candidate(query) if query else None
    for editor in editors(include_scenes=include_scenes):
        try:
            index = await editor.async_index(hass)
        except NotEditableError, ConfigStorageError:
            yield None
            continue
        for batch in batched(index.files.items(), 32, strict=False):
            for match in await hass.async_add_executor_job(
                _batch, editor, candidate, batch
            ):
                yield match
        if await hass.async_add_executor_job(_skips_a_match, index, candidate):
            yield None
    for path in DASHBOARDS.paths(hass):
        try:
            document = await DASHBOARDS.async_open(hass, path)
        except NotEditableError:
            continue
        except ConfigConflictError, ConfigStorageError, InvalidDraftError:
            yield None
            continue
        if match := await hass.async_add_executor_job(
            _dashboard, path, document, candidate
        ):
            yield match


async def async_snapshot(
    hass: HomeAssistant,
    *,
    max_files: int,
    max_bytes: int,
    query: str | None = None,
    include_scenes: bool = False,
) -> dict[str, Any]:
    """Mark results partial only when a matching document was omitted."""
    files = []
    remaining = max_bytes - len('{"files": [], "truncated": false}')
    truncated = False
    async for match in _matches_in_home(hass, query, include_scenes=include_scenes):
        if match is None:
            truncated = True
            continue
        if len(files) >= max_files:
            truncated = True
            break
        file, size = match
        if files:
            size += 2
        if size > remaining:
            truncated = True
            continue
        remaining -= size
        files.append(file)
    return {"files": files, "truncated": truncated}

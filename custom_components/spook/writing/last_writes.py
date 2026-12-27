"""Remember who wrote a version of an automation, script, scene or dashboard.

VS Code shows that something changed elsewhere, and the first question then
is who did it. Home Assistant does not say, but Spook knows it of what went
through Spook itself: a tool an AI agent used, or a save from VS Code.

Only revisions are kept, never what was written. In memory and not for ever:
after a restart nobody knows anymore, and that is what VS Code hears.
"""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

# How many versions are remembered, over all items.
_REMEMBERED: Final = 500

# How far back one version knows it is the same writer. An agent that places
# cards one by one makes a version for each of them.
_SINCE: Final = 50


class Writer(StrEnum):
    """Who writes, as far as Spook knows for certain."""

    AGENT = "agent"
    VSCODE = "vscode"


@dataclass(frozen=True, slots=True)
class LastWrite:
    """Who wrote a version, and the versions they went on from.

    Everything between a version in `since` and this one was the same
    writer. A version that is not in there had somebody else in between.
    """

    by: Writer
    since: tuple[str, ...]


_WRITES: HassKey[dict[str, LastWrite]] = HassKey("spook_last_writes")

# With the task it was set in. A context is copied to everything a task
# starts: an automation that an agent reloaded would run on as that agent.
_WRITER: ContextVar[tuple[Writer, asyncio.Task[object] | None] | None] = ContextVar(
    "spook_writer", default=None
)


@contextmanager
def writing_as(writer: Writer) -> Iterator[None]:
    """Say who does the writes in here."""
    token = _WRITER.set((writer, asyncio.current_task()))
    try:
        yield
    finally:
        _WRITER.reset(token)


def _writer_now() -> Writer | None:
    """Return who is writing, None when Spook does not know."""
    if (writer := _WRITER.get()) is None or writer[1] is not asyncio.current_task():
        return None
    return writer[0]


@callback
def _forget_undone(writes: dict[str, LastWrite], revision: str) -> None:
    """Forget versions made from this one, which is what the home has now.

    Somebody put this one back since. When one of those versions returns, it
    is not the write that was remembered.
    """
    for undone in [key for key, write in writes.items() if revision in write.since]:
        del writes[undone]


@callback
def note_write(hass: HomeAssistant, before: str | None, after: str) -> None:
    """Remember who made this version out of the one before it."""
    if before == after:
        return

    writes = hass.data.setdefault(_WRITES, {})
    earlier = writes.get(before) if before is not None else None
    _forget_undone(writes, after)
    writes.pop(after, None)

    if (writer := _writer_now()) is None or before is None:
        return

    since = [before]
    if earlier is not None and earlier.by is writer:
        since += [revision for revision in earlier.since if revision != after]
    writes[after] = LastWrite(writer, tuple(since[:_SINCE]))

    if len(writes) > _REMEMBERED:
        del writes[next(iter(writes))]


@callback
def last_write(hass: HomeAssistant, revision: str) -> LastWrite | None:
    """Return who wrote the version the home has now, None when nobody knows."""
    writes = hass.data.setdefault(_WRITES, {})
    _forget_undone(writes, revision)
    return writes.get(revision)

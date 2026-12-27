"""Spook - Your homie. Which logs this home has, and the last lines of one.

With the Supervisor those are the logs of Home Assistant, the apps and the
system. They come through the client Home Assistant's own Supervisor
integration holds. Without the Supervisor there is one: the log file of Home
Assistant.

Nothing here logs anything. What it would write ends up in the log somebody
is reading.
"""

from __future__ import annotations

from collections import deque
from contextlib import aclosing
from enum import StrEnum, auto
import os
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any, Final

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import AddonState, LogFormat, LogsOptions, Plugin

from homeassistant.const import KEY_DATA_LOGGING, KEY_DATA_LOGGING_DISABLED_REASON
from homeassistant.helpers.hassio import is_hassio

from .apps import async_installed_apps, supervisor_client

if TYPE_CHECKING:
    from aiohasupervisor import ResponseLineIterator, SupervisorClient

    from homeassistant.core import HomeAssistant

CORE: Final = "core"
# What the source of an app starts with. Its slug comes after it.
APP: Final = "app:"
# The place of the apps in the list, for when the Supervisor does not name them.
APPS: Final = "apps"
_SYSTEM: Final = ("supervisor", "host", "dns", "audio", "multicast")

# The apps with a log worth a row: those that run, and those that failed to.
_WITH_LOG: Final = frozenset({AddonState.STARTUP, AddonState.STARTED, AddonState.ERROR})

_BLOCK: Final = 64 * 1024

# What a terminal takes for a color, a title or a link.
_ESCAPES = re.compile(
    r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])"
)
# Every other control character but the tab, and two that editors take for the
# end of a line.
_CONTROLS = re.compile(r"[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]")


class Reason(StrEnum):
    """Why there is no log to read."""

    DISABLED = auto()
    NO_FILE = auto()
    SLOW = auto()
    SUPERVISOR = auto()
    UNKNOWN = auto()


class LogRefusedError(Exception):
    """Spook cannot read this log, and why."""

    def __init__(self, reason: Reason) -> None:
        """Keep the reason, for the one who asked."""
        super().__init__(reason)
        self.reason = reason


class LogTail:
    """The last lines of a log, within a number of lines and of bytes."""

    def __init__(self, lines: int, size: int) -> None:
        """Start without any line."""
        self.lines = lines
        self.size = size
        # The log has lines from before these.
        self.more = False
        self._kept: deque[bytes] = deque()
        self._used = 0

    def add(self, line: str) -> None:
        """Take the next line, and drop the first ones when they no longer fit."""
        kept = _CONTROLS.sub("", _ESCAPES.sub("", line)).encode()
        self._kept.append(kept)
        self._used += len(kept) + 1

        while len(self._kept) > self.lines or self._used > self.size:
            self._used -= len(self._kept.popleft()) + 1
            self.more = True

    @property
    def text(self) -> str:
        """Return the lines that are left."""
        return b"\n".join(self._kept).decode()


async def async_list_logs(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Return the logs of this home, in the order of a list.

    One that cannot be read has a `missing` with the reason.
    """
    if not is_hassio(hass):
        try:
            _log_file(hass)
        except LogRefusedError as err:
            return [{"source": CORE, "missing": err.reason}]
        return [{"source": CORE}]

    apps: list[dict[str, Any]]
    try:
        installed = await async_installed_apps(supervisor_client(hass))
    except SupervisorError as err:
        apps = [{"source": APPS, "missing": _reason_of(err)}]
    else:
        apps = [
            {
                "source": APP + app.slug,
                "name": app.name,
                "failed": app.state == AddonState.ERROR,
            }
            for app in sorted(installed, key=lambda app: app.name.casefold())
            if app.state in _WITH_LOG
        ]
    return [{"source": CORE}, *apps, *({"source": source} for source in _SYSTEM)]


async def async_read_log(hass: HomeAssistant, source: str, tail: LogTail) -> None:
    """Read the end of a log. Raises LogRefusedError when it cannot."""
    if is_hassio(hass):
        try:
            await _async_read_supervisor(supervisor_client(hass), source, tail)
        except SupervisorError as err:
            raise LogRefusedError(_reason_of(err)) from err
        return

    if source != CORE:
        raise LogRefusedError(Reason.UNKNOWN)
    try:
        await hass.async_add_executor_job(read_log_file, _log_file(hass), tail)
    except OSError as err:
        raise LogRefusedError(Reason.NO_FILE) from err


def _reason_of(err: SupervisorError) -> Reason:
    """Tell a Supervisor that is slow from one that says no."""
    return Reason.SLOW if isinstance(err, TimeoutError) else Reason.SUPERVISOR


def _log_file(hass: HomeAssistant) -> Path:
    """Return where Home Assistant writes its log. It is the one that knows."""
    if path := hass.data.get(KEY_DATA_LOGGING):
        return Path(path)
    if KEY_DATA_LOGGING_DISABLED_REASON in hass.data:
        raise LogRefusedError(Reason.DISABLED)
    raise LogRefusedError(Reason.NO_FILE)


async def _async_read_supervisor(
    client: SupervisorClient, source: str, tail: LogTail
) -> None:
    """Read the lines the Supervisor sends, and keep no more than fit."""
    options = LogsOptions(
        # One more than fits tells if there is something before it.
        lines=tail.lines + 1,
        # Everything on the machine writes to this one, so it has to say who and
        # when. The others put a time in front of their lines themselves.
        format=LogFormat.VERBOSE if source == "host" else None,
        no_colors=True,
    )
    async with aclosing(await _async_open(client, source, options)) as stream:
        async for line in stream:
            tail.add(line)


async def _async_open(
    client: SupervisorClient, source: str, options: LogsOptions
) -> ResponseLineIterator:
    """Open a log of the fixed list, or that of an app that is installed."""
    match source:
        case "core":
            return await client.homeassistant.logs(options)
        case "supervisor":
            return await client.supervisor.logs(options)
        case "host":
            return await client.host.logs(options)
        case "dns" | "audio" | "multicast":
            return await client.plugins.logs(Plugin(source), options)

    if source.startswith(APP):
        for app in await async_installed_apps(client):
            if source == APP + app.slug:
                return await client.addons.addon_logs(app.slug, options)
    raise LogRefusedError(Reason.UNKNOWN)


def read_log_file(path: Path, tail: LogTail) -> None:
    """Read a file from its end, a block at a time, until there is enough."""
    blocks: deque[bytes] = deque()
    breaks = size = 0
    with path.open("rb") as file:
        start = file.seek(0, os.SEEK_END)
        while start and breaks <= tail.lines and size <= tail.size:
            end, start = start, max(0, start - _BLOCK)
            file.seek(start)
            block = file.read(end - start)
            blocks.appendleft(block)
            breaks += block.count(b"\n")
            size += len(block)

    lines = b"".join(blocks).removesuffix(b"\n").split(b"\n")
    if start:
        # The first one started before this block.
        del lines[0]
        tail.more = True
    for line in lines:
        tail.add(line.decode(errors="replace"))

"""Spook - Your homie. Listening to the logs of an ESPHome device.

Over the connection Home Assistant already has with the device, through
the API client ESPHome keeps on its config entry. The device sends its log
lines over that connection at the level last asked for on it, to every
listener at once. ESPHome itself listens there too, when its option to
show the device logs in the Home Assistant log is on. So once done, Spook
asks the device for the level ESPHome had, or for none at all: a device
left sending every debug line slows down for nothing.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import logging
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER
from ...house.integration_diagnostics import text_without_secrets

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from .devices import EsphomeDevice

# The levels of ESPHome's logger, by the numbers its API sends them as.
LOG_LEVELS: Final = {
    "error": 1,
    "warn": 2,
    "info": 3,
    "config": 4,
    "debug": 5,
    "verbose": 6,
    "very_verbose": 7,
}
_LOG_LEVEL_NONE: Final = 0

# How ESPHome picks the level for its own listener, from how verbose the
# Home Assistant log of its manager is. A copy of its mapping, in
# `homeassistant/components/esphome/manager.py`: importing it would need
# ESPHome's library. Anything not in here is the most verbose, as there.
_CORE_LOGGER: Final = "homeassistant.components.esphome.manager"
_CORE_LOG_LEVELS: Final = {
    logging.INFO: LOG_LEVELS["config"],
    logging.WARNING: LOG_LEVELS["warn"],
    logging.ERROR: LOG_LEVELS["error"],
    logging.CRITICAL: LOG_LEVELS["error"],
}

# Enough to see what goes on, and a device at very verbose can send
# hundreds of lines a second. Once there are this many, Spook stops
# listening: more would not fit in what a model reads anyway.
MAX_LINES: Final = 500
MAX_LINE_LENGTH: Final = 500

# ESPHome colours its log lines with ANSI escape codes, for a terminal.
_ANSI_ESCAPE: Final = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")

# The config entries Spook listens to right now. Two at once on the same
# connection would each set the level under the other.
_DATA_LISTENING: HassKey[set[str]] = HassKey("spook_esphome_logs_listening")


class AlreadyListeningError(Exception):
    """Spook already listens to the logs of this device."""


@dataclass(slots=True)
class Heard:
    """What a device logged while Spook listened."""

    lines: list[str] = field(default_factory=list)
    full: bool = False
    problem: str | None = None


def log_lines(message: Any) -> list[str]:
    """Return the lines of one log message, plain and without secrets.

    One message can carry several lines, like the configuration a device
    dumps.
    """
    if isinstance(message, bytes):
        text = message.decode("utf-8", "backslashreplace")
    else:
        text = str(message)

    lines: list[str] = []
    for raw in _ANSI_ESCAPE.sub("", text).splitlines():
        line = text_without_secrets(raw.rstrip())
        if not line:
            continue
        if len(line) > MAX_LINE_LENGTH:
            line = f"{line[:MAX_LINE_LENGTH]}…"
        lines.append(line)
    return lines


def core_log_level(entry: ConfigEntry[Any]) -> int:
    """Return the level ESPHome itself listens at on this device, or none."""
    if not entry.options.get("subscribe_logs"):
        return _LOG_LEVEL_NONE
    level = logging.getLogger(_CORE_LOGGER).getEffectiveLevel()
    return _CORE_LOG_LEVELS.get(level, LOG_LEVELS["very_verbose"])


@callback
def _ignore(_message: Any) -> None:
    """Take a log message, and do nothing with it."""


def _restore_level(client: Any, entry: ConfigEntry[Any]) -> None:
    """Ask the device for the level it was at before Spook listened.

    The request is what sets the level. The listener that comes with it is
    taken away again right away.
    """
    try:
        client.subscribe_logs(_ignore, log_level=core_log_level(entry))()
    # The connection can be gone by now, and ESPHome's library raises its
    # own errors for that. A new connection starts at ESPHome's own level.
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.debug(
            "Could not set the log level of %s back", entry.title, exc_info=True
        )


async def async_listen(
    hass: HomeAssistant,
    found: EsphomeDevice,
    *,
    seconds: float,
    level: int,
    dump_config: bool,
) -> Heard:
    """Listen to the logs of a device for a while, and return what it said.

    Raises AlreadyListeningError when Spook listens to this device already.
    """
    entry = found.entry
    client = found.runtime.client
    listening = hass.data.setdefault(_DATA_LISTENING, set())
    if entry.entry_id in listening:
        raise AlreadyListeningError
    listening.add(entry.entry_id)

    heard = Heard()
    enough = asyncio.Event()

    @callback
    def _on_log(message: Any) -> None:
        """Keep the lines of a log message, until there are enough."""
        if heard.full:
            return
        for line in log_lines(getattr(message, "message", b"")):
            if len(heard.lines) >= MAX_LINES:
                heard.full = True
                enough.set()
                return
            heard.lines.append(line)

    try:
        try:
            unsubscribe = client.subscribe_logs(
                _on_log, log_level=level, dump_config=dump_config
            )
        # Private: the API client is ESPHome's own, and raises its library's
        # errors when the connection is not there.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            heard.problem = f"Could not listen to the device's logs: {err!r}"
            return heard

        try:
            async with asyncio.timeout(seconds):
                await enough.wait()
        except TimeoutError:
            pass
        finally:
            unsubscribe()
            _restore_level(client, entry)
    finally:
        listening.discard(entry.entry_id)

    return heard

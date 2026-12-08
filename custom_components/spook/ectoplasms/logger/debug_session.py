"""Spook - Your homie. Debug logging an agent turns up, and that turns down.

Debug logging that is forgotten fills a disk. So everything a session turns
up is put back by the session itself: when its time is up, when the agent
stops it, and when Spook unloads. Nobody has to remember.

One session per Home Assistant. Starting again extends it, for the loggers
already in it and for new ones alike, with the one capturing handler.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta
import logging
from typing import TYPE_CHECKING, Any, override

from homeassistant.components.logger.helpers import (
    DATA_LOGGER,
    get_integration_loggers,
)
from homeassistant.core import callback
from homeassistant.helpers.event import async_call_later
from homeassistant.loader import IntegrationNotFound, async_get_integration
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ...house.integration_diagnostics import text_without_secrets
from ...llm_tools.base import async_on_put_away

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.util.json import JsonObjectType

DEFAULT_MINUTES = 5
MAX_MINUTES = 30

# What is kept in memory, at most. The oldest lines go first, and are
# counted, so a reader knows something is missing.
MAX_LINES = 2000
MAX_SIZE = 1_000_000

# A single line can be a whole payload dumped by a library.
MAX_MESSAGE = 1000
MAX_EXCEPTION = 2000

DATA_DEBUG_SESSION: HassKey[DebugSession] = HassKey("spook_debug_session")

_EXCEPTION_FORMATTER = logging.Formatter()


def _truncate(text: str, limit: int) -> str:
    """Return the text, cut short with a marker when it is too long."""
    if len(text) <= limit:
        return text
    return f"{text[:limit]}... ({len(text) - limit} more characters)"


def _set_level(logger: logging.Logger, level: int) -> None:
    """Set a level, past the guard of the logger integration.

    The logger integration makes loggers ignore a plain setLevel for a name
    it has a level for. This is how it sets one itself.
    """
    getattr(logger, "orig_setLevel", logger.setLevel)(level)


def _record_key(record: logging.LogRecord) -> tuple[Any, ...]:
    """Return what tells one log record from another, without keeping it.

    The id alone is not enough: once a record is gone, a new one can get
    the same id. Together with when, where and by which thread it was
    made, it takes two records of the same line in the same nanosecond.
    """
    return (
        id(record),
        record.created,
        record.name,
        record.pathname,
        record.lineno,
        record.thread,
    )


@dataclass(slots=True)
class CapturedLine:
    """One line of the log, as it was captured."""

    number: int
    time: datetime
    logger: str
    level: str
    message: str
    exception: str | None

    @property
    def size(self) -> int:
        """Return about how much memory the text takes."""
        return len(self.logger) + len(self.message) + len(self.exception or "")

    def as_dict(self) -> JsonObjectType:
        """Return the line as a model gets to see it."""
        line: JsonObjectType = {
            "number": self.number,
            "time": self.time.isoformat(),
            "logger": self.logger,
            "level": self.level,
            "message": self.message,
        }
        if self.exception is not None:
            line["exception"] = self.exception
        return line


class CaptureHandler(logging.Handler):
    """Keep what the loggers of a session log, in memory, capped.

    One handler, on every logger of the session. A logger below another one
    in the session hands its record to both: it is kept once.
    """

    def __init__(self, last_number: int = 0) -> None:
        """Start with nothing kept, numbering on from an earlier session.

        A marker a model kept from that one then does not hide new lines.
        """
        super().__init__(logging.DEBUG)
        self.lines: deque[CapturedLine] = deque()
        self.size = 0
        self.dropped = 0
        self.first_number = last_number + 1
        self.last_number = last_number
        # The records seen last, by a small key, not the records themselves:
        # those hold their arguments and traceback, which can be large.
        # Python hands a record to the handlers of each logger up the tree
        # in turn, so a second look is right after.
        self._recent: deque[tuple[Any, ...]] = deque(maxlen=16)

    @override
    def emit(self, record: logging.LogRecord) -> None:
        """Keep the line, and drop the oldest when there is too much.

        Called with the handler's lock held, from whatever thread logged.
        """
        if (key := _record_key(record)) in self._recent:
            return
        self._recent.append(key)

        try:
            message = record.getMessage()
        # A broken format string in a library is no reason to lose the line.
        except Exception:  # noqa: BLE001 # pylint: disable=broad-exception-caught
            message = str(record.msg)

        exception = None
        if record.exc_info:
            exception = _EXCEPTION_FORMATTER.formatException(record.exc_info)
        elif record.exc_text:
            exception = record.exc_text

        # Debug lines are where a library logs the request it sends, login
        # and token included. Cleaned before it is cut, so a secret is never
        # half shown.
        self.last_number += 1
        line = CapturedLine(
            number=self.last_number,
            time=dt_util.utc_from_timestamp(record.created),
            logger=record.name,
            level=record.levelname,
            message=_truncate(text_without_secrets(message), MAX_MESSAGE),
            exception=None
            if exception is None
            else _truncate(text_without_secrets(exception), MAX_EXCEPTION),
        )
        self.lines.append(line)
        self.size += line.size

        while len(self.lines) > MAX_LINES or self.size > MAX_SIZE:
            self.size -= self.lines.popleft().size
            self.dropped += 1

    def read(self, since: int, limit: int) -> tuple[list[CapturedLine], int, int]:
        """Return the oldest lines after a line number, how many are left.

        And how many after that number were dropped before anyone read them.
        """
        # Lines come in from other threads while this reads.
        with self.lock:  # type: ignore[union-attr]
            after = [line for line in self.lines if line.number > since]
            oldest = self.lines[0].number if self.lines else self.last_number + 1
        missed = max(0, oldest - max(since + 1, self.first_number))
        return after[:limit], max(0, len(after) - limit), missed


@dataclass(slots=True)
class _Before:
    """What a logger had before the session turned it up."""

    level: int
    #: The level the logger integration had for it, None when it had none.
    #: The same value at the end means nobody touched it in between.
    override: int | None


class DebugSession:
    """Debug logging on some loggers for a while, and the lines it brought."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with nothing turned up."""
        self.hass = hass
        self.handler = CaptureHandler()
        self.ends: datetime | None = None
        self.ended: datetime | None = None
        self.restored: list[JsonObjectType] = []
        self._before: dict[str, _Before] = {}
        self._cancel_timer: CALLBACK_TYPE | None = None

    @property
    def active(self) -> bool:
        """Return whether loggers are turned up right now."""
        return bool(self._before)

    @property
    def loggers(self) -> list[str]:
        """Return the loggers turned up right now."""
        return sorted(self._before)

    def _override(self, name: str) -> int | None:
        """Return the level the logger integration has for a logger."""
        if (logger_data := self.hass.data.get(DATA_LOGGER)) is None:
            return None
        return logger_data.overrides.get(name)

    def _changed_since(self, name: str) -> bool:
        """Return whether someone else set this logger's level meanwhile.

        The session left it at debug, with the logger integration's level
        for it as it was. Anything else was not the session.
        """
        before = self._before[name]
        return (
            logging.getLogger(name).level != logging.DEBUG
            or self._override(name) != before.override
        )

    @callback
    def async_start(self, names: set[str], minutes: float) -> list[str]:
        """Turn the loggers up, and have them turned down again later.

        Returns the loggers new to this session. A logger already in it gets
        more time, and no second handler.
        """
        if not self.active:
            # A new session: the lines of the last one are of no use now.
            self.handler = CaptureHandler(self.handler.last_number)
            self.ended = None
            self.restored = []

        added = []
        for name in sorted(names):
            logger = logging.getLogger(name)

            # Python adds a handler a logger already has only once.
            logger.addHandler(self.handler)

            # Someone set this logger themselves since the session turned it
            # up. Their level wins: it is not turned up again, and the end
            # of the session leaves it as it is.
            if name in self._before:
                if not self._changed_since(name):
                    _set_level(logger, logging.DEBUG)
                continue

            added.append(name)
            self._before[name] = _Before(logger.level, self._override(name))
            _set_level(logger, logging.DEBUG)

        ends = dt_util.utcnow() + timedelta(minutes=minutes)
        if self.ends is None or ends > self.ends:
            self.ends = ends
            if self._cancel_timer is not None:
                self._cancel_timer()
            self._cancel_timer = async_call_later(
                self.hass, ends - dt_util.utcnow(), self._async_time_is_up
            )

        return added

    @callback
    def _async_time_is_up(self, _now: datetime) -> None:
        """Turn everything down, the time is up."""
        self._cancel_timer = None
        self.async_stop()

    @callback
    def async_stop(self) -> list[JsonObjectType]:
        """Turn every logger back to what it was, and say what was restored.

        A level someone else set while the session ran wins: that logger is
        left as it is, and only the handler comes off.
        """
        if self._cancel_timer is not None:
            self._cancel_timer()
            self._cancel_timer = None

        restored: list[JsonObjectType] = []
        for name in sorted(self._before):
            logger = logging.getLogger(name)
            logger.removeHandler(self.handler)

            before = self._before[name]
            if self._changed_since(name):
                restored.append(
                    {
                        "logger": name,
                        "restored": False,
                        "level": logging.getLevelName(logger.level),
                        "note": "Set by someone else meanwhile, left as it is.",
                    }
                )
                continue

            _set_level(logger, before.level)
            restored.append(
                {
                    "logger": name,
                    "restored": True,
                    "level": logging.getLevelName(before.level),
                }
            )

        if self._before:
            self.ended = dt_util.utcnow()
            self.restored = restored
        self._before.clear()
        self.ends = None
        return restored


@callback
def async_debug_session(hass: HomeAssistant) -> DebugSession:
    """Return the debug session, made the first time one is asked for.

    Turned down when Spook's tools are put away, so an unloaded Spook leaves
    nothing turned up behind.
    """
    if (session := hass.data.get(DATA_DEBUG_SESSION)) is None:
        session = hass.data[DATA_DEBUG_SESSION] = DebugSession(hass)

        @callback
        def _async_put_away() -> None:
            hass.data.pop(DATA_DEBUG_SESSION, None)
            session.async_stop()

        async_on_put_away(hass, _async_put_away)
    return session


class UnknownIntegrationError(Exception):
    """An integration that Home Assistant does not know."""


async def async_loggers_of(hass: HomeAssistant, domain: str) -> set[str]:
    """Return the loggers of an integration, as the logger integration has them.

    A typo would otherwise turn up a logger nothing ever logs to.
    """
    try:
        await async_get_integration(hass, domain)
    except IntegrationNotFound as err:
        raise UnknownIntegrationError(domain) from err
    return await get_integration_loggers(hass, domain)


def session_state(session: DebugSession) -> dict[str, Any]:
    """Return where the session stands, for a model to read."""
    return {
        "active": session.active,
        "loggers": session.loggers,
        "ends": None if session.ends is None else session.ends.isoformat(),
    }

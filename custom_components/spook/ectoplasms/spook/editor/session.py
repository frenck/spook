"""One editor negotiation belongs to one connection and one load of Spook."""

from __future__ import annotations

from abc import abstractmethod
import asyncio
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.exceptions import Unauthorized

from ....base.websocket import (
    DATA_WEBSOCKET_COMMANDS,
    AbstractSpookWebSocketCommand,
)
from ....writing.config_writing import ConfigConflictError, ConfigStorageError
from ....writing.managed_editor import (
    InvalidDraftError,
    NotEditableError,
)
from .capabilities import capabilities

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


_SESSION: Final = object()


@dataclass(slots=True)
class _Session:
    """Home Assistant removes connection subscriptions on disconnect or revocation."""

    commands: object
    debug_stops: set[Callable[[], None]] = field(default_factory=set)
    # A log can be large. An editor reads one at a time.
    log_turn: asyncio.Lock = field(default_factory=asyncio.Lock)

    def __call__(self) -> None:
        """Nothing else needs releasing when the connection drops this session."""


def _end_session(connection: ActiveConnection) -> None:
    """Release listeners when a new handshake replaces their agreement."""
    previous = connection.subscriptions.pop(_SESSION, None)
    if isinstance(previous, _Session):
        for stop in tuple(previous.debug_stops):
            stop()


def negotiate(
    hass: HomeAssistant, connection: ActiveConnection, protocol: int | None
) -> list[str]:
    """Replace any previous negotiation, even if the new one failed."""
    _end_session(connection)
    if protocol is None:
        return []
    commands = hass.data[DATA_WEBSOCKET_COMMANDS]
    connection.subscriptions[_SESSION] = _Session(commands)
    return capabilities(commands)


class _NegotiationRequiredError(Exception):
    """The editor and this load of Spook have no agreement."""


def current_session(
    hass: HomeAssistant, connection: ActiveConnection
) -> _Session | None:
    """Identify this connection's agreement with the current load of Spook."""
    session = connection.subscriptions.get(_SESSION)
    if isinstance(session, _Session) and session.commands is hass.data.get(
        DATA_WEBSOCKET_COMMANDS
    ):
        return session
    return None


@contextmanager
def editor_request(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> Iterator[Callable[[], None]]:
    """Check access now and again at the point of use after waiting."""
    session = current_session(hass, connection)

    def check() -> None:
        if not connection.user.is_admin:
            raise Unauthorized
        if session is None or current_session(hass, connection) is not session:
            raise _NegotiationRequiredError

    try:
        yield check
    except _NegotiationRequiredError:
        connection.send_error(
            msg_id, "negotiation_required", "Check editor compatibility again."
        )
    except ConfigConflictError:
        connection.send_error(
            msg_id, "conflict", "This document has changed since it was opened."
        )
    except InvalidDraftError as err:
        connection.send_error(msg_id, "invalid_config", str(err))
    except NotEditableError as err:
        connection.send_error(msg_id, "not_editable", str(err))
    except ConfigStorageError as err:
        connection.send_error(msg_id, "storage_error", str(err))


# pylint: disable-next=too-few-public-methods
class EditorCommand(AbstractSpookWebSocketCommand):
    """Look something up for an editor.

    Access is checked before that, and again before the answer goes out:
    somebody can lose their rights while Spook waits for something.

    Only for commands that change nothing. After a change, the second check
    would say it was refused while it was made. Those use `editor_request`
    themselves, and so does what does more than wait, look and answer.
    """

    @abstractmethod
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return the answer. Only an editor that still has access gets it."""

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the answer to an editor that has access before and after it."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            answer = await self.async_answer(hass, msg)
            check()
            connection.send_result(msg["id"], answer)

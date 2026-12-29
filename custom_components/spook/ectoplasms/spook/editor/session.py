"""One editor negotiation belongs to one connection and one load of Spook."""

from __future__ import annotations

from abc import abstractmethod
import asyncio
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from ....base.settings import SIGNAL_SETTINGS_CHANGED
from ....base.websocket import (
    DATA_WEBSOCKET_COMMANDS,
    AbstractSpookWebSocketCommand,
)
from ....writing.config_writing import ConfigConflictError, ConfigStorageError
from ....writing.managed_editor import (
    InvalidDraftError,
    NotEditableError,
)
from .access import from_home_network, refusal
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
    # Whether the editor connected from the home's own network. Known only
    # while the handshake runs, so it is kept.
    home_network: bool = False
    debug_stops: set[Callable[[], None]] = field(default_factory=set)
    # A log can be large. An editor reads one at a time.
    log_turn: asyncio.Lock = field(default_factory=asyncio.Lock)
    stop_following: Callable[[], None] = lambda: None

    def __call__(self) -> None:
        """Stop following where VS Code may connect from, for a connection that went."""
        self.stop_following()


def _end_session(connection: ActiveConnection) -> None:
    """Release listeners when a new handshake replaces their agreement."""
    previous = connection.subscriptions.pop(_SESSION, None)
    if isinstance(previous, _Session):
        previous.stop_following()
        for stop in tuple(previous.debug_stops):
            stop()


def _hang_up(connection: ActiveConnection) -> None:
    """Close the connection of an editor that may no longer connect.

    Closed, not only the agreement ended: what the editor follows of Home
    Assistant itself, like the states of entities, ends with it. The editor
    then connects again, and hears why it may not.

    Home Assistant has no public way to close a connection. A revoked token
    closes it like this. Without it, every subscription of the connection
    ends, and nothing goes out on it anymore.
    """
    # pylint: disable-next=protected-access
    if callable(close := getattr(connection, "_cancel_ws", None)):
        close()
        return

    connection.async_handle_close()


def negotiate(
    hass: HomeAssistant, connection: ActiveConnection, protocol: int | None
) -> list[str]:
    """Replace any previous negotiation, even if the new one failed.

    Only while the handshake runs: where the editor connects from is read
    from what the handshake runs in.
    """
    _end_session(connection)
    if protocol is None:
        return []

    commands = hass.data[DATA_WEBSOCKET_COMMANDS]
    session = _Session(commands, home_network=from_home_network(connection))

    @callback
    def _async_follow_access() -> None:
        """End the session the moment where VS Code may connect from leaves it out."""
        if refusal(hass, home_network=session.home_network) is None:
            return

        if connection.subscriptions.get(_SESSION) is session:
            _end_session(connection)
            _hang_up(connection)

    session.stop_following = async_dispatcher_connect(
        hass, SIGNAL_SETTINGS_CHANGED, _async_follow_access
    )
    connection.subscriptions[_SESSION] = session
    return capabilities(commands)


class _NegotiationRequiredError(Exception):
    """The editor and this load of Spook have no agreement."""


def current_session(
    hass: HomeAssistant, connection: ActiveConnection
) -> _Session | None:
    """Identify this connection's agreement with the current load of Spook."""
    session = connection.subscriptions.get(_SESSION)
    if (
        isinstance(session, _Session)
        and session.commands is hass.data.get(DATA_WEBSOCKET_COMMANDS)
        # Also before the connection closed: a write that waited never lands.
        and refusal(hass, home_network=session.home_network) is None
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

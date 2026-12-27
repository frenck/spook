"""Read the last lines of a log."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......system.logs import LogRefusedError, LogTail, Reason, async_read_log
from ....editor.capabilities import LOG_READ
from ....editor.session import current_session, editor_request

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Lines, and bytes of text.
RECENT: Final = (2_000, 1024 * 1024)
EARLIER: Final = (20_000, 5 * 1024 * 1024)

# Seconds, with the wait for another read. VS Code itself waits 30.
TIME_LIMIT: Final = 20


@contextmanager
def _while_connected(connection: ActiveConnection, msg_id: int) -> Iterator[None]:
    """Cancel this request when its connection goes. Home Assistant does not."""
    task = asyncio.current_task()
    connection.subscriptions[msg_id] = lambda: task and task.cancel()
    try:
        yield
    finally:
        connection.subscriptions.pop(msg_id, None)


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read the end of one log, and with `earlier` more of it."""

    command = LOG_READ
    admin_only = True
    schema = {
        # Not checked against the list here. Home Assistant writes a message
        # with the wrong format to its log, and that can be the one asked for.
        vol.Required("source"): vol.All(str, vol.Length(max=255)),
        vol.Optional("earlier", default=False): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the lines, or with why there are none."""
        msg_id = msg["id"]
        with editor_request(hass, connection, msg_id) as check:
            check()
            if (session := current_session(hass, connection)) is None:
                return

            tail = LogTail(*(EARLIER if msg["earlier"] else RECENT))
            answer: dict[str, Any]
            try:
                with _while_connected(connection, msg_id):
                    async with asyncio.timeout(TIME_LIMIT), session.log_turn:
                        await async_read_log(hass, msg["source"], tail)
                answer = {"text": tail.text, "more": tail.more}
            except LogRefusedError as err:
                answer = {"refused": err.reason}
            except TimeoutError:
                answer = {"refused": Reason.SLOW}

            check()
            connection.send_result(msg_id, answer)

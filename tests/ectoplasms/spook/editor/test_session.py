"""An answer is for whoever still has access when it is ready."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override
from unittest.mock import MagicMock

import pytest

from homeassistant.exceptions import Unauthorized

from custom_components.spook.base.settings import VSCODE_ACCESS, async_get_settings
from custom_components.spook.base.websocket import DATA_WEBSOCKET_COMMANDS
from custom_components.spook.ectoplasms.spook.editor.session import (
    EditorCommand,
    current_session,
    negotiate,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


@pytest.fixture(name="connection")
def fixture_connection(hass: HomeAssistant) -> MagicMock:
    """Return the connection of an administrator whose editor negotiated."""
    hass.data[DATA_WEBSOCKET_COMMANDS] = {}
    connection = MagicMock(subscriptions={}, remote="192.168.1.20")
    connection.user.is_admin = True
    negotiate(hass, connection, 1)
    return connection


def _command(meanwhile: Callable[[], object]) -> EditorCommand:
    """Return a command during which something else happens."""

    # pylint: disable-next=too-few-public-methods
    class Command(EditorCommand):
        """Look up something private."""

        command = "spook/editor/test"
        admin_only = True

        @override
        async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
            meanwhile()
            return "private"

    return Command()


async def test_who_keeps_access_gets_the_answer(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """Nothing happened meanwhile, so the answer goes out."""
    await _command(lambda: None).async_handle(hass, connection, {"id": 7})

    connection.send_result.assert_called_once_with(7, "private")


async def test_who_loses_their_rights_meanwhile_gets_no_answer(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """Home Assistant turns this into its usual unauthorized error."""

    def lose_rights() -> None:
        connection.user.is_admin = False

    with pytest.raises(Unauthorized):
        await _command(lose_rights).async_handle(hass, connection, {"id": 7})

    connection.send_result.assert_not_called()


async def test_a_new_handshake_meanwhile_ends_the_request(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """The answer was for the agreement that was there before."""
    command = _command(lambda: negotiate(hass, connection, 1))

    await command.async_handle(hass, connection, {"id": 7})

    connection.send_result.assert_not_called()
    assert connection.send_error.call_args.args[:2] == (7, "negotiation_required")


def _set_access(hass: HomeAssistant, access: str) -> None:
    """Pick where VS Code may connect from, like the panel does."""
    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: access})


def _hang_up(connection: MagicMock) -> MagicMock:
    """Return what closes the socket of a connection, as Home Assistant has it."""
    return connection._cancel_ws  # noqa: SLF001 # pylint: disable=protected-access


async def test_nowhere_ends_the_session_and_hangs_up(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """The socket closes, so what the editor follows of Home Assistant ends too."""
    debug_stop = MagicMock()
    session = current_session(hass, connection)
    assert session is not None
    session.debug_stops.add(debug_stop)

    _set_access(hass, "nowhere")
    await hass.async_block_till_done()

    assert current_session(hass, connection) is None
    debug_stop.assert_called_once_with()
    _hang_up(connection).assert_called_once_with()

    # Once is enough: the session is gone, another change finds nothing.
    _set_access(hass, "home_network")
    await hass.async_block_till_done()
    _hang_up(connection).assert_called_once_with()


async def test_without_a_way_to_hang_up_nothing_goes_out_anymore(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """Like a Home Assistant that closes connections another way."""
    connection._cancel_ws = None  # noqa: SLF001 # pylint: disable=protected-access

    _set_access(hass, "nowhere")
    await hass.async_block_till_done()

    assert current_session(hass, connection) is None
    connection.async_handle_close.assert_called_once_with()


async def test_the_home_network_keeps_an_editor_of_the_home_network(
    hass: HomeAssistant,
) -> None:
    """Only an editor from outside goes, the other keeps its session."""
    _set_access(hass, "anywhere")
    hass.data[DATA_WEBSOCKET_COMMANDS] = {}
    inside = MagicMock(subscriptions={}, remote="192.168.1.20")
    outside = MagicMock(subscriptions={}, remote="203.0.113.9")
    for connection in (inside, outside):
        connection.user.is_admin = True
        negotiate(hass, connection, 1)

    _set_access(hass, "home_network")
    await hass.async_block_till_done()

    assert current_session(hass, inside) is not None
    _hang_up(inside).assert_not_called()
    assert current_session(hass, outside) is None
    _hang_up(outside).assert_called_once_with()


async def test_a_change_of_where_vscode_connects_from_meanwhile_ends_the_request(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """A write that waited checks again at the point of use, and never lands."""
    command = _command(lambda: _set_access(hass, "nowhere"))

    await command.async_handle(hass, connection, {"id": 7})

    connection.send_result.assert_not_called()
    assert connection.send_error.call_args.args[:2] == (7, "negotiation_required")


async def test_a_connection_that_went_stops_following_the_setting(
    hass: HomeAssistant, connection: MagicMock
) -> None:
    """Home Assistant ends every subscription of a connection that closes."""
    for unsubscribe in connection.subscriptions.values():
        unsubscribe()

    _set_access(hass, "nowhere")
    await hass.async_block_till_done()

    _hang_up(connection).assert_not_called()

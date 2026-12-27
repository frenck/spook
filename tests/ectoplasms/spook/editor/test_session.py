"""An answer is for whoever still has access when it is ready."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override
from unittest.mock import MagicMock

import pytest

from homeassistant.exceptions import Unauthorized

from custom_components.spook.base.websocket import DATA_WEBSOCKET_COMMANDS
from custom_components.spook.ectoplasms.spook.editor.session import (
    EditorCommand,
    negotiate,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


@pytest.fixture(name="connection")
def fixture_connection(hass: HomeAssistant) -> MagicMock:
    """Return the connection of an administrator whose editor negotiated."""
    hass.data[DATA_WEBSOCKET_COMMANDS] = {}
    connection = MagicMock(subscriptions={})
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

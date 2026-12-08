"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....happiness.timeline import DATA_HAPPINESS_TIMELINE

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List what moved Spook's happiness, and why.

    For administrators only, like the happiness itself: a move names the
    checks behind it, like a leaked password.
    """

    command = "spook/happiness/list_moves"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every move that is kept, the oldest first.

        Not followed live: `spook/happiness/subscribe` sends an event for
        every move, and the move is noted before that event goes out. Ask
        again on it.
        """
        if (timeline := hass.data.get(DATA_HAPPINESS_TIMELINE)) is None:
            # Called in the moment Spook sets up.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        connection.send_result(msg["id"], {"moves": timeline.async_moves()})

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....happiness.things import async_describe_things

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List what Spook's happiness costs per thing, and why.

    For administrators only, like the happiness itself: it names every
    automation, dashboard and entity something is wrong with.
    """

    command = "spook/happiness/list_things"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every thing a scored rule of Spook's has an issue on.

        Not followed live: ask again on an event of
        `spook/happiness/subscribe`, like the moves.
        """
        connection.send_result(msg["id"], {"things": async_describe_things(hass)})

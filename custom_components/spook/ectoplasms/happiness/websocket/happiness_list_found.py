"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....happiness.found import async_describe_found

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List the devices and integrations behind the checks of the happiness.

    For administrators only, like the happiness itself.
    """

    command = "spook/happiness/list_found"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what each check found, by the key of the check.

        Not followed live: ask again on an event of
        `spook/happiness/subscribe`. One is sent for a thing that takes the
        place of another too, with the number where it was.
        """
        connection.send_result(msg["id"], {"found": async_describe_found(hass)})

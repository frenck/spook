"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....house.outside import async_places

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List the floors and areas, with which of them are outside.

    For administrators only, like the setting it shows.
    """

    command = "spook/places/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the floors and the areas, in Home Assistant's order.

        A floor has `outside`. An area has `outside`, and `outside_from`:
        `area` when it was marked itself, `floor` when its floor was, null
        when it is not outside.
        """
        connection.send_result(msg["id"], async_places(hass))

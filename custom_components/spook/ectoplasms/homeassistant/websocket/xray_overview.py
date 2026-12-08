"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_get_xray, async_overview

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show the whole home in X-ray: floors, areas and every device.

    For administrators only: how a home hangs together says a lot about it.
    """

    command = "spook/xray/overview"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the floors, the areas, a row per device, and counts.

        Each area lists its devices by ID. Devices without an area are in
        `no_room`, services without one in `services`. Ask again on a tick
        of `spook/xray/subscribe`.
        """
        model = await async_get_xray(hass).async_index()
        connection.send_result(msg["id"], async_overview(hass, model))

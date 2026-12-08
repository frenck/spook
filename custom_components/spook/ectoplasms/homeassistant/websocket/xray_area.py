"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.model import async_area, async_get_xray

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show one area in X-ray: its devices, and what links them elsewhere.

    For administrators only, like the overview.
    """

    command = "spook/xray/area"
    admin_only = True
    schema = {vol.Required("area_id"): vol.Any(str, None)}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the area, its devices and their main entities, and links.

        An `area_id` of null is the devices in no room yet. The links are
        the ones that leave the area: a device here that connects through a
        hub elsewhere, or the other way around, a part of a device in
        another room, or the same physical thing seen by another integration.
        """
        model = await async_get_xray(hass).async_index()
        if (area := async_area(hass, model, msg["area_id"])) is None:
            connection.send_error(
                msg["id"], ERR_NOT_FOUND, f"There is no area {msg['area_id']!r}."
            )
            return

        connection.send_result(msg["id"], area)

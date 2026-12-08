"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.local_icon_writing import LocalIconWriteError, async_delete_local_icon

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Remove the file of a `my:` icon from `spook/icons/`.

    What still has its name draws nothing after, and the unknown icon
    repairs say where. The panel asks first.
    """

    command = "spook/local_icons/delete"
    admin_only = True
    schema = {vol.Required("name"): str}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Remove it. Fails with `not_found` or `not_written`, and why."""
        try:
            await async_delete_local_icon(hass, msg["name"])
        except LocalIconWriteError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"])

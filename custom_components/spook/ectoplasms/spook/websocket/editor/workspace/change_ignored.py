"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import CHANGE_IGNORED
from ....editor.ignored import async_ignore_for_all
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Ignore what is missing in an item for the whole home, or stop that."""

    command = CHANGE_IGNORED
    admin_only = True
    schema = {
        vol.Required("issue_id"): vol.All(str, vol.Length(min=1)),
        # Everything that goes quiet, as whoever decided was told.
        vol.Required("findings"): [str],
        vol.Required("ignored"): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Change it when it is still what somebody was asked about."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            async_ignore_for_all(
                hass, msg["issue_id"], msg["findings"], ignored=msg["ignored"]
            )
            connection.send_result(msg["id"], {"ignored": msg["ignored"]})

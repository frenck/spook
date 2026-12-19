"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.icons import icon_options
from ....editor.session import ICON_OPTIONS, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Read the registry icon override for one managed document."""

    command = ICON_OPTIONS
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Require a compatible editor on the authenticated connection."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            options = await icon_options(hass, msg["entity_id"])
            check()
            connection.send_result(msg["id"], options)

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ......base.websocket import AbstractSpookWebSocketCommand
from ......icons.editor_icons import ICON_ID
from ....editor.capabilities import CHANGE_ICON
from ....editor.icons import change_icon
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_ICON = vol.All(str, vol.Match(ICON_ID), cv.icon)


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change one managed document's registry icon override."""

    command = CHANGE_ICON
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
        vol.Required("key"): str,
        vol.Required("revision"): str,
        vol.Required("registry_id"): str,
        vol.Required("current"): vol.Any(None, str),
        vol.Required("icon"): vol.Any(None, _ICON),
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
            await change_icon(hass, msg, check)
            connection.send_result(
                msg["id"], {"entity_id": msg["entity_id"], "icon": msg["icon"]}
            )

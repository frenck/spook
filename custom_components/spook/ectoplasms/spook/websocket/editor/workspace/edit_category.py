"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.capabilities import EDIT_CATEGORY
from ....editor.categories import edit_category
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Edit a category or remove an empty one."""

    command = EDIT_CATEGORY
    admin_only = True
    schema = {
        vol.Required("scope"): vol.In(("automation", "script")),
        vol.Required("category_id"): str,
        vol.Required("name"): str,
        vol.Required("icon"): vol.Any(None, str),
        vol.Required("change"): vol.In(("rename", "icon", "delete")),
        vol.Required("value"): vol.Any(None, str),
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
            connection.send_result(msg["id"], edit_category(hass, msg))

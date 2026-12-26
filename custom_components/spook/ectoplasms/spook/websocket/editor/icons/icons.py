"""Names for editor completion, and drawings for individual previews."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......icons.editor_icons import ICON_ID, async_catalog, async_drawings
from ....editor.capabilities import ICONS
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Offer the icons available to this editor's user."""

    command = ICONS
    admin_only = True
    schema = {
        vol.Optional("names"): vol.All(
            [vol.All(str, vol.Match(ICON_ID))], vol.Length(min=1, max=64)
        )
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Read the catalog or only the drawings the editor asked for."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            user_id = connection.user.id
            if "names" in msg:
                result = await async_drawings(hass, user_id, msg["names"])
            else:
                result = await async_catalog(hass, user_id)
            check()
            connection.send_result(msg["id"], result)

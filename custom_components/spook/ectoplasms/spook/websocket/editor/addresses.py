"""Tell an editor which home this is, and where else it can be reached."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import instance_id

from .....base.websocket import AbstractSpookWebSocketCommand
from ...editor.addresses import async_starts, own_addresses
from ...editor.session import ADDRESSES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Say who this home is to a negotiated administrator session."""

    command = ADDRESSES
    admin_only = True
    schema = {
        # The last start an editor saw of the home it thinks this is.
        vol.Optional("seen"): vol.All(str, vol.Match(r"^[0-9a-f]{32}\Z")),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Only answer about the one start that was asked for."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            home = await instance_id.async_get(hass)
            starts = await async_starts(hass)
            check()
            result: dict[str, Any] = {
                "id": home,
                "start": starts.ids[-1],
                "addresses": own_addresses(hass),
            }
            if "seen" in msg and starts.readable:
                result["knows"] = msg["seen"] in starts.ids
            connection.send_result(msg["id"], result)

"""Say how one run ended, with its errors cleaned of private values."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.websocket_api import ERR_NOT_FOUND

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.editor_traces import async_run_ending
from ....editor.capabilities import RUN_ENDING
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Answer what Home Assistant's own trace does not say safely."""

    command = RUN_ENDING
    admin_only = True
    schema = {
        vol.Required("domain"): vol.In(("automation", "script")),
        vol.Required("item_id"): vol.All(str, vol.Length(min=1)),
        vol.Required("run_id"): vol.All(str, vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and after the read."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await async_run_ending(
                hass, msg["domain"], msg["item_id"], msg["run_id"]
            )
            check()
            if result is None:
                connection.send_error(
                    msg["id"], ERR_NOT_FOUND, "This run is not kept any more."
                )
                return
            connection.send_result(msg["id"], result)

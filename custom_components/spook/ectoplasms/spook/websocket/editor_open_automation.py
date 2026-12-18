"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing.automation_editor import async_open_automation
from ..editor import OPEN, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Open one existing UI-managed automation."""

    command = OPEN
    admin_only = True
    schema = {
        vol.Required("entity_id"): vol.All(str, vol.Length(min=1)),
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
            document = await async_open_automation(hass, msg["entity_id"])
            check()
            connection.send_result(
                msg["id"], {**asdict(document), "ownership": "managed"}
            )

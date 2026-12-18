"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing.automation_editor import async_save_automation
from ..editor import SAVE, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Save one existing UI-managed automation."""

    command = SAVE
    admin_only = True
    schema = {
        vol.Required("key"): vol.All(str, vol.Length(min=1)),
        vol.Required("revision"): vol.All(str, vol.Length(min=1)),
        vol.Required("config"): dict,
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
            result = await async_save_automation(
                hass,
                msg["key"],
                msg["revision"],
                msg["config"],
                connection.context(msg),
                check_access=check,
            )
            connection.send_result(msg["id"], asdict(result))

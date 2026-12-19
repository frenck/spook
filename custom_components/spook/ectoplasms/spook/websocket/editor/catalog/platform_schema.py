"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.platform_schema import (
    async_platform_schema,
    base_schema,
    classic_platforms,
)
from ....editor.session import PLATFORM_SCHEMA, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Describe registered triggers and conditions without executing them."""

    command = PLATFORM_SCHEMA
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(("trigger", "condition")),
        vol.Optional("platform"): vol.All(
            str, vol.Length(max=255), vol.Match(r"^[a-z0-9_]+(?:\.[a-z0-9_]+)?\Z")
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """List classic keys or read one validator for the selected platform."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            kind = msg["kind"]
            if "platform" not in msg:
                base = await hass.async_add_executor_job(base_schema, kind)
                check()
                connection.send_result(
                    msg["id"],
                    {"platforms": classic_platforms(hass, kind), "base": base},
                )
                return
            schema = await async_platform_schema(hass, kind, msg["platform"])
            check()
            connection.send_result(msg["id"], {"schema": schema})

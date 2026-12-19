"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......writing.input_schema import input_schema
from ....editor.session import ACTION_SCHEMA, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Describe the inputs of a registered action without calling it."""

    command = ACTION_SCHEMA
    admin_only = True
    schema = {
        vol.Required("action"): vol.All(
            str, vol.Length(max=255), vol.Match(r"^[a-z0-9_]+\.[a-z0-9_]+\Z")
        )
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Resolve the action on the event loop and export its validator off it."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            domain, name = msg["action"].split(".")
            service = hass.services.async_services_for_domain(domain).get(name)
            schema = None
            if service and service.schema is not None:
                schema = await hass.async_add_executor_job(input_schema, service.schema)
                check()
                if (
                    hass.services.async_services_for_domain(domain).get(name)
                    is not service
                ):
                    schema = None
            connection.send_result(msg["id"], {"schema": schema})

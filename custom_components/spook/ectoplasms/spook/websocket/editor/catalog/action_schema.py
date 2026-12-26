"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......writing.input_schema import input_schema
from ....editor.capabilities import ACTION_SCHEMA
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Describe the inputs of a registered action without calling it."""

    command = ACTION_SCHEMA
    admin_only = True
    schema = {
        vol.Required("action"): vol.All(
            str, vol.Length(max=255), vol.Match(r"^[a-z0-9_]+\.[a-z0-9_]+\Z")
        )
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Resolve the action on the event loop and export its validator off it."""
        domain, name = msg["action"].split(".")
        service = hass.services.async_services_for_domain(domain).get(name)
        if service is None or service.schema is None:
            return {"schema": None}

        schema = await hass.async_add_executor_job(input_schema, service.schema)
        # Another one can have taken its place meanwhile.
        if hass.services.async_services_for_domain(domain).get(name) is not service:
            schema = None
        return {"schema": schema}

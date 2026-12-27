"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ......writing.platform_schema import (
    async_platform_schema,
    base_schema,
    classic_platforms,
)
from ....editor.capabilities import PLATFORM_SCHEMA
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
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
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """List classic keys or read one validator for the selected platform."""
        kind = msg["kind"]
        if "platform" not in msg:
            base = await hass.async_add_executor_job(base_schema, kind)
            return {"platforms": classic_platforms(hass, kind), "base": base}

        return {"schema": await async_platform_schema(hass, kind, msg["platform"])}

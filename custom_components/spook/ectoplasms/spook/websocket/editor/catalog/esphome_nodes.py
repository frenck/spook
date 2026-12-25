"""Look up ESPHome nodes without disclosing connection details."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......writing.esphome import async_builder_apps, async_nodes
from ....editor.capabilities import ESPHOME_NODES
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Match device IDs with unique ESPHome node names."""

    command = ESPHOME_NODES
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Resolve the current identities when the user asks for a file."""
        nodes = async_nodes(hass)
        return {"nodes": nodes, "builders": async_builder_apps(hass, nodes)}

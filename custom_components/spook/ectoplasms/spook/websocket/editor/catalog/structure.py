"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......writing.structure import editor_structure
from ....editor.capabilities import STRUCTURE
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Describe automation and script YAML supported by the connected home."""

    command = STRUCTURE
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read validators off the event loop."""
        return await hass.async_add_executor_job(editor_structure)

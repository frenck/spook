"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....editor.capabilities import DOCUMENT_CATEGORIES
from ....editor.categories import document_categories
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """List automation and script categories."""

    command = DOCUMENT_CATEGORIES
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return the current assignments for this home."""
        return document_categories(hass)

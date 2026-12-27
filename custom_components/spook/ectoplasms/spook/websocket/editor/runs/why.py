"""Tell the editor why an entity is what it is, from the records."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ......runs.editor_why import async_editor_why, moment_argument
from ....editor.capabilities import WHY
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Report the chain behind the last change, or the one at a moment."""

    command = WHY
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
        vol.Optional("when"): moment_argument,
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the records."""
        return await async_editor_why(hass, msg["entity_id"], msg.get("when"))

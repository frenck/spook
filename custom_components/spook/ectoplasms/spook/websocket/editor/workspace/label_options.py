"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....editor.capabilities import LABEL_OPTIONS
from ....editor.labels import label_options
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """List labels available for one managed document."""

    command = LABEL_OPTIONS
    admin_only = True
    schema = {
        vol.Required("entity_id"): cv.entity_id,
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return the choices, and the document and entry they are about."""
        return await label_options(hass, msg["entity_id"])

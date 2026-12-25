"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......templates.signatures import async_template_functions
from ....editor.capabilities import TEMPLATE_FUNCTIONS
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Describe Jinja calls available on this home without rendering a template."""

    command = TEMPLATE_FUNCTIONS
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Read the signatures of what a template can call."""
        return await async_template_functions(hass)

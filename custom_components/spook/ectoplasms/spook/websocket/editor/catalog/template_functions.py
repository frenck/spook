"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ......base.websocket import AbstractSpookWebSocketCommand
from ......templates.signatures import async_template_functions
from ....editor.session import TEMPLATE_FUNCTIONS, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Describe Jinja calls available on this home without rendering a template."""

    command = TEMPLATE_FUNCTIONS
    admin_only = True
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session again after reading signatures."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            functions = await async_template_functions(hass)
            check()
            connection.send_result(msg["id"], functions)

"""Prepare sign-in to the VS Code integrated browser."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from .....base.websocket import AbstractSpookWebSocketCommand
from .....frontend.browser_session import prepare_browser
from ...editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Bind the editor's one-use digest to its active session."""

    command = "spook/editor/browser"
    admin_only = True
    schema = {
        vol.Required("digest"): vol.Match(r"^[0-9a-f]{64}$"),
        vol.Required("origin"): vol.All(
            str, vol.Length(max=512), vol.Match(r"^https?://[^/?#@\s]+$")
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return readiness, never an authorization secret."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            connection.send_result(
                msg["id"],
                prepare_browser(hass, connection, msg["digest"], msg["origin"]),
            )

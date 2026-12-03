"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

from homeassistant.core import callback

from ....sidebar_shortcuts import async_get_sidebar_shortcuts
from ....websocket import AbstractSpookWebSocketCommand

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


@callback
def async_describe_sidebar_shortcuts(hass: HomeAssistant) -> dict[str, Any]:
    """Return every shortcut, in the order they were added.

    `registered` is false for one that is not in the sidebar, because
    something else had a page at its path when Spook set up.
    """
    shortcuts = async_get_sidebar_shortcuts(hass)
    return {
        "shortcuts": [
            asdict(shortcut)
            | {"registered": shortcuts.is_registered(shortcut.shortcut_id)}
            for shortcut in shortcuts.shortcuts()
        ]
    }


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List Spook's sidebar shortcuts."""

    command = "spook/sidebar_shortcuts/list"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with every shortcut."""
        connection.send_result(msg["id"], async_describe_sidebar_shortcuts(hass))

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....sidebar_shortcuts import SidebarShortcutError, async_get_sidebar_shortcuts
from ....websocket import AbstractSpookWebSocketCommand
from .sidebar_shortcuts_list import async_describe_sidebar_shortcuts

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Remove a sidebar shortcut, from the sidebar and from disk."""

    command = "spook/sidebar_shortcuts/delete"
    admin_only = True
    schema = {vol.Required("shortcut_id"): str}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Remove it, and answer with every shortcut left.

        Fails with `not_found` for a shortcut Spook does not have, like one
        removed in another tab already.
        """
        try:
            async_get_sidebar_shortcuts(hass).async_delete(msg["shortcut_id"])
        except SidebarShortcutError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], async_describe_sidebar_shortcuts(hass))

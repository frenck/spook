"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....sidebar_shortcuts import SidebarShortcutError, async_get_sidebar_shortcuts
from ....websocket import AbstractSpookWebSocketCommand
from .sidebar_shortcuts_list import async_describe_sidebar_shortcuts
from .sidebar_shortcuts_update import SHORTCUT_FIELDS

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Add a sidebar shortcut, and put it in the sidebar."""

    command = "spook/sidebar_shortcuts/create"
    admin_only = True
    schema = SHORTCUT_FIELDS

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Add it, and answer with every shortcut.

        A path that cannot be a shortcut fails with why, as the error code:
        `invalid`, `one_part`, `unknown_page` or `taken`.
        """
        try:
            async_get_sidebar_shortcuts(hass).async_create(
                title=msg["title"],
                icon=msg["icon"],
                path=msg["path"],
                require_admin=msg["require_admin"],
            )
        except SidebarShortcutError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], async_describe_sidebar_shortcuts(hass))

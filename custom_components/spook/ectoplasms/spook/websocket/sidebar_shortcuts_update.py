"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....sidebar_shortcuts import SidebarShortcutError, async_get_sidebar_shortcuts
from ....websocket import AbstractSpookWebSocketCommand
from .sidebar_shortcuts_list import async_describe_sidebar_shortcuts

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import VolDictType


def _title(value: Any) -> str:
    """Return the title without the spaces around it, and refuse an empty one.

    The sidebar leaves out a panel without a title, so a shortcut without one
    would be nowhere.
    """
    title = cv.string(value).strip()
    if not title:
        msg = "a shortcut needs a title"
        raise vol.Invalid(msg)
    return title


#: What a shortcut is made of, for adding one and for changing one. All of
#: it every time: the panel's form always has all of it.
SHORTCUT_FIELDS: Final[VolDictType] = {
    vol.Required("title"): _title,
    vol.Required("icon"): cv.icon,
    vol.Required("path"): cv.string,
    vol.Required("require_admin"): cv.boolean,
}


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change a sidebar shortcut, in the sidebar too."""

    command = "spook/sidebar_shortcuts/update"
    admin_only = True
    schema = {vol.Required("shortcut_id"): str, **SHORTCUT_FIELDS}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Change it, and answer with every shortcut.

        Fails with `not_found` for a shortcut Spook does not have, and with
        why for a path that cannot be a shortcut, like `create` does.
        """
        try:
            async_get_sidebar_shortcuts(hass).async_update(
                msg["shortcut_id"],
                title=msg["title"],
                icon=msg["icon"],
                path=msg["path"],
                require_admin=msg["require_admin"],
            )
        except SidebarShortcutError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], async_describe_sidebar_shortcuts(hass))

"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.local_icon_writing import (
    LocalIconChange,
    LocalIconWriteError,
    async_change_local_icon,
)
from ....icons.local_icons import MAX_KEYWORDS, describe_local_icon

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Change the keywords, the name or the old names of a `my:` icon.

    A renamed icon keeps its old name as an alias, inside the file: a
    dashboard or an entity with the old name keeps drawing it. An old name
    goes only when nothing uses it, which Spook checks itself. What is left
    out stays as it is in the file now.
    """

    command = "spook/local_icons/update"
    admin_only = True
    schema = {
        vol.Required("name"): str,
        vol.Optional("new_name"): str,
        # Each tidied the way the picker finds them, and a comma in one
        # makes two: the file separates them with commas.
        vol.Optional("keywords"): vol.All([str], vol.Length(max=MAX_KEYWORDS)),
        # Old names, without `my:`, that stop drawing it.
        vol.Optional("remove_aliases"): [str],
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Change it, and answer with the icon as the folder has it after.

        Fails with `not_found`, `invalid_name`, `name_taken`, `too_big`,
        `not_written`, `old_name_not_found`, `old_name_in_use` or
        `old_name_unsure`, and why in English. A used old name has the places that use it in the why.
        """
        keywords = msg.get("keywords")
        change = LocalIconChange(
            new_name=msg.get("new_name"),
            keywords=tuple(keywords) if keywords is not None else None,
            remove_aliases=tuple(msg.get("remove_aliases", ())),
        )
        try:
            name, icon = await async_change_local_icon(hass, msg["name"], change)
        except LocalIconWriteError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], {"icon": describe_local_icon(name, icon)})

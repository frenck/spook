"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.cleaning import IconCleaningError
from ....icons.iconify import (
    IconifyError,
    async_icon_file,
    async_keywords,
    describe_set,
    split_icon,
    suggested_name,
)
from ....icons.local_icons import async_get_local_icons
from ....icons.uploads import (
    IconSource,
    async_clean,
    async_name_taken,
    describe_cleaned,
    describe_refusal,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """One icon of Iconify, picked to save: all the save dialog shows.

    The icon cleaned, with what was changed or guessed. Its set, licence
    and maker. A name that is free, and the keywords it comes with: the
    words of its name, its set's categories where there are any, and what
    was searched for. Writes nothing.
    """

    command = "spook/iconify/icon"
    admin_only = True
    schema = {
        vol.Required("icon"): vol.All(str, vol.Length(min=3, max=200)),
        # What was searched for, to come along as a keyword.
        vol.Optional("query"): vol.All(str, vol.Strip, vol.Length(max=100)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Fetch, clean, and answer with what the save dialog needs."""
        icon = msg["icon"]
        try:
            content, found_set = await async_icon_file(hass, icon)
        except IconifyError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        found = await async_get_local_icons(hass)
        taken = {*found.icons, *found.aliases}
        taken |= {file.lower().removesuffix(".svg") for file in found.unusable}
        name = suggested_name(icon, taken)

        answer: dict[str, Any] = {
            "icon": icon,
            "set": describe_set(found_set),
            "name": name,
            "taken": await async_name_taken(hass, name),
            "keywords": list(await async_keywords(hass, icon, msg.get("query"))),
        }
        _prefix, own_name = split_icon(icon) or ("", icon)
        try:
            cleaned = await async_clean(
                hass, IconSource(content, f"{own_name}.svg"), fit=None
            )
        except IconCleaningError as err:
            answer["refused"] = describe_refusal(err)
        else:
            answer["cleaned"] = describe_cleaned(cleaned)
        connection.send_result(msg["id"], answer)

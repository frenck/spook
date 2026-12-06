"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....icon_cleaning import IconCleaningError
from ....icon_uploads import async_icon_source, async_save_icon
from ....local_icon_writing import LocalIconWriteError
from ....websocket import AbstractSpookWebSocketCommand
from .local_icons_clean import SOURCE_FIELDS

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Save an SVG file as one of your icons, in `spook/icons/`, cleaned.

    The file is cleaned again here, the same way as for the preview: what
    the panel showed is never what gets written. Always a `my:` icon.

    For a file in the folder that Spook cannot use, the cleaned icon takes
    its place, and the file is kept next to it as `<file>.original`.
    """

    command = "spook/local_icons/create"
    admin_only = True
    schema = {
        **SOURCE_FIELDS,
        vol.Required("name"): vol.All(str, vol.Length(min=1, max=255)),
        # Write over an icon of the same name.
        vol.Optional("replace", default=False): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Clean, write, read back, and answer with the icon's full name.

        Fails with why, as the error code: `invalid_name`, `taken`,
        `too_many`, `not_found`, `not_written`, or the code of a file that
        cannot be cleaned, like `text`.
        """
        if "content" not in msg and "file" not in msg:
            connection.send_error(
                msg["id"], "invalid_format", "Send the content, or a file"
            )
            return

        try:
            source = await async_icon_source(
                hass,
                content=msg.get("content"),
                file_name=msg.get("file_name"),
                folder_file_name=msg.get("file"),
            )
            icon = await async_save_icon(
                hass,
                source,
                msg["name"],
                fit=msg.get("fit"),
                replace=msg["replace"],
            )
        except (IconCleaningError, LocalIconWriteError) as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        connection.send_result(msg["id"], {"icon": icon})

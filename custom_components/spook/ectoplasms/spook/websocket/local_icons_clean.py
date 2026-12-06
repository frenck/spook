"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ....icon_cleaning import MAX_UPLOAD_SIZE, IconCleaningError, suggested_name
from ....icon_uploads import (
    async_clean,
    async_icon_source,
    async_name_taken,
    describe_cleaned,
    describe_refusal,
)
from ....local_icon_writing import LocalIconWriteError
from ....websocket import AbstractSpookWebSocketCommand

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import VolDictType

# Where the SVG comes from: its text, sent along, or a file in the folder,
# for one Spook cannot use and is asked to clean up.
SOURCE_FIELDS: Final[VolDictType] = {
    vol.Exclusive("content", "source"): vol.All(
        str, vol.Length(min=1, max=MAX_UPLOAD_SIZE)
    ),
    vol.Exclusive("file", "source"): vol.All(str, vol.Length(min=1, max=255)),
    vol.Optional("file_name"): vol.All(str, vol.Length(max=255)),
    # On fits the drawing into the live area, off keeps its own padding.
    # Left out, a file on the 24 grid keeps it and any other is fitted.
    vol.Optional("fit"): bool,
}


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Clean an SVG file into an icon, and show what came out. Writes nothing.

    For the upload on the Icons tab of the panel: the cleaned icon, what
    was changed or guessed, the drawing as the file has it, and the name it
    would get. A file that cannot be cleaned answers with why, not with an
    error: one bad file in a batch of ten is no failure of the command.
    """

    command = "spook/local_icons/clean"
    admin_only = True
    schema = SOURCE_FIELDS

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Clean it in the executor, and answer with what came out."""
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
        except LocalIconWriteError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        name = suggested_name(source.file_name)
        answer: dict[str, Any] = {
            "name": name,
            "taken": await async_name_taken(hass, name),
        }
        try:
            cleaned = await async_clean(hass, source, fit=msg.get("fit"))
        except IconCleaningError as err:
            answer["refused"] = describe_refusal(err)
        else:
            answer["icon"] = describe_cleaned(cleaned)
        connection.send_result(msg["id"], answer)

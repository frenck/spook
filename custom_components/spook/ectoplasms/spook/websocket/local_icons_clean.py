"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.cleaning import MAX_UPLOAD_SIZE, IconCleaningError, suggested_name
from ....icons.local_icon_writing import LocalIconWriteError
from ....icons.picture_tracing import TraceSettings
from ....icons.uploads import (
    MAX_PICTURE_TEXT,
    async_clean,
    async_icon_source,
    async_name_taken,
    describe_cleaned,
    describe_refusal,
    describe_trace,
    picture_content,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import VolDictType

# Where the file comes from: the text of an SVG file, sent along, a picture
# in base64, or a file in the folder, for one Spook cannot use and is asked
# to clean up.
SOURCE_FIELDS: Final[VolDictType] = {
    vol.Exclusive("content", "source"): vol.All(
        str, vol.Length(min=1, max=MAX_UPLOAD_SIZE)
    ),
    vol.Exclusive("picture", "source"): vol.All(
        str, vol.Length(min=1, max=MAX_PICTURE_TEXT), picture_content
    ),
    vol.Exclusive("file", "source"): vol.All(str, vol.Length(min=1, max=255)),
    vol.Optional("file_name"): vol.All(str, vol.Length(max=255)),
    # On fits the drawing into the live area, off keeps its own padding.
    # Left out, a file on the 24 grid keeps it and any other is fitted.
    vol.Optional("fit"): bool,
    # How a picture is traced. Left out, Spook picks the threshold.
    vol.Optional("threshold"): vol.All(int, vol.Range(min=1, max=99)),
    vol.Optional("smoothing", default=50): vol.All(int, vol.Range(min=0, max=100)),
    vol.Optional("invert", default=False): bool,
}

SOURCES: Final = ("content", "picture", "file")


def trace_settings(msg: dict[str, Any]) -> TraceSettings:
    """Return how a picture is to be traced, as the message asks."""
    return TraceSettings(
        threshold=msg.get("threshold"),
        smoothing=msg["smoothing"],
        invert=msg["invert"],
    )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Clean a file into an icon, and show what came out. Writes nothing.

    For the upload on the Icons tab of the panel: the cleaned icon, what
    was changed or guessed, the drawing as the file has it, and the name it
    would get. A file that cannot be cleaned answers with why, not with an
    error: one bad file in a batch of ten is no failure of the command.

    A picture is traced first, and the answer says how, with the threshold
    Spook picked, also when it is refused: another threshold may do.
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
        if not any(key in msg for key in SOURCES):
            connection.send_error(
                msg["id"], "invalid_format", "Send the content, a picture, or a file"
            )
            return

        try:
            source = await async_icon_source(
                hass,
                content=msg.get("content"),
                file_name=msg.get("file_name"),
                folder_file_name=msg.get("file"),
                picture=msg.get("picture"),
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
            cleaned = await async_clean(
                hass, source, fit=msg.get("fit"), trace=trace_settings(msg)
            )
        except IconCleaningError as err:
            answer["refused"] = describe_refusal(err)
            traced = err.traced
        else:
            answer["icon"] = describe_cleaned(cleaned)
            traced = cleaned.traced
        if traced is not None:
            answer["trace"] = describe_trace(traced)
        connection.send_result(msg["id"], answer)

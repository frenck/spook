"""Write a file of the configuration folder that takes more than one message."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, override
from uuid import uuid4

import voluptuous as vol

from homeassistant.core import callback
from homeassistant.helpers.event import async_call_later
from homeassistant.util.hass_dict import HassKey

from ......base.websocket import AbstractSpookWebSocketCommand, async_end_with_spook
from ......const import DOMAIN
from ......writing.config_folder import MAX_PATH, FolderRefusedError, Reason
from ......writing.config_folder_drafts import finish_draft, start_draft
from ......writing.config_folder_files import MAX_FILE
from ....editor.capabilities import FOLDER_UPLOAD
from ....editor.config_folder import (
    BASE64_PART,
    EXPECTED,
    async_seen,
    decode_part,
    folder_request,
)
from ....editor.config_folder_kept import (
    async_put_back,
    async_received,
    async_restore,
    async_take_kept,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ......writing.config_folder import ConfigFolder
    from ......writing.config_folder_deleting import Kept
    from ......writing.config_folder_drafts import Draft
    from ....editor.config_folder import FolderAccess

# How many files can be on their way into one home at the same time.
MAX_UPLOADS: Final = 8
# Nothing heard for this long, in seconds, and it is over.
MAX_SILENCE: Final = 120

# What ends the uploads of a Spook that unloads. See `async_end_with_spook`.
_ENDINGS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_config_folder_upload_endings"
)


@dataclass(slots=True)
class _Upload:
    """One file on its way in, over one connection."""

    connection: ActiveConnection
    # The file it takes the place of, when VS Code deleted that one first, and
    # the name of it. There can be nothing left with that name.
    aside: str | None
    replaces: Kept | None
    # Not there yet while it starts.
    draft: Draft | None = None
    # One part at a time, and nothing is taken away under a part.
    busy: asyncio.Lock = field(default_factory=asyncio.Lock)
    stop: CALLBACK_TYPE | None = None
    silence: CALLBACK_TYPE | None = None


_UPLOADS: HassKey[dict[str, _Upload]] = HassKey("spook_config_folder_uploads")


def _start(folder: ConfigFolder, upload: _Upload, path: str, size: int) -> None:
    """Start writing next to the place the file goes.

    Handed over through the upload: when access went while this ran, there is
    no answer, and what was started still has to go.
    """
    upload.draft = start_draft(folder, path, size)


def _add(_: ConfigFolder, draft: Draft, offset: int, data: str) -> int:
    """Write the next part, and say how far it is."""
    draft.add(offset, decode_part(data))
    return draft.written


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Start, add to, finish or stop an upload, or take back what it replaces.

    What it replaces goes by the name it got when it was deleted. Who says to
    have received that name does not want the file back by itself.

    It belongs to the connection it started on. When that goes, or nothing is
    heard any more, what was written goes too. Somebody who lost their access
    gets no further step. The file it would become is not touched until the
    last one.
    """

    command = FOLDER_UPLOAD
    admin_only = True
    schema = {
        vol.Required("step"): vol.Any(
            {
                vol.Required("start"): vol.All(str, vol.Length(min=1, max=MAX_PATH)),
                vol.Required("size"): vol.All(int, vol.Range(min=0)),
                vol.Optional("aside"): str,
            },
            {
                vol.Required("add"): str,
                vol.Required("offset"): vol.All(int, vol.Range(min=0, max=MAX_FILE)),
                # Never empty: each part starts the counting of silence again.
                vol.Required("data"): vol.All(BASE64_PART, vol.Length(min=4)),
            },
            {vol.Required("finish"): str, vol.Required("expected"): EXPECTED},
            {vol.Required("stop"): str},
            {vol.Required("restore"): str},
            {vol.Required("received"): str},
        )
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Take one step."""
        step: dict[str, Any] = msg["step"]
        uploads = hass.data.setdefault(_UPLOADS, {})

        with folder_request(hass, connection, msg["id"]) as access:
            if "start" in step:
                key = await _async_start(access, uploads, step)
                connection.send_result(msg["id"], {"upload": key})
                return

            access.check()
            if "restore" in step or "received" in step:
                if "restore" in step:
                    await _async_restore(hass, uploads, step["restore"])
                else:
                    async_received(hass, step["received"])
                connection.send_result(msg["id"], {"done": True})
                return

            key = step.get("add") or step.get("finish") or step.get("stop") or ""
            upload = uploads.get(key)
            if (
                upload is None
                or upload.draft is None
                or upload.connection is not connection
            ):
                raise FolderRefusedError(Reason.GONE)

            if "stop" in step:
                await _async_over(hass, uploads, key)
                connection.send_result(msg["id"], {"done": True})
                return

            async with upload.busy:
                if "add" in step:
                    _async_expect_more(hass, uploads, key)
                    try:
                        written = await access.run(
                            _add, upload.draft, step["offset"], step["data"]
                        )
                    except BaseException:
                        await _async_over(hass, uploads, key)
                        raise
                    connection.send_result(msg["id"], {"written": written})
                    return

                path = upload.draft.path
                try:
                    # Whoever made room for this one saw nothing else there.
                    seen = (
                        None
                        if upload.aside
                        else await async_seen(access, path, step["expected"])
                    )
                    result = await access.change(
                        (path,),
                        finish_draft,
                        upload.draft,
                        seen,
                        access.check,
                        upload.replaces,
                    )
                finally:
                    await _async_over(hass, uploads, key)
                connection.send_result(msg["id"], result)


async def _async_over(
    hass: HomeAssistant, uploads: dict[str, _Upload], key: str
) -> None:
    """End an upload, and wait until what it did not replace is back."""
    if back := _async_end(hass, uploads, key):
        await back


async def _async_restore(
    hass: HomeAssistant, uploads: dict[str, _Upload], aside: str
) -> None:
    """Give back what somebody deleted for a new file that did not arrive.

    It needs no room, unlike that file. Their upload can still be here, when
    this home did not notice yet that its connection went.
    """
    for key, upload in list(uploads.items()):
        if upload.replaces is not None and upload.aside == aside:
            await _async_over(hass, uploads, key)

    await async_restore(hass, aside)


async def _async_start(
    access: FolderAccess, uploads: dict[str, _Upload], step: dict[str, Any]
) -> str:
    """Make room for a file, and see to it that nothing of it stays behind.

    What it replaces is claimed first, so whatever goes wrong from here gives
    that back.
    """
    hass, connection = access.hass, access.connection
    aside = step.get("aside")
    replaces = async_take_kept(hass, aside)
    if len(uploads) >= MAX_UPLOADS:
        await async_put_back(hass, replaces)
        raise FolderRefusedError(Reason.BUSY)

    # It takes its place before anything waits. Another one that starts at the
    # same moment has to see it.
    key = uuid4().hex
    upload = uploads[key] = _Upload(connection, aside, replaces)
    try:
        await _async_begin(access, uploads, key, step)
    except BaseException:
        await _async_over(hass, uploads, key)
        # It can have ended while it started, without a draft to drop yet.
        if upload.draft is not None:
            hass.async_add_executor_job(upload.draft.drop)
        raise

    return key


async def _async_begin(
    access: FolderAccess, uploads: dict[str, _Upload], key: str, step: dict[str, Any]
) -> None:
    """See to it that this one ends, and only then start it."""
    hass, connection, upload = access.hass, access.connection, uploads[key]
    access.check()

    @callback
    def disconnected() -> None:
        """Stop with the connection, which clears its own subscriptions."""
        _async_end(hass, uploads, key, disconnected=True)

    @callback
    def unloaded() -> None:
        """Stop with Spook."""
        _async_end(hass, uploads, key)

    connection.subscriptions[(FOLDER_UPLOAD, key)] = disconnected
    # Spook is there: the check just asked, and it answers for this load.
    entry = hass.config_entries.async_loaded_entries(DOMAIN)[0]
    upload.stop = async_end_with_spook(hass, _ENDINGS, entry, unloaded)

    await access.run(_start, upload, step["start"], step["size"])
    if key not in uploads:
        raise FolderRefusedError(Reason.GONE)

    _async_expect_more(hass, uploads, key)


@callback
def _async_expect_more(
    hass: HomeAssistant, uploads: dict[str, _Upload], key: str
) -> None:
    """Start counting the silence again."""
    upload = uploads[key]
    if upload.silence is not None:
        upload.silence()

    @callback
    def silent(_: Any) -> None:
        """Nobody is there any more."""
        upload.silence = None
        _async_end(hass, uploads, key)

    upload.silence = async_call_later(hass, MAX_SILENCE, silent)


@callback
def _async_end(
    hass: HomeAssistant,
    uploads: dict[str, _Upload],
    key: str,
    *,
    disconnected: bool = False,
) -> asyncio.Future[None] | None:
    """End an upload, finished or not, and take away what is left of it."""
    if (upload := uploads.pop(key, None)) is None:
        return None

    if upload.stop is not None:
        upload.stop()
    if upload.silence is not None:
        upload.silence()
    if not disconnected:
        upload.connection.subscriptions.pop((FOLDER_UPLOAD, key), None)

    # After a part that is still being written, and before the old file comes
    # back: that can need the room.
    drop = upload.draft.drop if upload.draft is not None else None
    return async_put_back(hass, upload.replaces, drop)

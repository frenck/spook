"""Who may do something in the configuration folder, asked again each time.

A request about the folder needs an administrator who is still one, with a
sign-in that still counts, on a connection that is Spook's editor. That is
looked at when a request comes in, after it waited for its turn, and once more
right before anything changes on the disk.
"""

from __future__ import annotations

import asyncio
from base64 import b64decode
import binascii
from contextlib import AsyncExitStack, contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Concatenate, Final

from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
import voluptuous as vol

from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.recorder import DATA_INSTANCE
from homeassistant.util.hass_dict import HassKey

from ....writing.config_folder import (
    ConfigFolder,
    FolderRefusedError,
    Reason,
    Why,
    database_rules,
    fold,
    names_of,
    open_folder,
)
from ....writing.config_folder_files import CHUNK, marker_of_text
from ....writing.config_writing import KINDS, kind_of, mutation_lock, writing
from .session import editor_request

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Sequence

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

# Each request takes a thread of the executor. A few at a time for the whole
# home is plenty for an editor, and leaves the others to Home Assistant.
AT_A_TIME: Final = 4
# More than this waiting is no person any more.
MAX_WAITING: Final = 200

# A part of a file, as text in a message.
BASE64_PART: Final = vol.All(str, vol.Length(max=4 * (CHUNK // 3 + 1)))
# What somebody saw in the place they write to: nothing, a text by its hash,
# or a file by the marker a listing gave it.
EXPECTED: Final = vol.Any(
    {vol.Required("nothing"): True},
    {vol.Required("hash"): vol.All(str, vol.Match(r"^[0-9a-f]{64}$"))},
    {vol.Required("marker"): vol.All(str, vol.Length(min=1, max=128))},
)


def decode_part(data: str) -> bytes:
    """Return the bytes of a part, and refuse what is none."""
    try:
        return b64decode(data, validate=True)
    except binascii.Error:
        raise FolderRefusedError(Reason.CHANGED) from None


@dataclass(slots=True)
class _Turns:
    """Who is busy in the folder, and how many wait for that."""

    free: asyncio.Semaphore = field(
        default_factory=lambda: asyncio.Semaphore(AT_A_TIME)
    )
    waiting: int = 0


_TURNS: HassKey[_Turns] = HassKey("spook_config_folder_turns")


@dataclass(slots=True)
class FolderAccess:
    """One request of one administrator about the configuration folder."""

    hass: HomeAssistant
    connection: ActiveConnection
    check_editor: Callable[[], None]

    def check(self) -> None:
        """Ask everything again. Also called from the executor, before a change."""
        self.check_editor()

        user = self.connection.user
        # Home Assistant closes the connection of a token that is taken back.
        # This does not wait for that.
        token = self.hass.auth.async_get_refresh_token(
            self.connection.refresh_token_id or ""
        )
        if not user.is_active or token is None or token.user.id != user.id:
            raise Unauthorized

    async def run[**P, ResultT](
        self,
        job: Callable[Concatenate[ConfigFolder, P], ResultT],
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> ResultT:
        """Do something in the folder, outside the event loop, in turn."""
        self.check()

        turns = self.hass.data.setdefault(_TURNS, _Turns())
        if turns.waiting >= MAX_WAITING:
            raise FolderRefusedError(Reason.BUSY)

        def in_folder() -> ResultT:
            """Open the folder for this one job."""
            with open_home(root, databases) as folder:
                return job(folder, *args, **kwargs)

        turns.waiting += 1
        try:
            await turns.free.acquire()
        finally:
            turns.waiting -= 1

        try:
            # A lot can have changed while this waited.
            self.check()
            root = Path(self.hass.config.config_dir)
            databases = databases_of(self.hass)
            result = await _async_until_done(self.hass, in_folder)
        finally:
            turns.free.release()

        self.check()
        return result

    async def change[**P, ResultT](
        self,
        paths: tuple[str, ...],
        job: Callable[Concatenate[ConfigFolder, P], ResultT],
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> ResultT:
        """Do something that changes these paths, one at a time.

        Home Assistant's own editor holds a lock while it writes the
        automations, scripts or scenes. A change of one of those waits for it,
        whatever way leads to the file.
        """
        files = await self.run(_real_files, paths)
        locks = [
            mutation_lock(self.hass, kind)
            for kind in map(kind_of, KINDS)
            if fold(kind.file) in files
        ]
        async with AsyncExitStack() as stack:
            # Always in this order, so two changes never wait for each other.
            for lock in (writing(self.hass), *locks):
                await stack.enter_async_context(lock)

            return await self.run(job, *args, **kwargs)


async def _async_until_done[ResultT](
    hass: HomeAssistant, job: Callable[[], ResultT]
) -> ResultT:
    """Do something in the executor, and never leave before it is done.

    Home Assistant cancels a request when it stops, but no thread stops for
    that. Whoever holds a turn or a lock around this keeps it until the disk is
    left alone.
    """
    # Not through Home Assistant: it would cancel this future as well, which
    # then says it is done while the thread still writes.
    working = hass.loop.run_in_executor(None, job)
    cancelled: asyncio.CancelledError | None = None

    while not working.done():
        try:
            await asyncio.wait([working])
        except asyncio.CancelledError as err:
            cancelled = err

    if cancelled is not None:
        # Looked at, or asyncio logs an error that nobody asked about.
        working.exception()
        raise cancelled

    return working.result()


async def async_seen(
    access: FolderAccess, path: str, expected: dict[str, Any]
) -> str | None:
    """Return the marker of what somebody saw in a place, or None for nothing.

    A text is read and compared here, so a write does not do that while it
    holds up the others.
    """
    if "hash" in expected:
        return await access.run(marker_of_text, path, expected["hash"])

    return expected.get("marker")


def _real_files(folder: ConfigFolder, paths: tuple[str, ...]) -> set[str]:
    """Return the files these paths are about, once their links are followed."""
    return {fold("/".join(folder.real_names(names_of(path)))) for path in paths}


def databases_of(hass: HomeAssistant) -> list[tuple[str | None, Why]]:
    """Return the databases of this home that can have a place of their own."""
    databases: list[tuple[str | None, Why]] = []

    if (recorder := hass.data.get(DATA_INSTANCE)) is not None:
        try:
            url = make_url(recorder.db_url)
        except ArgumentError:
            url = None
        if url is not None and url.get_backend_name() == "sqlite":
            databases.append((url.database, Why.DATABASE))

    # Its database holds the key of the Zigbee network.
    zha = getattr(hass.data.get("zha"), "yaml_config", None) or {}
    if isinstance(path := zha.get("database_path"), str):
        databases.append((hass.config.path(path), Why.KEYS))

    return databases


@contextmanager
def open_home(
    root: Path, databases: Sequence[tuple[str | None, Why]]
) -> Iterator[ConfigFolder]:
    """Open the folder with these databases closed, outside the event loop.

    Where a database really is takes a look at the disk.
    """
    rules = [
        rule for path, why in databases for rule in database_rules(root, path, why)
    ]
    with open_folder(root, rules) as folder:
        yield folder


@contextmanager
def folder_request(
    hass: HomeAssistant, connection: ActiveConnection, msg_id: int
) -> Iterator[FolderAccess]:
    """Answer a request about the folder, or say why Spook does not.

    A refusal is an answer, not an error: `refused` with the reason, and
    `why` when what it is about stays closed. Neither names the path.
    """
    with editor_request(hass, connection, msg_id) as check_editor:
        access = FolderAccess(hass, connection, check_editor)
        try:
            yield access
        except FolderRefusedError as err:
            connection.send_result(msg_id, refusal(err))


def refusal(err: FolderRefusedError) -> dict[str, Any]:
    """Say why Spook does not do something, the way VS Code reads it."""
    return {"refused": err.reason, **({"why": err.why} if err.why else {})}

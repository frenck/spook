"""Replacing a file, the way VS Code does it: delete it, then send the new one."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from datetime import timedelta
import errno
import logging
import os
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest

from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.util.dt import utcnow

from custom_components.spook.ectoplasms.spook.editor import config_folder_kept
from custom_components.spook.ectoplasms.spook.editor.config_folder_kept import (
    KEEP_FOR,
    MAX_KEPT,
)
from custom_components.spook.ectoplasms.spook.websocket.editor.folder import (
    folder_upload,
)
from custom_components.spook.ectoplasms.spook.websocket.editor.folder.folder_upload import (
    MAX_SILENCE,
)
from custom_components.spook.writing.config_folder import marker_of
from custom_components.spook.writing.config_folder_files import MAX_FILE
from pytest_homeassistant.common import async_fire_time_changed
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask
from tests.writing.config_folder_home import everything, write

from .folder_requests import (
    NEW,
    changing,
    data,
    deleting,
    listing,
    seen,
    uploading,
    writing,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

FILE = "www/floor.svg"
OWN_RIGHTS = 0o700


def aside(home: Path) -> list[Path]:
    """Return what is there under a name nobody sees."""
    return list(home.rglob(".spook-*"))


def files_open() -> int:
    """Return how many files and folders this process has open."""
    return len(list(Path("/dev/fd").iterdir()))


async def settle(hass: HomeAssistant, home: Path) -> None:
    """Wait until nothing is aside any more."""
    await hass.async_block_till_done()
    for _ in range(50):
        if not aside(home):
            return
        await asyncio.sleep(0.02)
    pytest.fail("Something stayed behind")


async def delete(client: MockHAClientWebSocket) -> None:
    """Delete the file, as the first half of replacing it."""
    look = {"type": "spook/editor/folder_look", "path": FILE}
    entry = (await ask(client, look))["result"]["entry"]
    answer = await ask(client, deleting(FILE, marker=entry["marker"]))
    assert answer["result"] == {"done": True}


async def begin(client: MockHAClientWebSocket) -> str:
    """Start to send the new one."""
    key = (await ask(client, uploading(start=FILE, size=6)))["result"]["upload"]
    await ask(client, uploading(add=key, offset=0, data=data("abc")))
    return key


async def test_nothing_follows(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """A deleted file is gone at once for everybody, and for good soon."""
    await delete(client)
    assert not (home / FILE).exists()
    assert len(aside(home)) == 1
    [folder] = (await ask(client, listing("www")))["result"]["folders"]
    assert not [entry for entry in folder["entries"] if "spook" in entry["name"]]

    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await settle(hass, home)
    assert not (home / FILE).exists()


async def test_home_stops(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """A home that stops does not keep what somebody deleted."""
    await delete(client)
    await client.close()
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STOP)
    await settle(hass, home)
    assert not (home / FILE).exists()


async def test_arrives(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """The new one takes its place."""
    await delete(client)
    key = await begin(client)
    # Longer than the old one would wait by itself, and still not gone.
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR - 5))
    await ask(client, uploading(add=key, offset=3, data=data("def")))
    await ask(client, uploading(finish=key, expected=NEW))
    await settle(hass, home)
    assert (home / FILE).read_text("utf-8") == "abcdef"


@pytest.mark.parametrize(
    "ending", ["stop", "half", "part", "silence", "access", "lost"]
)
async def test_does_not_arrive(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, ending: str
) -> None:
    """However the new one stops, the old one is back as it was."""
    before = everything(home)
    await delete(client)
    key = await begin(client)

    if ending == "stop":
        await ask(client, uploading(stop=key))
    elif ending == "half":
        await ask(client, uploading(finish=key, expected=NEW))
    elif ending == "part":
        await ask(client, uploading(add=key, offset=1, data=data("x")))
    elif ending == "silence":
        async_fire_time_changed(hass, utcnow() + timedelta(seconds=MAX_SILENCE + 1))
    elif ending == "access":
        user = next(user for user in await hass.auth.async_get_users() if user.is_admin)
        await hass.auth.async_update_user(user, group_ids=[GROUP_ID_READ_ONLY])
        await ask(client, uploading(finish=key, expected=NEW))
        async_fire_time_changed(hass, utcnow() + timedelta(seconds=MAX_SILENCE + 1))
    else:
        await client.close()

    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize("why", ["no_space", "too_large", "busy", "gone"])
async def test_does_not_start(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
    why: str,
) -> None:
    """A new one that cannot even start gives the old one back by itself."""
    before = everything(home)
    await delete(client)
    size = 6
    if why == "no_space":
        full = SimpleNamespace(f_bavail=0, f_frsize=1)
        monkeypatch.setattr(os, "statvfs", lambda _: full)
    elif why == "too_large":
        size = MAX_FILE + 1
    elif why == "busy":
        monkeypatch.setattr(folder_upload, "MAX_UPLOADS", 0)
    else:
        start = folder_upload.start_draft

        def slowly(*args: Any) -> Any:
            """Let Spook go while the disk is busy."""
            draft = start(*args)
            entry = hass.config_entries.async_loaded_entries("spook")[0]
            unloading = hass.config_entries.async_unload(entry.entry_id)
            asyncio.run_coroutine_threadsafe(unloading, hass.loop).result(5)
            return draft

        monkeypatch.setattr(folder_upload, "start_draft", slowly)

    answer = await ask(client, uploading(start=FILE, size=size))
    if why == "gone":
        assert not answer["success"]
    else:
        assert answer["result"] == {"refused": why}
        # It is back before the answer is, and not only when somebody asks.
        assert everything(home) == before

    # Nothing is left that takes it away again.
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize("why", ["never started", "still sending"])
async def test_restore(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
    why: str,
) -> None:
    """VS Code asks for the old one over its next connection, without any room."""
    before = everything(home)
    await delete(client)
    if why == "still sending":
        # The home did not hear yet that this connection is gone.
        await begin(client)

    again = await hass_ws_client(hass)
    await ask(again, CHECK)
    full = SimpleNamespace(f_bavail=0, f_frsize=1)
    with patch.object(os, "statvfs", return_value=full):
        answer = await ask(again, uploading(restore=FILE))
    assert answer["result"] == {"done": True}
    assert (home / FILE).exists()
    await settle(hass, home)
    assert everything(home) == before

    # Once more is no harm.
    assert (await ask(again, uploading(restore=FILE)))["result"] == {"done": True}
    assert everything(home) == before


@pytest.mark.parametrize("new", ["started", "never came"])
async def test_folder_moves_meanwhile(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, new: str
) -> None:
    """The old one comes back in its folder, also when that is elsewhere."""
    text = (home / FILE).read_text("utf-8")
    await delete(client)
    key = await begin(client) if new == "started" else None
    answer = await ask(client, changing("www", rename="packages/www"))
    assert answer["result"] == {"done": True}

    if key:
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        answer = await ask(client, uploading(finish=key, expected=NEW))
        assert "refused" in answer["result"]
    else:
        await ask(client, uploading(restore=FILE))
    await settle(hass, home)
    assert (home / "packages" / FILE).read_text("utf-8") == text
    assert not (home / "www").exists()


@pytest.mark.parametrize("how", ["write", "upload", "rename", "copy"])
async def test_another_folder_meanwhile(
    client: MockHAClientWebSocket, home: Path, how: str
) -> None:
    """The new one can end up in another folder. Then the old one stays too."""
    text = (home / FILE).read_text("utf-8")
    await delete(client)
    (home / "www").rename(home / "moved")
    (home / "www").mkdir()

    if how == "upload":
        key = await begin(client)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        command = uploading(finish=key, expected=NEW)
    else:
        command = {
            "write": writing(FILE, "abcdef", NEW),
            "rename": changing("secrets.yaml", rename=FILE),
            "copy": changing("secrets.yaml", copy=FILE),
        }[how]
    assert "refused" not in (await ask(client, command))["result"]

    assert (home / FILE).exists()
    assert (home / "moved" / "floor.svg").read_text("utf-8") == text
    assert not aside(home)


async def test_room_for_the_old_one(
    client: MockHAClientWebSocket, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The half of the new one goes first: it can be what fills the disk."""
    before = everything(home)
    await delete(client)
    key = await begin(client)
    link = os.link

    def full(*args: Any, **kwargs: Any) -> None:
        """Have no room while the new one is there."""
        if list(home.rglob(".spook-*.tmp")):
            raise OSError(errno.ENOSPC, "No space left on device")
        link(*args, **kwargs)

    monkeypatch.setattr(os, "link", full)
    assert (await ask(client, uploading(stop=key)))["result"] == {"done": True}
    assert everything(home) == before


async def test_no_way_back(
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """When even that does not work, the log says where the old one is."""
    await delete(client)
    monkeypatch.setattr(config_folder_kept, "put_back", Mock(side_effect=OSError))
    await ask(client, uploading(restore=FILE))
    [left] = aside(home)
    said = [r.message for r in caplog.records if r.levelno == logging.WARNING]
    assert any(left.name in message for message in said)
    assert "floor.svg" not in caplog.text


async def test_many(client: MockHAClientWebSocket, home: Path) -> None:
    """Somebody who deletes a lot does not take every file Home Assistant can open."""
    many = [f"www/{number}.jpg" for number in range(MAX_KEPT + 20)]
    for path in many:
        write(home / path, path)
    before = files_open()
    for path in many:
        marker = marker_of((home / path).lstat())
        answer = await ask(client, deleting(path, marker=marker))
        assert answer["result"] == {"done": True}

    assert len(aside(home)) == MAX_KEPT
    # A few are of the threads that did it.
    assert files_open() - before <= MAX_KEPT + 10

    # The oldest went for good, the last ones can still come back.
    for path in (many[0], many[-1]):
        await ask(client, uploading(restore=path))
    assert (home / many[-1]).read_text("utf-8") == many[-1]
    assert not (home / many[0]).exists()


@pytest.mark.parametrize("size", ["large", "small"])
async def test_keeps_rights(
    client: MockHAClientWebSocket, home: Path, size: str
) -> None:
    """A script somebody replaces can still be run, and only by the same people."""
    (home / FILE).chmod(OWN_RIGHTS)
    await delete(client)
    if size == "large":
        key = await begin(client)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        await ask(client, uploading(finish=key, expected=NEW))
    else:
        await ask(client, writing(FILE, "abcdef", NEW))
    assert (home / FILE).read_text("utf-8") == "abcdef"
    assert (home / FILE).stat().st_mode & 0o7777 == OWN_RIGHTS


async def test_folder_that_does_not_clear(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A deleted folder is gone, and what is left of it goes a little later."""
    rmdir = os.rmdir

    def refuse(*_: Any, **__: Any) -> None:
        """Refuse, like a disk that has enough of it."""
        raise PermissionError

    monkeypatch.setattr(os, "rmdir", refuse)
    answer = await ask(client, deleting("www", folder=True, recursive=True))
    assert answer["result"] == {"done": True}
    assert not (home / "www").exists()
    assert len(aside(home)) == 1

    monkeypatch.setattr(os, "rmdir", rmdir)
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await settle(hass, home)
    assert not (home / "www").exists()


async def test_lost_before_it_started(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
) -> None:
    """VS Code asks for the old one over its next connection."""
    before = everything(home)
    await delete(client)
    await client.close()

    again = await hass_ws_client(hass)
    await ask(again, CHECK)
    key = (await ask(again, uploading(start=FILE, size=0)))["result"]["upload"]
    await ask(again, uploading(stop=key))
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize(
    "command",
    [
        writing(FILE, "new", seen("something else")),
        changing("nothing.yaml", rename=FILE),
        changing("nothing.yaml", copy=FILE),
    ],
)
async def test_refused(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    command: dict[str, Any],
) -> None:
    """What the home refuses to put there gives the old one back."""
    before = everything(home)
    await delete(client)
    assert "refused" in (await ask(client, command))["result"]
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize(
    ("command", "text"),
    [
        (writing(FILE, "new", NEW), "new"),
        (changing("secrets.yaml", rename=FILE), None),
        (changing("secrets.yaml", copy=FILE), None),
    ],
)
async def test_other_ways(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    command: dict[str, Any],
    text: str | None,
) -> None:
    """A small file, a move and a copy take its place in one go."""
    text = text or (home / "secrets.yaml").read_text("utf-8")
    await delete(client)
    assert "refused" not in (await ask(client, command))["result"]
    await settle(hass, home)
    assert (home / FILE).read_text("utf-8") == text


async def test_name_taken(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """The old one never comes back over a file of somebody else."""
    await delete(client)
    key = await begin(client)
    (home / FILE).write_text("<other/>", encoding="utf-8")
    await ask(client, uploading(stop=key))
    await settle(hass, home)
    assert (home / FILE).read_text("utf-8") == "<other/>"


async def test_deleted_twice(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Only the last one waits."""
    await delete(client)
    (home / FILE).write_text("<second/>", encoding="utf-8")
    await delete(client)
    await hass.async_block_till_done(wait_background_tasks=True)
    await ask(client, uploading(stop=await begin(client)))
    await settle(hass, home)
    assert (home / FILE).read_text("utf-8") == "<second/>"


async def test_somebody_else(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
) -> None:
    """Another administrator does not get back what they did not delete."""
    await delete(client)
    other = await hass.auth.async_create_user("Other", group_ids=["system-admin"])
    token = await hass.auth.async_create_refresh_token(other, "http://localhost")
    theirs = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    await ask(theirs, CHECK)
    await ask(theirs, uploading(stop=await begin(theirs)))
    await hass.async_block_till_done()
    assert not (home / FILE).exists()

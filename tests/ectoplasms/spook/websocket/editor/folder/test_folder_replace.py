"""Replacing a file, the way VS Code does it: delete it, then send the new one."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from contextlib import contextmanager
from datetime import timedelta
import errno
import os
from pathlib import Path
import threading
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import ANY, patch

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
    folder_change,
    folder_upload,
    folder_write,
)
from custom_components.spook.ectoplasms.spook.websocket.editor.folder.folder_upload import (
    MAX_SILENCE,
)
from custom_components.spook.writing.config_folder import marker_of, marker_of_folder
from custom_components.spook.writing import config_folder_files
from custom_components.spook.writing.config_folder_files import MAX_FILE
from pytest_homeassistant.common import async_fire_time_changed
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask
from tests.writing.config_folder_home import everything, write

from .folder_requests import (
    NEW,
    aside,
    begin,
    changing,
    data,
    deleting,
    listing,
    settle,
    uploading,
    writing,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

FILE = "www/floor.svg"
OWN_RIGHTS = 0o700


def files_open() -> int:
    """Return how many files and folders this process has open."""
    return len(list(Path("/dev/fd").iterdir()))


async def delete(client: MockHAClientWebSocket, *, received: bool = True) -> str:
    """Delete the file, as the first half of replacing it.

    Returns the name it has for as long as it waits for the new one, and lets the
    home know that it got here.
    """
    look = {"type": "spook/editor/folder_look", "path": FILE}
    entry = (await ask(client, look))["result"]["entry"]
    answer = await ask(client, deleting(FILE, marker=entry["marker"]))
    assert answer["result"] == {"done": True, "aside": ANY}
    old = answer["result"]["aside"]
    if received:
        assert (await ask(client, uploading(received=old)))["result"] == {"done": True}
    return old


def replacing(how: str, old: str) -> dict[str, Any]:
    """Put something in the place of the file in one go, with its name of now."""
    return {
        "write": writing(FILE, "abcdef", {"aside": old}),
        "rename": changing("secrets.yaml", rename=FILE, aside=old),
        "copy": changing("secrets.yaml", copy=FILE, aside=old),
    }[how]


@contextmanager
def slow(where: Any, name: str) -> Iterator[threading.Event]:
    """Let one step wait for a slow disk, until the end of this."""
    busy, release = threading.Event(), threading.Event()
    real = getattr(where, name)

    def slowly(*args: Any, **kwargs: Any) -> Any:
        """Say that it is there, and wait."""
        busy.set()
        release.wait(5)
        return real(*args, **kwargs)

    with patch.object(where, name, slowly):
        try:
            yield busy
        finally:
            release.set()


async def names(client: MockHAClientWebSocket, path: str) -> set[str]:
    """Return the names everybody sees in a folder."""
    [folder] = (await ask(client, listing(path)))["result"]["folders"]
    return {entry["name"] for entry in folder["entries"]}


async def test_nothing_follows(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """A deleted file is gone at once for everybody, and for good soon."""
    await delete(client)
    assert not (home / FILE).exists()
    assert len(aside(home)) == 1
    assert not await names(client, "www")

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
    key = await begin(client, FILE, await delete(client))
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
    key = await begin(client, FILE, await delete(client))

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
    old = await delete(client)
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

    answer = await ask(client, uploading(start=FILE, size=size, aside=old))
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
    old = await delete(client)
    if why == "still sending":
        # The home did not hear yet that this connection is gone.
        await begin(client, FILE, old)

    again = await hass_ws_client(hass)
    await ask(again, CHECK)
    full = SimpleNamespace(f_bavail=0, f_frsize=1)
    with patch.object(os, "statvfs", return_value=full):
        answer = await ask(again, uploading(restore=old))
    assert answer["result"] == {"done": True}
    assert (home / FILE).exists()
    await settle(hass, home)
    assert everything(home) == before

    # Once more is no harm.
    assert (await ask(again, uploading(restore=old)))["result"] == {"done": True}
    assert everything(home) == before


async def test_restore_on_its_way(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
) -> None:
    """The answer waits for the old one when the home gives it back already."""
    old = await delete(client)
    await begin(client, FILE, old)
    again = await hass_ws_client(hass)
    await ask(again, CHECK)
    with slow(config_folder_kept, "put_back") as busy:
        await client.close()
        assert await asyncio.to_thread(busy.wait, 5)
        asking = hass.async_create_task(ask(again, uploading(restore=old)))
        await asyncio.sleep(0.1)
        assert not asking.done()

    assert (await asking)["result"] == {"done": True}
    assert (home / FILE).exists()


@pytest.mark.parametrize("how", ["write", "rename", "copy"])
async def test_restore_while_it_is_replaced(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
    how: str,
) -> None:
    """The answer also waits for something that is not over yet, and then fails."""
    before = everything(home)
    old = await delete(client)
    again = await hass_ws_client(hass)
    await ask(again, CHECK)

    def full(*_: Any, **__: Any) -> None:
        """Have no room."""
        raise OSError(errno.ENOSPC, "No space left on device")

    where = folder_write if how == "write" else folder_change
    step = "finish_draft" if how == "write" else how
    with (
        patch.object(
            config_folder_kept,
            "async_put_back",
            wraps=config_folder_kept.async_put_back,
        ) as put_back,
        patch.object(where, step, full),
        slow(where, step) as busy,
    ):
        changes = hass.async_create_task(ask(client, replacing(how, old)))
        assert await asyncio.to_thread(busy.wait, 5)
        asking = hass.async_create_task(ask(again, uploading(restore=old)))
        await asyncio.sleep(0.1)
        assert not asking.done()
        # It only waits. There is nothing for it to give back.
        put_back.assert_not_called()

    assert (await asking)["result"] == {"done": True}
    assert everything(home) == before
    assert (await changes)["result"] == {"refused": "no_space"}


async def test_restore_beside_another_window(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
) -> None:
    """The old one of one window is not the business of the upload of another."""
    first = await delete(client)
    await begin(client, FILE, first)
    (home / FILE).write_text("<second/>", encoding="utf-8")
    other = await hass_ws_client(hass)
    await ask(other, CHECK)
    key = await begin(other, FILE, await delete(other))

    await ask(client, uploading(restore=first))
    assert (home / FILE).read_text("utf-8") == "<svg/>"
    more = uploading(add=key, offset=3, data=data("def"))
    assert (await ask(other, more))["result"] == {"written": 6}

    # Nor what another window deleted, and has no new one for yet.
    await ask(other, uploading(stop=key))
    second = await delete(other)
    await ask(client, uploading(restore=first))
    assert not (home / FILE).exists()
    await ask(other, uploading(restore=second))
    assert (home / FILE).exists()


@pytest.mark.parametrize("new", ["started", "never came"])
async def test_folder_moves_meanwhile(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, new: str
) -> None:
    """The old one comes back in its folder, also when that is elsewhere."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    key = await begin(client, FILE, old) if new == "started" else None
    answer = await ask(client, changing("www", rename="packages/www"))
    assert answer["result"]["done"]

    if key:
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        answer = await ask(client, uploading(finish=key, expected=NEW))
        assert "refused" in answer["result"]
    else:
        await ask(client, uploading(restore=old))
    await settle(hass, home)
    assert (home / "packages" / FILE).read_text("utf-8") == text
    assert not (home / "www").exists()


@pytest.mark.parametrize("how", ["write", "upload", "rename", "copy"])
async def test_another_folder_meanwhile(
    client: MockHAClientWebSocket, home: Path, how: str
) -> None:
    """The new one can end up in another folder. Then the old one stays too."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    (home / "www").rename(home / "moved")
    (home / "www").mkdir()

    if how == "upload":
        key = await begin(client, FILE, old)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        command = uploading(finish=key, expected=NEW)
    else:
        command = replacing(how, old)
    assert "refused" not in (await ask(client, command))["result"]

    assert (home / FILE).exists()
    assert (home / "moved" / "floor.svg").read_text("utf-8") == text
    assert not aside(home)


async def test_room_for_the_old_one(
    client: MockHAClientWebSocket, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The half of the new one goes first: it can be what fills the disk."""
    before = everything(home)
    key = await begin(client, FILE, await delete(client))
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
    """When the disk is full, everybody sees the old one, next to its place."""
    old = await delete(client)

    def full(*_: Any, **__: Any) -> None:
        """Have no room for a second name, nor for another file."""
        raise OSError(errno.ENOSPC, "No space left on device")

    with monkeypatch.context() as patched:
        patched.setattr(os, "link", full)
        patched.setattr(config_folder_files, "_claim_free_name", full)
        await ask(client, uploading(restore=old))
    assert await names(client, "www") == {old}
    assert (home / "www" / old).read_text("utf-8") == "<svg/>"
    assert "floor.svg" not in caplog.text


async def test_many(client: MockHAClientWebSocket, home: Path) -> None:
    """Somebody who deletes a lot does not take every file Home Assistant can open."""
    many = [f"www/{number}.jpg" for number in range(MAX_KEPT + 20)]
    for path in many:
        write(home / path, path)
    before = files_open()
    olds = []
    for path in many:
        marker = marker_of((home / path).lstat())
        answer = await ask(client, deleting(path, marker=marker))
        olds.append(answer["result"]["aside"])
        await ask(client, uploading(received=olds[-1]))

    assert len(aside(home)) == MAX_KEPT
    # A few are of the threads that did it.
    assert files_open() - before <= MAX_KEPT + 10

    # The oldest went for good, the last ones can still come back.
    for old in (olds[0], olds[-1]):
        await ask(client, uploading(restore=old))
    assert (home / many[-1]).read_text("utf-8") == many[-1]
    assert not (home / many[0]).exists()


@pytest.mark.parametrize("size", ["large", "small"])
async def test_keeps_rights(
    client: MockHAClientWebSocket, home: Path, size: str
) -> None:
    """A script somebody replaces can still be run, and only by the same people."""
    (home / FILE).chmod(OWN_RIGHTS)
    old = await delete(client)
    if size == "large":
        key = await begin(client, FILE, old)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        await ask(client, uploading(finish=key, expected=NEW))
    else:
        await ask(client, replacing("write", old))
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
    marker = marker_of_folder((home / "www").stat())
    command = deleting("www", folder=True, recursive=True, marker=marker)
    assert (await ask(client, command))["result"] == {"done": True}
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
    old = await delete(client)
    await client.close()

    again = await hass_ws_client(hass)
    await ask(again, CHECK)
    await ask(again, uploading(stop=await begin(again, FILE, old)))
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize(
    "change",
    [
        {"rename": FILE},
        {"copy": FILE},
    ],
)
async def test_refused(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    change: dict[str, str],
) -> None:
    """What the home refuses to put there gives the old one back."""
    before = everything(home)
    command = changing("nothing.yaml", **change, aside=await delete(client))
    assert "refused" in (await ask(client, command))["result"]
    await settle(hass, home)
    assert everything(home) == before


@pytest.mark.parametrize("how", ["write", "rename", "copy"])
async def test_other_ways(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    how: str,
) -> None:
    """A small file, a move and a copy take its place in one go."""
    secrets = (home / "secrets.yaml").read_text("utf-8")
    text = "abcdef" if how == "write" else secrets
    command = replacing(how, await delete(client))
    assert "refused" not in (await ask(client, command))["result"]
    await settle(hass, home)
    assert (home / FILE).read_text("utf-8") == text


@pytest.mark.parametrize(
    "how", ["stop", "finish", "lost", "restore", "write", "rename", "copy"]
)
async def test_name_taken(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    home: Path,
    how: str,
) -> None:
    """When another person made a file there meanwhile, both files stay."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    uploads = how in {"stop", "finish", "lost"}
    key = await begin(client, FILE, old) if uploads else ""
    (home / FILE).write_text("<other/>", encoding="utf-8")

    if how == "lost":
        await client.close()
        client = await hass_ws_client(hass)
        await ask(client, CHECK)
    elif how == "finish":
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        answer = await ask(client, uploading(finish=key, expected=NEW))
        assert answer["result"] == {"refused": "exists"}
    else:
        ends = {"stop": uploading(stop=key), "restore": uploading(restore=old)}
        await ask(client, ends.get(how) or replacing(how, old))

    # Not even later. Nothing holds on to it any more.
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert (home / FILE).read_text("utf-8") == "<other/>"
    assert (home / "www" / old).read_text("utf-8") == text
    assert await names(client, "www") == {"floor.svg", old}


@pytest.mark.parametrize("size", ["one message", "parts"])
async def test_saw_only_the_name(
    client: MockHAClientWebSocket, home: Path, size: str
) -> None:
    """A listing that knows the file of another person is no yes to losing it."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    (home / FILE).write_text("<other/>", encoding="utf-8")
    [folder] = (await ask(client, listing("www")))["result"]["folders"]
    saw = {"marker": folder["entries"][0]["marker"]}

    if size == "parts":
        key = await begin(client, FILE, old)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        command = uploading(finish=key, expected=saw)
    else:
        command = replacing("write", old)
    assert (await ask(client, command))["result"] == {"refused": "exists"}
    assert (home / FILE).read_text("utf-8") == "<other/>"
    assert (home / "www" / old).read_text("utf-8") == text


async def test_new_one_in_another_folder(
    client: MockHAClientWebSocket, home: Path
) -> None:
    """A new one that arrives elsewhere is no reason to lose the old one."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    (home / "www").rename(home / "moved")
    (home / "www").mkdir()
    write(home / "moved" / "floor.svg", "<other/>")

    assert "refused" not in (await ask(client, replacing("write", old)))["result"]
    assert (home / FILE).read_text("utf-8") == "abcdef"
    assert (home / "moved" / "floor.svg").read_text("utf-8") == "<other/>"
    assert (home / "moved" / old).read_text("utf-8") == text


async def test_deleted_twice(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """Each one waits for its own new one."""
    first = await delete(client)
    (home / FILE).write_text("<second/>", encoding="utf-8")
    second = await delete(client)
    await ask(client, uploading(stop=await begin(client, FILE, second)))
    assert (home / FILE).read_text("utf-8") == "<second/>"
    await ask(client, uploading(restore=first))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert (home / FILE).read_text("utf-8") == "<second/>"
    assert (home / "www" / first).read_text("utf-8") == "<svg/>"


@pytest.mark.parametrize("how", ["write", "upload", "rename", "copy"])
@pytest.mark.parametrize("first", ["the other", "the restore"])
async def test_without_the_name(
    client: MockHAClientWebSocket, home: Path, how: str, first: str
) -> None:
    """What does not say the name takes nothing, whoever sends it, nor loses it."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client)
    key = await begin(client, FILE) if how == "upload" else ""
    if first == "the restore":
        await ask(client, uploading(restore=old))

    if key:
        more = uploading(add=key, offset=3, data=data("def"))
        assert (await ask(client, more))["result"] == {"written": 6}
        command = uploading(finish=key, expected=NEW)
    else:
        command = {
            "write": writing(FILE, "abcdef", NEW),
            "rename": changing("secrets.yaml", rename=FILE),
            "copy": changing("secrets.yaml", copy=FILE),
        }[how]
    result = (await ask(client, command))["result"]

    if first == "the restore":
        assert result == {"refused": "exists"}
        assert (home / FILE).read_text("utf-8") == text
        return
    assert "refused" not in result
    new = (home / FILE).read_text("utf-8")
    assert new != text
    await ask(client, uploading(restore=old))
    assert (home / FILE).read_text("utf-8") == new
    assert (home / "www" / old).read_text("utf-8") == text


@pytest.mark.parametrize("how", ["write", "upload", "rename", "copy"])
async def test_after_its_time(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, how: str
) -> None:
    """A new one that takes longer than the old one waits needs an empty place."""
    old = await delete(client)
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await settle(hass, home)
    (home / FILE).write_text("<other/>", encoding="utf-8")
    look = {"type": "spook/editor/folder_look", "path": FILE}
    entry = (await ask(client, look))["result"]["entry"]

    if how == "upload":
        key = await begin(client, FILE, old)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        # Whatever it says that it saw since.
        command = uploading(finish=key, expected={"marker": entry["marker"]})
    else:
        command = replacing(how, old)
    assert (await ask(client, command))["result"] == {"refused": "exists"}
    assert (home / FILE).read_text("utf-8") == "<other/>"

    # And with an empty place, it is as good as any other new file.
    (home / FILE).unlink()
    if how == "upload":
        key = await begin(client, FILE, old)
        await ask(client, uploading(add=key, offset=3, data=data("def")))
        command = uploading(finish=key, expected=NEW)
    assert "refused" not in (await ask(client, command))["result"]


@pytest.mark.parametrize("new", ["came", "did not come"])
async def test_answer_lost(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, new: str
) -> None:
    """A deletion nobody heard about comes back, next to what came since."""
    text = (home / FILE).read_text("utf-8")
    old = await delete(client, received=False)
    if new == "came":
        await ask(client, writing(FILE, "new", NEW))
    async_fire_time_changed(hass, utcnow() + timedelta(seconds=KEEP_FOR + 1))
    await hass.async_block_till_done(wait_background_tasks=True)

    if new == "came":
        assert (home / FILE).read_text("utf-8") == "new"
        assert (home / "www" / old).read_text("utf-8") == text
    else:
        assert (home / FILE).read_text("utf-8") == text
        assert not aside(home)

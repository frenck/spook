"""Who gets into the configuration folder, and who does not any more."""

from __future__ import annotations

import asyncio
import gc
import json
import os
import threading
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock

import pytest

from homeassistant.auth.const import GROUP_ID_READ_ONLY
from homeassistant.helpers.recorder import DATA_INSTANCE

from custom_components.spook.ectoplasms.spook.editor import config_folder
from custom_components.spook.ectoplasms.spook.websocket.editor.folder import folder_list
from custom_components.spook.writing.config_folder import marker_of_folder
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal
from tests.writing.config_folder_home import CLOSED_FILES, SIGN_IN, everything, write

from .folder_requests import (
    EVERYTHING,
    NEW,
    changing,
    deleting,
    listing,
    reading,
    seen,
    uploading,
    writing,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

    from custom_components.spook.writing.config_folder import ConfigFolder

EACH = pytest.mark.parametrize(
    "command", EVERYTHING, ids=lambda command: command["type"]
)


@EACH
async def test_no_administrator(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    client: MockHAClientWebSocket,
    command: dict[str, Any],
) -> None:
    """The folder is for administrators, and nobody else."""
    _ = client
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert not (await ask(other, CHECK))["success"]
    assert await refusal(other, command) == "unauthorized"


@EACH
async def test_no_administrator_any_more(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    command: dict[str, Any],
) -> None:
    """Somebody who was an administrator when they connected is not one now."""
    user = next(user for user in await hass.auth.async_get_users() if user.is_admin)
    await hass.auth.async_update_user(user, group_ids=[GROUP_ID_READ_ONLY])
    before = everything(home)
    assert await refusal(client, command) == "unauthorized"
    assert everything(home) == before


@EACH
async def test_token_taken_back(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
    command: dict[str, Any],
) -> None:
    """A token that is gone opens nothing, before its connection closes too."""
    monkeypatch.setattr(hass.auth, "async_get_refresh_token", lambda _: None)
    before = everything(home)
    assert await refusal(client, command) == "unauthorized"
    assert everything(home) == before


async def test_token_taken_back_at_the_last_moment(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A write that is under way when the sign-in ends changes nothing."""
    find = hass.auth.async_get_refresh_token
    # There until it is ready to swap: three times around the look at which
    # file it is, when the write asks for a turn, and when it gets one.
    there = iter([True] * 5)
    monkeypatch.setattr(
        hass.auth,
        "async_get_refresh_token",
        lambda token: find(token) if next(there, False) else None,
    )
    before = everything(home)
    command = writing("secrets.yaml", "x", seen("wifi: hunter2\n"))
    assert await refusal(client, command) == "unauthorized"
    assert next(there, None) is None
    assert everything(home) == before


@pytest.mark.parametrize("path", CLOSED_FILES)
async def test_closed(client: MockHAClientWebSocket, home: Path, path: str) -> None:
    """No request gets to a sign-in, and no answer names what is in there."""
    before = everything(home)
    folder = path.split("/", maxsplit=1)[0]
    for command in (
        reading(path),
        {"type": "spook/editor/folder_look", "path": path, "hash": True},
        writing(path, "x", seen(SIGN_IN)),
        uploading(start=path, size=1),
        deleting(path),
        deleting(folder, folder=True, recursive=True),
        changing(folder, rename="mine"),
        changing(folder, copy="mine"),
        changing("www", rename=folder),
        listing(folder),
        {"type": "spook/editor/folder_search", "query": SIGN_IN},
    ):
        response = await ask(client, command)
        assert SIGN_IN not in json.dumps(response["result"])
        assert "hash" not in json.dumps(response["result"])
    assert everything(home) == before


@pytest.mark.parametrize("path", ["../x", "/etc/hosts", "a/../../x", "", "a//b"])
async def test_no_path(client: MockHAClientWebSocket, home: Path, path: str) -> None:
    """A path that is none is refused, and the answer does not repeat it."""
    before = everything(home)
    for command in (
        reading(path),
        writing(path, "x", NEW),
        deleting(path),
        changing("www", rename=path),
        changing("www", copy=path),
        uploading(start=path, size=1),
    ):
        response = await ask(client, command)
        if path:
            result = response["result"]
            assert result.get("files", [result]) == [{"refused": "name"}]
        else:
            assert response["error"]["code"] == "invalid_format"
    assert everything(home) == before


async def test_recorder_elsewhere(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path
) -> None:
    """The database of this home is closed where it is."""
    write(home / "data" / "house.db", SIGN_IN)
    write(home / "zha" / "network.db", SIGN_IN)
    hass.data[DATA_INSTANCE] = SimpleNamespace(  # type: ignore[assignment]
        db_url=f"sqlite:///{home}/data/house.db"
    )
    hass.data["zha"] = SimpleNamespace(yaml_config={"database_path": "zha/network.db"})
    for path, why in (("data/house.db", "database"), ("zha/network.db", "keys")):
        assert (await ask(client, reading(path)))["result"] == {
            "files": [{"refused": "closed", "why": why}]
        }
        folder = path.split("/", maxsplit=1)[0]
        marker = marker_of_folder((home / folder).stat())
        delete = deleting(folder, folder=True, recursive=True, marker=marker)
        assert (await ask(client, delete))["result"] == {"refused": "holds_closed"}

    for url in ("mysql://me:secret@database/house", "nonsense", "sqlite://"):
        hass.data[DATA_INSTANCE].db_url = url
        [answer] = (await ask(client, reading("data/house.db")))["result"]["files"]
        assert "data" in answer
    del hass.data["zha"]


async def test_disk_is_read_elsewhere(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Where the database really is, is looked up without holding up the home."""
    hass.data[DATA_INSTANCE] = SimpleNamespace(  # type: ignore[assignment]
        db_url=f"sqlite:///{home}/data/house.db"
    )
    realpath, loop = os.path.realpath, threading.get_ident()
    threads: list[int] = []

    def watched(path: Any, **options: Any) -> Any:
        """Remember who asks where something is."""
        threads.append(threading.get_ident())
        return realpath(path, **options)

    monkeypatch.setattr(os.path, "realpath", watched)
    look = {"type": "spook/editor/folder_look", "path": "www/floor.svg"}
    # The second time, the first one is cleared for good.
    for _ in range(2):
        write(home / "www" / "floor.svg", "x")
        entry = (await ask(client, look))["result"]["entry"]
        await ask(client, deleting("www/floor.svg", marker=entry["marker"]))
    await ask(client, writing("www/floor.svg", "x", NEW))
    for command in EVERYTHING:
        await ask(client, command)
    await hass.async_block_till_done()

    assert threads
    assert loop not in threads


async def test_turns(
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A few at a time for the whole home, and not more waiting than makes sense."""
    release = threading.Event()
    all_busy = threading.Event()
    counting = threading.Lock()
    running = most = 0

    def slowly(*_: Any) -> list[Any]:
        """Count how many are busy at once."""
        nonlocal running, most
        with counting:
            running += 1
            most = max(most, running)
            if running == config_folder.AT_A_TIME:
                all_busy.set()
        release.wait(5)
        with counting:
            running -= 1
        return []

    monkeypatch.setattr(folder_list, "_list", slowly)
    monkeypatch.setattr(config_folder, "MAX_WAITING", 3)
    asked = config_folder.AT_A_TIME + 3
    for _ in range(asked + 1):
        await client.send_json_auto_id(listing(""))
    # The one too many does not wait for the others.
    assert (await client.receive_json())["result"] == {"refused": "busy"}
    # On a busy machine a thread can take a moment to start.
    assert await asyncio.to_thread(all_busy.wait, 5)
    release.set()
    for _ in range(asked):
        assert (await client.receive_json())["result"] == {"folders": []}
    assert most == config_folder.AT_A_TIME


@pytest.mark.parametrize("fails", [False, True])
async def test_cancelled_while_it_writes(
    hass: HomeAssistant,
    home: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    *,
    fails: bool,
) -> None:
    """A request that is cancelled keeps the others out until its disk is still."""
    _ = home
    # Who it is does not matter here, only what is still busy.
    monkeypatch.setattr(config_folder.FolderAccess, "check", lambda _: None)
    access = config_folder.FolderAccess(hass, Mock(), Mock())
    busy, release = threading.Event(), threading.Event()
    done: list[str] = []

    def slowly(_: ConfigFolder) -> None:
        """Write until the test says so."""
        busy.set()
        release.wait(5)
        done.append("first")
        if fails:
            raise OSError

    first = hass.async_create_background_task(
        access.change(("automations.yaml",), slowly), "first"
    )
    assert await asyncio.to_thread(busy.wait, 5)
    second = hass.async_create_background_task(
        access.change(("automations.yaml",), lambda _: done.append("second")), "second"
    )

    # Stopping cancels everything Home Assistant knows of, and more than once.
    # pylint: disable-next=protected-access
    running = hass._background_tasks  # noqa: SLF001
    for _ in range(2):
        for task in running - {second}:
            task.cancel()
        await asyncio.sleep(0.05)
        assert not first.done()
        assert not second.done()
    assert not done

    release.set()
    with pytest.raises(asyncio.CancelledError):
        await first
    await second
    assert done == ["first", "second"]

    del first
    gc.collect()
    assert "never retrieved" not in caplog.text


async def test_loop_stays_free(
    client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A slow disk does not stop the home."""
    release = threading.Event()
    monkeypatch.setattr(folder_list, "_list", lambda *_: [release.wait(5)])
    await client.send_json_auto_id(listing(""))
    await asyncio.sleep(0)
    release.set()
    assert (await client.receive_json())["result"] == {"folders": [True]}


async def test_nothing_in_the_log(
    client: MockHAClientWebSocket, home: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Neither a path nor a text ends up in the log of the home."""
    caplog.clear()
    write(home / "my-private-name.yaml", "my-private-text")
    (home / "broken").symlink_to("my-private-name-2")
    for command in (
        reading("my-private-name.yaml"),
        reading("my-private-name.yaml/x"),
        reading("broken"),
        writing("my-private-name.yaml", "my-private-text-2", NEW),
        writing("my-private-name.yaml", "x", seen("my-private-text")),
        changing("my-private-name.yaml", rename=".storage/my-private-name"),
        {"type": "spook/editor/folder_search", "query": "my-private"},
    ):
        await ask(client, command)
    ours = [record for record in caplog.records if "spook" in record.name]
    assert not any("my-private" in record.getMessage() for record in ours)

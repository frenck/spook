"""What VS Code can do in the configuration folder, over the connection."""

from __future__ import annotations

import asyncio
from base64 import b64decode
import threading
from typing import TYPE_CHECKING, Any, override

import pytest
import voluptuous as vol

from homeassistant.components.websocket_api.const import SIGNAL_WEBSOCKET_DISCONNECTED

from custom_components.spook.ectoplasms.spook.websocket.editor.folder import (
    folder_list,
    folder_read,
)
from custom_components.spook.writing.config_folder import marker_of_folder
from custom_components.spook.writing.config_folder_files import CHUNK, read_part
from custom_components.spook.writing.config_writing import kind_of, mutation_lock
from custom_components.spook.writing.config_writing import writing as config_lock
from tests.dispatcher_helpers import listen
from tests.ectoplasms.spook.websocket.editor.requests import ask, refusal
from tests.writing.config_folder_home import write

from .folder_requests import (
    NEW,
    changing,
    data,
    deleting,
    listing,
    reading,
    seen,
    writing,
)

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant

    from custom_components.spook.writing.config_folder import ConfigFolder


async def read(
    client: MockHAClientWebSocket, *paths: str, **part: Any
) -> list[dict[str, Any]]:
    """Return the answer for each file."""
    answer = await ask(client, reading(*paths, **part))
    files: list[dict[str, Any]] = answer["result"]["files"]
    return files


async def test_list(client: MockHAClientWebSocket) -> None:
    """Several folders in one question, each with its own answer."""
    command = listing("packages", "nowhere", ".storage")
    packages, nowhere, storage = (await ask(client, command))["result"]["folders"]
    assert [entry["name"] for entry in packages["entries"]] == ["kitchen.yaml"]
    assert nowhere == {"path": "nowhere", "refused": "missing"}
    assert storage == {"path": ".storage", "refused": "closed", "why": "settings"}

    command["folders"] = [{"path": "packages", "marker": packages["marker"]}]
    again = (await ask(client, command))["result"]["folders"]
    assert again == [{"path": "packages", "marker": packages["marker"]}]


async def test_list_a_lot(
    client: MockHAClientWebSocket, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One answer has each folder once, and an end to how much that is."""
    command = listing("packages", "packages", "www", "packages")
    folders = (await ask(client, command))["result"]["folders"]
    assert [folder["path"] for folder in folders] == ["packages", "www"]
    marker = folders[0]["marker"]

    # Looking at a folder that did not change is as much work.
    monkeypatch.setattr(folder_list, "MAX_LISTED", 1)
    command = listing("packages", "www", "")
    command["folders"][0]["marker"] = marker
    folders = (await ask(client, command))["result"]["folders"]
    assert folders == [
        {"path": "packages", "marker": marker},
        {"path": "www", "refused": "busy"},
        {"path": "", "refused": "busy"},
    ]


async def test_read(client: MockHAClientWebSocket, home: Path) -> None:
    """A file comes as it is, a large one in parts, and secrets.yaml too."""
    [result] = await read(client, "secrets.yaml")
    assert b64decode(result["data"]) == b"wifi: hunter2\n"

    raw = bytes(range(256)) * (CHUNK // 128) + b"end"
    (home / "www" / "large.bin").write_bytes(raw)
    [first] = await read(client, "www/large.bin")
    text = b64decode(first["data"])
    while len(text) < first["size"]:
        [part] = await read(
            client, "www/large.bin", offset=len(text), marker=first["marker"]
        )
        text += b64decode(part["data"])
    assert text == raw


async def test_read_many(client: MockHAClientWebSocket, home: Path) -> None:
    """Each file is judged on its own, and the answers keep their order."""
    write(home / ".storage" / "auth", "sign-in")
    (home / "link.yaml").symlink_to("secrets.yaml")
    (home / "broken.yaml").symlink_to("gone.yaml")
    answers = await read(
        client,
        "secrets.yaml",
        ".storage/auth",
        "../outside.yaml",
        "gone.yaml",
        "broken.yaml",
        "www",
        "link.yaml",
        "automations.yaml",
    )

    refused = [answer.get("refused") for answer in answers]
    assert refused[0] is refused[6] is refused[7] is None
    assert refused[1:3] == ["closed", "name"]
    assert all(refused[3:6])
    assert b64decode(answers[6]["data"]) == b"wifi: hunter2\n"
    assert b64decode(answers[7]["data"]) == b"[]\n"


async def test_read_limits(client: MockHAClientWebSocket, home: Path) -> None:
    """What does not fit in an answer is said, and comes when asked again."""
    half = "x" * (CHUNK // 2 + 1)
    names = [f"packages/{number}.yaml" for number in range(4)]
    for name in names:
        write(home / name, half)

    answers = await read(client, *names)
    assert ["data" in answer for answer in answers] == [True, True, False, False]
    assert answers[2:] == [{"refused": "busy"}] * 2
    assert all("data" in answer for answer in await read(client, *names[2:]))

    many = ["secrets.yaml"] * 100
    assert all("data" in answer for answer in await read(client, *many))
    far = "a/" * 512 + "b"
    for command in (reading(), reading(*many, "secrets.yaml"), reading(far)):
        assert await refusal(client, command) == "invalid_format"


def test_read_far_too_many() -> None:
    """A list without an end is refused before anything looks at what is in it."""

    class Items(list[dict[str, str]]):
        """A list that knows whether somebody went through it."""

        looked_at = False

        @override
        def __iter__(self) -> Iterator[dict[str, str]]:
            """Remember it."""
            self.looked_at = True
            return super().__iter__()

    files = Items([{"path": "secrets.yaml"}] * 50_000)
    with pytest.raises(vol.Invalid, match="length of value"):
        vol.Schema(folder_read.SpookWebSocketCommand.schema)({"files": files})
    assert not files.looked_at


async def test_read_for_nobody(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The home stops halfway once the editor that asked is gone."""
    started, release = threading.Event(), threading.Event()
    disconnected = asyncio.Event()
    listen(hass, SIGNAL_WEBSOCKET_DISCONNECTED, disconnected.set)
    asked: list[str] = []

    def slowly(folder: ConfigFolder, path: str, *part: Any) -> tuple[str, int, bytes]:
        """Read the first file until the editor is gone."""
        asked.append(path)
        started.set()
        release.wait(5)
        return read_part(folder, path, *part)

    monkeypatch.setattr(folder_read, "read_part", slowly)
    await client.send_json_auto_id(reading("secrets.yaml", "automations.yaml"))
    assert await asyncio.to_thread(started.wait, 5)
    await client.close()
    await asyncio.wait_for(disconnected.wait(), 5)
    release.set()
    await hass.async_block_till_done()
    assert asked == ["secrets.yaml"]


async def test_write(client: MockHAClientWebSocket, home: Path) -> None:
    """A save says what the file is now, and does not go over something else."""
    path = "packages/kitchen.yaml"
    command = writing(path, "light: [a]\n", seen("light: []\n"))
    result = (await ask(client, command))["result"]
    assert result["hash"] == seen("light: [a]\n")["hash"]
    assert (home / path).read_text("utf-8") == "light: [a]\n"

    # The same request again, like after a lost connection, does nothing.
    assert (await ask(client, command))["result"] == {"refused": "changed"}
    look = {"type": "spook/editor/folder_look", "path": path, "hash": True}
    assert (await ask(client, look))["result"]["entry"]["hash"] == result["hash"]

    assert (await ask(client, writing(path, "x", NEW)))["result"] == {
        "refused": "exists"
    }
    broken = {**writing("x", "x", NEW), "data": "?"}
    assert (await ask(client, broken))["result"] == {"refused": "changed"}
    large = {**writing("x", "", NEW), "data": data("x" * (CHUNK + 10))}
    assert await refusal(client, large) == "invalid_format"
    assert not (home / "x").exists()


async def test_change(client: MockHAClientWebSocket, home: Path) -> None:
    """Make, rename, copy and delete."""
    for command in (
        changing("new", make=True),
        changing("packages/kitchen.yaml", rename="new/kitchen.yaml"),
        changing("new", copy="newer"),
    ):
        answer = (await ask(client, command))["result"]
        # The marker a listing gives what is there now.
        to = command["change"].get("rename") or command["change"].get("copy")
        look = {"type": "spook/editor/folder_look", "path": to or command["path"]}
        entry = (await ask(client, look))["result"]["entry"]
        assert answer == {"done": True, "marker": entry["marker"]}
    marker = marker_of_folder((home / "new").stat())
    command = deleting("new", folder=True, recursive=True, marker=marker)
    assert (await ask(client, command))["result"] == {"done": True}
    assert not (home / "new").exists()
    assert (home / "newer" / "kitchen.yaml").read_text("utf-8") == "light: []\n"

    # A folder in the place of the file somebody saw, and one that is not empty.
    assert (await ask(client, deleting("newer")))["result"] == {"refused": "changed"}
    marker = marker_of_folder((home / "newer").stat())
    command = deleting("newer", folder=True, marker=marker)
    assert (await ask(client, command))["result"] == {"refused": "not_empty"}
    assert (home / "newer" / "kitchen.yaml").exists()

    both = changing("newer", rename="new", make=True)
    assert await refusal(client, both) == "invalid_format"


async def test_search(client: MockHAClientWebSocket) -> None:
    """The home looks for text, without the folders somebody leaves out."""
    command = {"type": "spook/editor/folder_search", "query": "domain = 'mine'"}
    found = (await ask(client, command))["result"]["matches"]
    assert [match["path"] for match in found] == ["custom_components/mine/__init__.py"]
    command["skip"] = ["custom_components"]
    assert (await ask(client, command))["result"]["matches"] == []


async def test_reads_before_it_waits(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Comparing a large text does not hold up what others write."""
    command = writing("secrets.yaml", "x", seen("something else"))
    async with config_lock(hass), asyncio.timeout(5):
        assert (await ask(client, command))["result"] == {"refused": "changed"}


@pytest.mark.parametrize("path", ["automations.yaml", "link.yaml"])
async def test_waits_for_the_editor(
    hass: HomeAssistant, client: MockHAClientWebSocket, home: Path, path: str
) -> None:
    """The editor of Home Assistant is not disturbed halfway a save."""
    (home / "link.yaml").symlink_to("automations.yaml")
    async with mutation_lock(hass, kind_of("automation")):
        await client.send_json_auto_id(writing(path, "[ ]\n", seen("[]\n")))
        for _ in range(5):
            await asyncio.sleep(0.02)
        assert (home / "automations.yaml").read_text("utf-8") == "[]\n"
    assert "marker" in (await client.receive_json())["result"]
    assert (home / "automations.yaml").read_text("utf-8") == "[ ]\n"

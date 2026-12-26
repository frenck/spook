"""What VS Code can do in the configuration folder, over the connection."""

from __future__ import annotations

import asyncio
from base64 import b64decode
from typing import TYPE_CHECKING

import pytest

from custom_components.spook.ectoplasms.spook.websocket.editor.folder import folder_list
from custom_components.spook.writing.config_folder import marker_of_folder
from custom_components.spook.writing.config_folder_files import CHUNK
from custom_components.spook.writing.config_writing import kind_of, mutation_lock
from custom_components.spook.writing.config_writing import writing as config_lock
from tests.ectoplasms.spook.websocket.editor.requests import ask, refusal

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
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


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
    result = (await ask(client, reading("secrets.yaml")))["result"]
    assert b64decode(result["data"]) == b"wifi: hunter2\n"

    raw = bytes(range(256)) * (CHUNK // 128) + b"end"
    (home / "www" / "large.bin").write_bytes(raw)
    first = (await ask(client, reading("www/large.bin")))["result"]
    read = b64decode(first["data"])
    while len(read) < first["size"]:
        command = {**reading("www/large.bin"), "offset": len(read)}
        command["marker"] = first["marker"]
        read += b64decode((await ask(client, command))["result"]["data"])
    assert read == raw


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

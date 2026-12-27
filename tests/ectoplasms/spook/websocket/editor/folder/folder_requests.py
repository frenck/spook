"""Everything that can be asked about the folder, and half an upload."""

from __future__ import annotations

import asyncio
from base64 import b64encode
from hashlib import sha256
from typing import TYPE_CHECKING, Any, Final

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import ask

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


def data(text: str) -> str:
    """Return a text the way it travels."""
    return b64encode(text.encode()).decode()


def seen(text: str) -> dict[str, str]:
    """Return what somebody says who saw this text."""
    return {"hash": sha256(text.encode()).hexdigest()}


def listing(*paths: str) -> dict[str, Any]:
    """Ask for folders."""
    return {
        "type": "spook/editor/folder_list",
        "folders": [{"path": path} for path in paths],
    }


def reading(*paths: str, **part: Any) -> dict[str, Any]:
    """Ask for files, or for this part of them."""
    return {
        "type": "spook/editor/folder_read",
        "files": [{"path": path, **part} for path in paths],
    }


def writing(path: str, text: str, expected: dict[str, Any]) -> dict[str, Any]:
    """Ask to write a file."""
    return {
        "type": "spook/editor/folder_write",
        "path": path,
        "data": data(text),
        "expected": expected,
    }


def changing(path: str, **change: Any) -> dict[str, Any]:
    """Ask to change what is where."""
    return {"type": "spook/editor/folder_change", "path": path, "change": change}


def deleting(
    path: str, *, folder: bool = False, recursive: bool = False, **saw: Any
) -> dict[str, Any]:
    """Ask to delete what somebody saw there."""
    return changing(path, delete={"folder": folder, **saw}, recursive=recursive)


def uploading(**step: Any) -> dict[str, Any]:
    """Take a step of an upload."""
    return {"type": "spook/editor/folder_upload", "step": step}


NEW: Final = {"nothing": True}

EVERYTHING: Final = (
    listing(""),
    {"type": "spook/editor/folder_look", "path": "secrets.yaml", "hash": True},
    reading("secrets.yaml"),
    writing("new.yaml", "x", NEW),
    changing("new", make=True),
    changing("www", rename="local"),
    changing("www", copy="local"),
    deleting("www", folder=True, recursive=True),
    uploading(start="new.yaml", size=1),
    uploading(restore="new.yaml.old-1a2b3c4d"),
    uploading(received="new.yaml.old-1a2b3c4d"),
    {"type": "spook/editor/folder_search", "query": "light"},
)


async def begin(
    client: MockHAClientWebSocket, path: str, old: str | None = None
) -> str:
    """Start an upload of six bytes, and send the first three.

    It can take the place of an old file, by the name that one has now.
    """
    replaces = {"aside": old} if old else {}
    start = uploading(start=path, size=6, **replaces)
    key = (await ask(client, start))["result"]["upload"]
    command = uploading(add=key, offset=0, data=data("abc"))
    assert (await ask(client, command))["result"] == {"written": 3}
    return key


def aside(home: Path) -> list[Path]:
    """Return what Spook left under another name, seen or not."""
    return [*home.rglob(".spook-*"), *home.rglob("*.old-*")]


async def settle(hass: HomeAssistant, home: Path) -> None:
    """Wait until nothing is aside any more."""
    await hass.async_block_till_done()
    for _ in range(50):
        if not aside(home):
            return
        await asyncio.sleep(0.02)
    pytest.fail("Something stayed behind")

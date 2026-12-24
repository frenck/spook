"""One request for everything that can be asked about the folder."""

from __future__ import annotations

from base64 import b64encode
from hashlib import sha256
from typing import Any, Final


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


def reading(path: str) -> dict[str, Any]:
    """Ask for a file."""
    return {"type": "spook/editor/folder_read", "path": path}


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
    uploading(restore="new.yaml"),
    {"type": "spook/editor/folder_search", "query": "light"},
)

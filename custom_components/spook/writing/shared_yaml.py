"""Read only YAML files explicitly shared by the configuration owner."""

from __future__ import annotations

from contextlib import ExitStack
import json
import os
import re
from stat import S_ISDIR, S_ISREG
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pathlib import Path

_MAX_PATH = 240
_MAX_FILES = 128
_MANIFEST = "spook-editor.json"
_ROOTS = (
    "themes/",
    "dashboards/",
    "blueprints/automation/",
    "blueprints/script/",
    "blueprints/template/",
)
_SEGMENT = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")


def _allowed(path: object) -> bool:
    return (
        isinstance(path, str)
        and len(path) <= _MAX_PATH
        and path.startswith(_ROOTS)
        and path.endswith((".yaml", ".yml"))
        and all(
            _SEGMENT.fullmatch(part)
            and part.lower() not in {"secrets.yaml", "secrets.yml"}
            for part in path.split("/")
        )
    )


def _check_same(original: os.stat_result, current: os.stat_result) -> None:
    """Reject replacement, linking or changes during open or read."""
    if not os.path.samestat(original, current):
        raise ValueError
    if S_ISREG(original.st_mode) and (
        current.st_nlink != 1
        or current.st_size != original.st_size
        or current.st_mtime_ns != original.st_mtime_ns
        or current.st_ctime_ns != original.st_ctime_ns
    ):
        raise ValueError


def _verify(parent: int, name: str, original: os.stat_result) -> None:
    _check_same(original, os.stat(name, dir_fd=parent, follow_symlinks=False))


def _open(stack: ExitStack, parent: int, name: str, *, directory: bool) -> int:
    """Keep ancestors open and recheck all bindings before returning any result."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if directory:
        if not S_ISDIR(info.st_mode):
            raise ValueError
        flags |= os.O_DIRECTORY
    elif not S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError
    fd = os.open(name, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    _check_same(info, os.fstat(fd))
    stack.callback(_verify, parent, name, info)
    return fd


def _root(stack: ExitStack, root: Path) -> int:
    """Walk even the configuration root without following links."""
    if root.anchor != "/" or ".." in root.parts:
        raise ValueError
    if (
        os.open not in os.supports_dir_fd
        or os.stat not in os.supports_dir_fd
        or os.stat not in os.supports_follow_symlinks
        or not all(
            hasattr(os, flag) for flag in ("O_DIRECTORY", "O_NOFOLLOW", "O_NONBLOCK")
        )
    ):
        raise ValueError
    fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    stack.callback(os.close, fd)
    for name in root.parts[1:]:
        fd = _open(stack, fd, name, directory=True)
    return fd


def _read(stack: ExitStack, folder: int, path: str, limit: int) -> str:
    *parents, name = path.split("/")
    for part in parents:
        folder = _open(stack, folder, part, directory=True)
    fd = _open(stack, folder, name, directory=False)
    size = os.fstat(fd).st_size
    if size > limit:
        raise ValueError
    with os.fdopen(fd, "rb", closefd=False) as stream:
        data = stream.read(limit + 1)
    if len(data) != size:
        raise ValueError
    text = data.decode("utf-8")
    if _CONTROL.search(text):
        raise ValueError
    return text


def _manifest(stack: ExitStack, folder: int) -> list[str]:
    # Preserve object pairs so duplicate "files" keys cannot replace a grant.
    pairs: Any = json.loads(
        _read(stack, folder, _MANIFEST, 64 * 1024), object_pairs_hook=tuple
    )
    if not isinstance(pairs, tuple) or len(pairs) != 1 or pairs[0][0] != "files":
        raise ValueError
    files = pairs[0][1]
    if (
        not isinstance(files, list)
        or len(files) > _MAX_FILES
        or not all(_allowed(path) for path in files)
        or len(set(files)) != len(files)
    ):
        raise ValueError
    return files


def list_shared(root: Path) -> list[str] | None:
    """Return the exact ordered grants, or no opt-in for an unsafe manifest."""
    try:
        with ExitStack() as stack:
            return _manifest(stack, _root(stack, root))
    except OSError, ValueError, RecursionError, NotImplementedError:
        return None


def read_shared(root: Path, path: str) -> str | None:
    """Read under a fresh grant that must remain valid throughout the read."""
    try:
        with ExitStack() as stack:
            folder = _root(stack, root)
            if not _allowed(path) or path not in _manifest(stack, folder):
                return None
            return _read(stack, folder, path, 512 * 1024)
    except OSError, ValueError, RecursionError, NotImplementedError:
        return None

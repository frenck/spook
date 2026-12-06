"""Spook - Your homie. Writing icon files into `spook/icons/`.

The one place Spook writes to the folder of your own icons. Whatever it
writes, its own reader has to take: a file that `parse_icon` refuses is
never written.

Runs in the executor: it touches the disk.
"""

from __future__ import annotations

from pathlib import Path
import stat
from typing import Final

from homeassistant.util.file import write_utf8_file_atomic

from .local_icons import (
    _NAME,
    MAX_FILE_SIZE,
    UnusableIconError,
    parse_icon,
)

# What a file that was replaced by a cleaned one is renamed to: next to it,
# where the reader does not look, because it does not end in `.svg`.
SET_ASIDE_SUFFIX: Final = ".original"


class IconFileError(Exception):
    """Why an icon file was not written, by a code the panel knows."""

    def __init__(self, message: str, code: str) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code


def is_icon_name(name: str) -> bool:
    """Return whether a name is one an icon can have, like `garden-shed`."""
    return _NAME.fullmatch(name) is not None


def folder_file(folder: Path, file_name: str) -> Path:
    """Return a file in the folder by its name, never one outside of it."""
    if not file_name or Path(file_name).name != file_name or file_name in {".", ".."}:
        msg = f"`{file_name}` is not a file in the folder"
        raise IconFileError(msg, "not_found")
    return folder / file_name


def _set_aside(file: Path) -> Path:
    """Return a free name for a file that is put aside, like `boat.svg.original`."""
    candidate = file.with_name(file.name + SET_ASIDE_SUFFIX)
    number = 2
    while candidate.exists() or candidate.is_symlink():
        candidate = file.with_name(f"{file.name}{SET_ASIDE_SUFFIX}.{number}")
        number += 1
    return candidate


def _check_icon(name: str, content: bytes) -> None:
    """Refuse a name no icon can have, and content Spook would not read."""
    if not is_icon_name(name):
        msg = f"`{name}` is not a name an icon can have"
        raise IconFileError(msg, "invalid_name")
    if len(content) > MAX_FILE_SIZE:
        msg = f"an icon can be {MAX_FILE_SIZE // 1024} KB at most"
        raise IconFileError(msg, "too_big")

    # The gate: what Spook writes, Spook's own reader takes.
    try:
        parse_icon(content)
    except UnusableIconError as err:
        msg = f"Spook would not read it back as an icon: {err}"
        raise IconFileError(msg, "unreadable") from err


def _check_target(target: Path, *, replace: bool, original: Path | None) -> None:
    """Refuse to write over anything but an icon that may be replaced."""
    try:
        existing = target.lstat()
    except FileNotFoundError:
        return

    # Never through a link, to somewhere outside the folder.
    if not stat.S_ISREG(existing.st_mode):
        msg = f"`{target.name}` is not a plain file"
        raise IconFileError(msg, "taken")
    if not replace and original != target:
        msg = f"there is an icon called `{target.stem}` already"
        raise IconFileError(msg, "taken")


def write_icon_file(
    folder: Path,
    name: str,
    content: bytes,
    *,
    replace: bool = False,
    replaces_file: str | None = None,
) -> Path:
    """Write an icon into the folder as `<name>.svg`, and return where.

    `replace` writes over an icon of that name. `replaces_file` is a file in
    the folder this one takes the place of, like one Spook cannot use: it is
    kept next to it, as `<file>.original`, and not read as an icon again.
    """
    _check_icon(name, content)

    if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
        msg = "the folder of your icons is not a folder Spook writes in"
        raise IconFileError(msg, "folder")
    folder.mkdir(parents=True, exist_ok=True)

    target = folder / f"{name}.svg"
    original = folder_file(folder, replaces_file) if replaces_file else None
    if original is not None and not original.is_file():
        msg = f"`{replaces_file}` is not in the folder anymore"
        raise IconFileError(msg, "not_found")

    _check_target(target, replace=replace, original=original)

    set_aside: Path | None = None
    if original is not None:
        set_aside = _set_aside(original)
        original.rename(set_aside)

    try:
        write_utf8_file_atomic(str(target), content.decode())
    except Exception:
        if set_aside is not None:
            set_aside.rename(original)  # type: ignore[arg-type]
        raise
    return target

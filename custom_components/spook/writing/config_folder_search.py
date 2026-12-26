"""Find text in the files of the configuration folder, on the home itself.

VS Code cannot search a folder that is not on its own computer, and reading
every file over the connection to look for a word would take longer than
anybody waits. So the home looks, with an end to how long and how much.
"""

from __future__ import annotations

from contextlib import ExitStack
from dataclasses import dataclass, field
import os
import re
import time
from typing import TYPE_CHECKING, Any, Final

from .config_folder import (
    MAX_DEPTH,
    ConfigFolder,
    FolderRefusedError,
    Place,
    fold,
    is_folder,
    is_hidden,
    is_link,
    open_file,
    unreadable,
    usable_name,
)

if TYPE_CHECKING:
    from collections.abc import Collection, Iterator

MAX_MATCHES: Final = 500
MAX_MATCHES_IN_FILE: Final = 50
#: A larger file is data, not something somebody writes.
MAX_SEARCHED: Final = 2 * 1024 * 1024
#: How long one search may keep the home busy, in seconds.
MAX_TIME: Final = 10.0

# How much of a line is searched at once, in characters. Nothing else in the
# home gets a turn during that, and some files are one line of megabytes.
_PIECE: Final = 16 * 1024

# How much of a line is shown around what was found.
_BEFORE: Final = 60
_AFTER: Final = 80
_LINE_ENDS: Final = re.compile(r"\r\n|\r|\n")
# What a file that is no text gives away in its first part.
_LOOK_FOR_BINARY: Final = 8192

# Made by a program, never written by somebody. Closed folders are not in
# here: nothing gets to those.
_NEVER: Final = frozenset({"__pycache__", ".git", "deps", "node_modules", "tts"})


@dataclass(slots=True)
class _Search:  # pylint: disable=too-many-instance-attributes
    """One search: what it looks for, and how far it got."""

    folder: ConfigFolder
    wanted: re.Pattern[str]
    length: int
    skip: frozenset[str]
    ends: float
    matches: list[dict[str, Any]] = field(default_factory=list)
    # Files that were not searched, although they are not skipped.
    unread: int = 0
    cut: bool = False

    @property
    def done(self) -> bool:
        """Return if this was enough, and remember that there can be more."""
        enough = len(self.matches) >= MAX_MATCHES or time.monotonic() > self.ends
        self.cut = self.cut or enough
        return enough


def search(folder: ConfigFolder, query: str, skip: Collection[str]) -> dict[str, Any]:
    """Return where a text is, in capitals or not, outside the skipped folders."""
    job = _Search(
        folder,
        # The text as it is: nothing in it is a pattern.
        re.compile(re.escape(query), re.IGNORECASE),
        len(query),
        frozenset(fold(name) for name in skip),
        time.monotonic() + MAX_TIME,
    )
    _search_folder(job, folder.fd, ())
    return {"matches": job.matches, "cut": job.cut, "unread": job.unread}


def _search_folder(job: _Search, opened: int, names: tuple[str, ...]) -> None:
    """Search the files of a folder, and then the folders in it."""
    folders = _search_files(job, opened, names)
    if len(names) >= MAX_DEPTH:
        return

    for name in folders:
        if fold(name) in _NEVER or (not names and fold(name) in job.skip):
            continue
        if job.done:
            return

        with ExitStack() as stack:
            try:
                below = job.folder.enter_one(stack, opened, name)
                _search_folder(job, below, (*names, name))
            except OSError, FolderRefusedError:
                # Gone, or not for Home Assistant to read.
                job.unread += 1


def _search_files(job: _Search, opened: int, names: tuple[str, ...]) -> list[str]:
    """Search the files right in a folder, and return the folders in it."""
    with os.scandir(opened) as found:
        inside = sorted(entry.name for entry in found)

    folders = []
    for name in inside:
        if job.done:
            break
        if is_hidden(name) or not usable_name(name):
            continue

        try:
            info = os.stat(name, dir_fd=opened, follow_symlinks=False)
            job.folder.refuse_closed((*names, name), info)
        except OSError, FolderRefusedError:
            # Gone, or closed. Closed is not searched, and not counted either.
            continue

        if is_folder(info):
            folders.append(name)
        elif not is_link(info):
            # What a link leads to is found where it is.
            _search_file(job, Place((*names, name), opened, name, info))

    return folders


def _search_file(job: _Search, place: Place) -> None:
    """Find the lines of one file with the text."""
    if unreadable(place.there) is not None:
        return
    if place.there.st_size > MAX_SEARCHED:
        job.unread += 1
        return

    try:
        with ExitStack() as stack:
            opened = open_file(stack, place)
            with os.fdopen(opened, "rb", closefd=False) as stream:
                data = stream.read(MAX_SEARCHED)
    except OSError, FolderRefusedError:
        job.unread += 1
        return

    if b"\x00" in data[:_LOOK_FOR_BINARY]:
        return

    # A mark at the start is not a part of the first line in an editor.
    text = data.decode("utf-8-sig", "replace")
    # Most files do not have the text, and need no lines.
    if next(_in_pieces(job, text), None) is None:
        return

    found = 0
    for number, line in enumerate(_LINE_ENDS.split(text)):
        for match in _in_pieces(job, line):
            if found >= MAX_MATCHES_IN_FILE:
                job.cut = True
                return

            found += 1
            job.matches.append(
                {
                    "path": "/".join(place.names),
                    "line": number,
                    **_in_line(line, match),
                }
            )


def _in_pieces(job: _Search, line: str) -> Iterator[re.Match[str]]:
    """Find the text in a line, and look at the clock now and then."""
    start = 0
    while start < len(line) and not job.done:
        match = job.wanted.search(line, start, start + _PIECE)
        if match is not None:
            yield match
            start = match.end()
        else:
            # The next piece starts early enough for a text on the edge.
            start += _PIECE - job.length + 1


def _in_line(line: str, match: re.Match[str]) -> dict[str, Any]:
    """Return where a match is in its line, with some of the line around it."""
    left = max(0, match.start() - _BEFORE)
    right = match.end() + _AFTER
    start = _columns(line[: match.start()])
    return {
        "start": start,
        "end": start + _columns(match[0]),
        "preview": (
            f"{'…' if left else ''}"
            f"{line[left:right].strip()}"
            f"{'…' if right < len(line) else ''}"
        ),
    }


def _columns(text: str) -> int:
    """Count like an editor does, in which an emoji can take two places."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2

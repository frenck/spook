"""List, look at, read, make and rename the files of the configuration folder.

Everything here runs outside the event loop, in one request each. Where a
path leads and what stays closed is decided in `config_folder.py`. Writing is
in `config_folder_drafts.py`, and next to it are deleting and copying.
"""

from __future__ import annotations

from contextlib import ExitStack
from hashlib import file_digest, sha256
from heapq import nsmallest
import os
import re
from typing import TYPE_CHECKING, Any, Final

from .config_folder import (
    ConfigFolder,
    FolderRefusedError,
    Place,
    Reason,
    Why,
    identity,
    is_folder,
    is_hidden,
    is_link,
    marker_of,
    marker_of_folder,
    names_of,
    open_file,
    unreadable,
    usable_name,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from .config_folder_deleting import Kept

#: One file is at most this large. A picture or a video for a dashboard fits.
MAX_FILE: Final = 256 * 1024 * 1024
#: What one message holds, in bytes of the file.
CHUNK: Final = 512 * 1024
#: A folder with more than this shows the first ones, and says so.
MAX_LISTED: Final = 20_000
NEW_FOLDER: Final = 0o755
#: Files that get lines while VS Code reads them, also under the name they get
#: once a new one starts.
_LOG: Final = re.compile(r".+\.log(\.(\d+|old|fault))?")


def list_folder(
    folder: ConfigFolder, path: str, marker: str | None = None
) -> tuple[dict[str, Any], int]:
    """Return what is in one folder, or that it is as it was, and how much it is.

    The marker is of everything a listing says, so asking again with it costs
    one short answer while nothing changed. Looking costs the same: that is
    what the number of things in it is for.
    """
    with ExitStack() as stack:
        asked = names_of(path)
        folder.refuse_closed(asked)
        names = folder.real_names(asked)
        opened = folder.enter(stack, names)

        with os.scandir(opened) as found:
            # The first by name, and not by how the disk keeps them: that order
            # changes, and then others would come and go in the Explorer.
            first = nsmallest(
                MAX_LISTED + 1,
                (e.name for e in found if not is_hidden(e.name)),
            )

        cut = len(first) > MAX_LISTED
        entries = [
            described
            for name in first[:MAX_LISTED]
            if (described := describe(folder, opened, (*names, name)))
        ]

    now = sha256(repr((entries, cut)).encode()).hexdigest()[:32]
    listed: dict[str, Any] = {"path": path, "marker": now}
    if now != marker:
        listed |= {"entries": entries, **({"cut": True} if cut else {})}

    return listed, len(entries)


def describe(
    folder: ConfigFolder, opened: int, names: tuple[str, ...]
) -> dict[str, Any] | None:
    """Say what one thing in a folder is, and why it is closed when it is."""
    name = names[-1]
    try:
        info = os.stat(name, dir_fd=opened, follow_symlinks=False)
    except OSError:
        # Gone since the folder was read.
        return None

    if not usable_name(name):
        shown = name.encode("utf-8", "replace").decode("utf-8")
        shown = "".join(letter if letter.isprintable() else "?" for letter in shown)
        return _closed_entry(shown, info, Why.NAME)

    link = is_link(info)
    why = folder.closed_by_name(names) or folder.closed.get(identity(info))
    if link and why is None:
        try:
            info = _followed(folder, names)
        except FolderRefusedError as err:
            why = err.why or Why.BROKEN

    if why is None and not is_folder(info):
        why = unreadable(info)

    entry = (
        _closed_entry(name, info, why)
        if why is not None
        else {
            "name": name,
            "folder": is_folder(info),
            "size": 0 if is_folder(info) else info.st_size,
            "changed": info.st_mtime_ns // 1_000_000,
            "marker": marker_of_folder(info) if is_folder(info) else marker_of(info),
        }
    )
    return {**entry, "link": True} if link else entry


def marker_at(folder: ConfigFolder, place: Place) -> str | None:
    """Return the marker that a listing gives to what was just put here."""
    entry = describe(folder, place.folder, place.names)
    return entry and entry.get("marker")


def _closed_entry(name: str, info: os.stat_result, why: Why) -> dict[str, Any]:
    """Say that something is there and closed, and nothing else about it."""
    return {
        "name": name,
        "folder": is_folder(info),
        "size": 0,
        "changed": 0,
        "closed": why,
    }


def _followed(folder: ConfigFolder, names: tuple[str, ...]) -> os.stat_result:
    """Return what a link leads to, judged like any other path."""
    if not folder.real_names(names):
        # Back to the configuration folder itself.
        return os.fstat(folder.fd)

    with ExitStack() as stack:
        return folder.place(stack, "/".join(names)).there


def look(folder: ConfigFolder, path: str, *, digest: bool = False) -> dict[str, Any]:
    """Say what one path is now, with the hash of a file when asked."""
    asked = names_of(path)
    if not asked:
        info = os.fstat(folder.fd)
        return {
            "name": "",
            "folder": True,
            "size": 0,
            "changed": info.st_mtime_ns // 1_000_000,
        }

    with ExitStack() as stack:
        folder.refuse_closed(asked[:-1])
        parents = folder.real_names(asked[:-1])
        entry = describe(folder, folder.enter(stack, parents), (*parents, asked[-1]))
        if entry is None:
            raise FolderRefusedError(Reason.MISSING)

        if digest and not entry["folder"] and "closed" not in entry:
            entry["hash"] = hash_of(folder.place(stack, path))
        return entry


def hash_of(place: Place) -> str:
    """Return the hash of a file, which is the one it was the whole time."""
    if place.there.st_size > MAX_FILE:
        raise FolderRefusedError(Reason.TOO_LARGE)

    with ExitStack() as stack:
        opened = open_file(stack, place)
        with os.fdopen(opened, "rb", closefd=False) as stream:
            digest = file_digest(stream, "sha256").hexdigest()

        if marker_of(os.fstat(opened)) != marker_of(place.there):
            raise FolderRefusedError(Reason.CHANGED)

        return digest


def read_part(
    folder: ConfigFolder, path: str, offset: int, marker: str | None
) -> tuple[str, int, bytes]:
    """Read one part of a file: its marker, its whole size, and the part.

    A next part goes with the marker of the first. A file that changed in
    between is refused, so two halves of different files never become one.
    """
    with ExitStack() as stack:
        place = folder.place(stack, path)
        is_log = _LOG.fullmatch(place.name) is not None
        opened = open_file(stack, place, may_change=is_log)
        # A log can be larger by now than when it was looked at.
        there = os.fstat(opened)
        if there.st_size > MAX_FILE:
            raise FolderRefusedError(Reason.TOO_LARGE)
        if is_log:
            return _read_part_of_log(opened, there, offset, marker)

        now = marker_of(there)
        if marker is not None and marker != now:
            raise FolderRefusedError(Reason.CHANGED)

        part = os.pread(opened, CHUNK, offset)
        if marker_of(os.fstat(opened)) != now:
            raise FolderRefusedError(Reason.CHANGED)

        return now, there.st_size, part


def _read_part_of_log(
    opened: int, before: os.stat_result, offset: int, marker: str | None
) -> tuple[str, int, bytes]:
    """Read one part of a log, as it was when VS Code asked for the first part.

    It may have become longer since, as long as it still starts the same.
    """
    part = os.pread(opened, CHUNK, offset)
    start = os.pread(opened, CHUNK, 0) if offset else part
    if marker is None:
        marker = f"{marker_of(before)}.{_hash_of_start(start, before.st_size)}"

    seen, _, digest = marker.rpartition(".")
    try:
        inode, size, *_ = (int(number, 16) for number in seen.split("."))
    except ValueError:
        raise FolderRefusedError(Reason.CHANGED) from None

    now = os.fstat(opened)
    if seen != marker_of(now) and not (
        inode == now.st_ino
        and now.st_size > size
        and digest == _hash_of_start(start, size)
    ):
        raise FolderRefusedError(Reason.CHANGED)

    return marker, size, part[: max(size - offset, 0)]


def _hash_of_start(start: bytes, size: int) -> str:
    """Return the hash of how a log starts, without the lines that came since."""
    return sha256(start[:size]).hexdigest()[:32]


def marker_of_text(folder: ConfigFolder, path: str, digest: str) -> str:
    """Return the marker of a file, if its text is still what somebody saw.

    Reading a large file takes a while. So this comes before the write, which
    holds up the others and only has to compare the marker.
    """
    with ExitStack() as stack:
        place = folder.place(stack, path)
        if place.info is None:
            raise FolderRefusedError(Reason.GONE)
        if hash_of(place) != digest:
            raise FolderRefusedError(Reason.CHANGED)

        return marker_of(place.info)


def refuse_swapped(folder: int, name: str, before: os.stat_result) -> None:
    """Refuse when a name is about another file than a moment ago."""
    now = os.stat(name, dir_fd=folder, follow_symlinks=False)
    if marker_of(now) != marker_of(before):
        raise FolderRefusedError(Reason.CHANGED)


def take_free_name(
    from_folder: int, from_name: str, to_folder: int, to_name: str
) -> None:
    """Give a file another name, and never over something that is there."""
    try:
        # Two names for a moment, and only if the second is free: the one way
        # to be sure nobody took it in between.
        os.link(
            from_name,
            to_name,
            src_dir_fd=from_folder,
            dst_dir_fd=to_folder,
            follow_symlinks=False,
        )
    except FileExistsError:
        raise
    except OSError:
        _claim_free_name(from_folder, from_name, to_folder, to_name)
        return

    os.unlink(from_name, dir_fd=from_folder)


def _claim_free_name(
    from_folder: int, from_name: str, to_folder: int, to_name: str
) -> None:
    """Do the same on a disk without second names, like a network share."""
    claim = os.open(
        to_name,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
        dir_fd=to_folder,
    )
    try:
        claimed = os.fstat(claim)
    finally:
        os.close(claim)

    now = os.stat(to_name, dir_fd=to_folder, follow_symlinks=False)
    if identity(now) != identity(claimed) or now.st_size:
        raise FolderRefusedError(Reason.CHANGED)

    try:
        os.replace(from_name, to_name, src_dir_fd=from_folder, dst_dir_fd=to_folder)
    except OSError:
        os.unlink(to_name, dir_fd=to_folder)
        raise


def make_folder(
    folder: ConfigFolder, path: str, check: Callable[[], None]
) -> str | None:
    """Make one folder in a folder that is there, and return its marker."""
    with ExitStack() as stack:
        place = folder.place(stack, path, follow_last=False)
        if place.info is not None:
            raise FolderRefusedError(Reason.EXISTS)

        check()
        os.mkdir(place.name, NEW_FOLDER, dir_fd=place.folder)
        return marker_at(folder, place)


def rename(
    folder: ConfigFolder,
    path: str,
    to: str,
    check: Callable[[], None],
    replaces: Kept | None = None,
) -> str | None:
    """Give a file or folder another name or another place, if that is free.

    Returns the marker it has there.
    """
    with ExitStack() as stack:
        source = folder.place(stack, path, follow_last=False)
        target = folder.place(stack, to, follow_last=False)
        before = source.there

        # Another case of the same name is the same file on some disks. That
        # is a rename like any other.
        same = target.info is not None and identity(target.info) == identity(before)
        if target.info is not None and not (
            same and source.names[:-1] == target.names[:-1]
        ):
            raise FolderRefusedError(Reason.EXISTS)

        if is_folder(before):
            refuse_unmovable(folder, source)
            refuse_inside(source, target)

        check()
        refuse_swapped(source.folder, source.name, before)
        if is_folder(before) or same:
            # At worst this takes the place of an empty folder.
            os.rename(
                source.name,
                target.name,
                src_dir_fd=source.folder,
                dst_dir_fd=target.folder,
            )
        else:
            if before.st_dev != os.fstat(target.folder).st_dev:
                raise FolderRefusedError(Reason.OTHER_DISK)
            take_free_name(source.folder, source.name, target.folder, target.name)

        if replaces is not None:
            replaces.name_went_to(target)
        return marker_at(folder, target)


def refuse_unmovable(folder: ConfigFolder, place: Place) -> None:
    """Refuse a folder with something closed in it, or that is another disk."""
    folder.refuse_above_closed(place.there)
    if place.there.st_dev != os.fstat(place.folder).st_dev:
        raise FolderRefusedError(Reason.OTHER_DISK)


def refuse_inside(source: Place, target: Place) -> None:
    """Refuse to put a folder in itself."""
    depth = len(source.names)
    if len(target.names) > depth and target.names[:depth] == source.names:
        raise FolderRefusedError(Reason.INSIDE_ITSELF)

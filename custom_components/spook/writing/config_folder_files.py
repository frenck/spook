"""List, read, write and change the files of the configuration folder.

Everything here runs outside the event loop, in one request each. Where a
path leads and what stays closed is decided in `config_folder.py`.

Nothing half ever takes the place of a file. New text is written next to its
target and then takes its name in one step, a copied folder appears once all
of it is there, and a deleted folder is gone from its place, whole, before what
was in it goes.
"""

from __future__ import annotations

from contextlib import ExitStack, suppress
from dataclasses import dataclass, field
import errno
from hashlib import file_digest, sha256
from heapq import nsmallest
import os
from stat import S_IMODE, S_ISREG
from threading import RLock
import time
from typing import TYPE_CHECKING, Any, Final
from uuid import uuid4

from .config_folder import (
    MAX_DEPTH,
    MAX_NAME_BYTES,
    TEMPORARY,
    ConfigFolder,
    FolderRefusedError,
    Place,
    Reason,
    Why,
    identity,
    is_folder,
    is_link,
    marker_of,
    names_of,
    open_file,
    refuse_unreadable,
    unreadable,
    usable_name,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

#: One file is at most this large. A picture or a video for a dashboard fits.
MAX_FILE: Final = 256 * 1024 * 1024
#: What one message holds, in bytes of the file.
CHUNK: Final = 512 * 1024
#: A folder with more than this shows the first ones, and says so.
MAX_LISTED: Final = 20_000
#: What a home keeps free, after what somebody adds.
KEEP_FREE: Final = 200 * 1024 * 1024
#: A small change still fits when a disk is nearly full: it can be the one
#: that makes room.
SMALL: Final = 1024 * 1024
KEEP_FREE_FOR_SMALL: Final = 5 * 1024 * 1024
#: One copy takes at most this many files and folders.
MAX_COPIED: Final = 20_000

# What a write leaves behind when Home Assistant stops halfway is taken away
# by a later write in the same folder.
_LEFT_BEHIND_AFTER: Final = 24 * 60 * 60

# How a name that nobody sees ends: of what is not finished, and of a file that
# was there before.
UNFINISHED: Final = ".tmp"
KEPT: Final = ".old"

_NEW_FILE: Final = 0o644
_NEW_FOLDER: Final = 0o755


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
                (e.name for e in found if not TEMPORARY.fullmatch(e.name)),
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
            # A folder has no text that can change under somebody.
            **({} if is_folder(info) else {"marker": marker_of(info)}),
        }
    )
    return {**entry, "link": True} if link else entry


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
        opened = open_file(stack, place)
        now = marker_of(place.there)
        if marker is not None and marker != now:
            raise FolderRefusedError(Reason.CHANGED)
        if place.there.st_size > MAX_FILE:
            raise FolderRefusedError(Reason.TOO_LARGE)

        part = os.pread(opened, CHUNK, offset)
        if marker_of(os.fstat(opened)) != now:
            raise FolderRefusedError(Reason.CHANGED)

        return now, place.there.st_size, part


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


@dataclass(slots=True)
class Draft:  # pylint: disable=too-many-instance-attributes
    """A file that is being written, next to the one it becomes."""

    path: str
    #: Where that led when it started, once its links are followed.
    names: tuple[str, ...]
    size: int
    folder: int
    file: int
    temporary: str
    written: int = 0
    digest: Any = field(default_factory=sha256)
    open: bool = True
    # Each step runs in a thread of its own, and one of them can be the end.
    using: RLock = field(default_factory=RLock)

    def add(self, offset: int, part: bytes) -> None:
        """Write the next part. One that is not next is refused."""
        with self.using:
            if not self.open:
                raise FolderRefusedError(Reason.GONE)
            if offset != self.written or self.written + len(part) > self.size:
                raise FolderRefusedError(Reason.CHANGED)

            # Others can be filling the same disk.
            _refuse_without_space(self.folder, self.size - self.written)
            _write_all(self.file, part)

            self.digest.update(part)
            self.written += len(part)

    def drop(self) -> None:
        """Take away what was written, and let go of the files."""
        with self.using:
            if not self.open:
                return

            self.open = False
            # It is not there any more once it took its place.
            with suppress(OSError):
                os.unlink(self.temporary, dir_fd=self.folder)
            os.close(self.file)
            os.close(self.folder)


def _write_all(file: int, part: bytes) -> None:
    """Write every byte: the system can take them a few at a time."""
    left = memoryview(part)
    while left:
        left = left[os.write(file, left) :]


def start_draft(folder: ConfigFolder, path: str, size: int) -> Draft:
    """Start writing a file next to the place it goes."""
    if size > MAX_FILE:
        raise FolderRefusedError(Reason.TOO_LARGE)

    with ExitStack() as stack:
        place = folder.place(stack, path)
        if place.info is not None:
            refuse_unreadable(place.info)

        _sweep(folder, place.folder)
        _refuse_without_space(place.folder, size)

        temporary = f".spook-{uuid4().hex}{UNFINISHED}"
        # Only Home Assistant reads it until it is the file it becomes.
        file = os.open(
            temporary,
            os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
            0o600,
            dir_fd=place.folder,
        )
        return Draft(path, place.names, size, os.dup(place.folder), file, temporary)


def finish_draft(
    folder: ConfigFolder,
    draft: Draft,
    seen: str | None,
    check: Callable[[], None],
    replaces: Kept | None = None,
) -> dict[str, Any]:
    """Let what was written take its place, if that is still what somebody saw.

    That is the marker of a file, or None when there was nothing. A file that
    was deleted to make room for this one says who may do what with it.
    """
    with draft.using:
        if not draft.open:
            raise FolderRefusedError(Reason.GONE)

        try:
            return _finish(folder, draft, seen, check, replaces)
        finally:
            draft.drop()


def _finish(
    folder: ConfigFolder,
    draft: Draft,
    seen: str | None,
    check: Callable[[], None],
    replaces: Kept | None,
) -> dict[str, Any]:
    """Judge the place once more, and swap."""
    if draft.written != draft.size:
        raise FolderRefusedError(Reason.CHANGED)

    with ExitStack() as stack:
        place = folder.place(stack, draft.path)
        # A link on the way can lead somewhere else by now. And the folder can
        # have been moved, with something else in its place.
        if place.names != draft.names or not os.path.samestat(
            os.fstat(place.folder), os.fstat(draft.folder)
        ):
            raise FolderRefusedError(Reason.CHANGED)

        _refuse_unexpected(place, seen)
        _publish(draft, place, check, replaces)

        info = os.stat(place.name, dir_fd=place.folder, follow_symlinks=False)
        return {
            "marker": marker_of(info),
            "changed": info.st_mtime_ns // 1_000_000,
            "size": info.st_size,
            "hash": draft.digest.hexdigest(),
        }


def _refuse_unexpected(place: Place, seen: str | None) -> None:
    """Refuse to write over anything else than what somebody saw."""
    if seen is None:
        if place.info is not None:
            raise FolderRefusedError(Reason.EXISTS)
        return

    if place.info is None:
        raise FolderRefusedError(Reason.GONE)
    refuse_unreadable(place.info)

    if marker_of(place.info) != seen:
        raise FolderRefusedError(Reason.CHANGED)


def _publish(
    draft: Draft, place: Place, check: Callable[[], None], replaces: Kept | None
) -> None:
    """Swap in one step, after a last look at everything it was judged on."""
    before = place.info
    old = replaces.info if before is None and replaces is not None else before
    if old is None:
        os.fchmod(draft.file, _NEW_FILE)
    else:
        prepared = os.fstat(draft.file)
        if (prepared.st_uid, prepared.st_gid) != (old.st_uid, old.st_gid):
            os.fchown(draft.file, old.st_uid, old.st_gid)
        os.fchmod(draft.file, S_IMODE(old.st_mode) & 0o777)
    os.fsync(draft.file)

    # Somebody who lost their access while this was written has no say in
    # what happens now.
    check()
    _refuse_swapped(draft.folder, draft.temporary, os.fstat(draft.file))

    if before is None:
        _take_free_name(draft.folder, draft.temporary, place.folder, place.name)
        return

    _refuse_swapped(place.folder, place.name, before)
    os.replace(
        draft.temporary, place.name, src_dir_fd=draft.folder, dst_dir_fd=place.folder
    )


def _refuse_swapped(folder: int, name: str, before: os.stat_result) -> None:
    """Refuse when a name is about another file than a moment ago."""
    now = os.stat(name, dir_fd=folder, follow_symlinks=False)
    if marker_of(now) != marker_of(before):
        raise FolderRefusedError(Reason.CHANGED)


def _take_free_name(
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


def _refuse_without_space(folder: int, size: int) -> None:
    """Refuse what would fill the disk of the home."""
    disk = os.statvfs(folder)
    keep = KEEP_FREE_FOR_SMALL if size <= SMALL else KEEP_FREE
    if disk.f_bavail * disk.f_frsize - size < keep:
        raise FolderRefusedError(Reason.NO_SPACE)


def _sweep(folder: ConfigFolder, opened: int) -> None:
    """Take away what an earlier write left when Home Assistant stopped.

    A file that was there before is never taken away because it is old. It can
    be one that could not get its name back.
    """
    with os.scandir(opened) as found:
        left = [
            entry.name
            for entry in found
            if TEMPORARY.fullmatch(entry.name) and entry.name.endswith(UNFINISHED)
        ]

    for name in left:
        with suppress(OSError, FolderRefusedError):
            info = os.stat(name, dir_fd=opened, follow_symlinks=False)
            # A folder that is kept aside has the time of its last change. The
            # other time is of when it got this name.
            if time.time() - max(info.st_mtime, info.st_ctime) > _LEFT_BEHIND_AFTER:
                _remove(folder, opened, name)


def make_folder(folder: ConfigFolder, path: str, check: Callable[[], None]) -> None:
    """Make one folder in a folder that is there."""
    with ExitStack() as stack:
        place = folder.place(stack, path, follow_last=False)
        if place.info is not None:
            raise FolderRefusedError(Reason.EXISTS)

        check()
        os.mkdir(place.name, _NEW_FOLDER, dir_fd=place.folder)


def rename(folder: ConfigFolder, path: str, to: str, check: Callable[[], None]) -> None:
    """Give a file or folder another name or another place, if that is free."""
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
            _refuse_unmovable(folder, source)
            _refuse_inside(source, target)

        check()
        _refuse_swapped(source.folder, source.name, before)
        if is_folder(before) or same:
            # At worst this takes the place of an empty folder.
            os.rename(
                source.name,
                target.name,
                src_dir_fd=source.folder,
                dst_dir_fd=target.folder,
            )
            return

        if before.st_dev != os.fstat(target.folder).st_dev:
            raise FolderRefusedError(Reason.OTHER_DISK)
        _take_free_name(source.folder, source.name, target.folder, target.name)


def _refuse_unmovable(folder: ConfigFolder, place: Place) -> None:
    """Refuse a folder with something closed in it, or that is another disk."""
    folder.refuse_above_closed(place.there)
    if place.there.st_dev != os.fstat(place.folder).st_dev:
        raise FolderRefusedError(Reason.OTHER_DISK)


def _refuse_inside(source: Place, target: Place) -> None:
    """Refuse to put a folder in itself."""
    depth = len(source.names)
    if len(target.names) > depth and target.names[:depth] == source.names:
        raise FolderRefusedError(Reason.INSIDE_ITSELF)


@dataclass(frozen=True, slots=True)
class Seen:
    """What a listing said is in a place, for somebody who deletes it.

    Yes to deleting a file is no yes to the folder that took its place.
    """

    folder: bool
    link: bool = False
    marker: str | None = None


@dataclass(frozen=True, slots=True)
class Kept:
    """Something deleted that is still there under a name nobody sees.

    It holds on to its folder, and not to the path of it: the folder can get
    another name or another place in the meantime. Whoever is done with it
    closes it.
    """

    folder: int
    name: str
    temporary: str
    info: os.stat_result

    def close(self) -> None:
        """Let go of the folder."""
        os.close(self.folder)


def put_back(kept: Kept) -> None:
    """Give a deleted file its name again, or end it when something has that name.

    Being sure that a name is free can take room, and the disk can be full. A
    name that nobody has does not take any. So then it comes back next to its
    place, where somebody can see it.
    """
    try:
        _take_free_name(kept.folder, kept.temporary, kept.folder, kept.name)
    except FileExistsError:
        os.unlink(kept.temporary, dir_fd=kept.folder)
    except FileNotFoundError:
        raise
    except OSError, FolderRefusedError:
        ending = f".old-{uuid4().hex[:8]}"
        fits = kept.name.encode()[: MAX_NAME_BYTES - len(ending)]
        os.rename(
            kept.temporary,
            fits.decode("utf-8", "ignore") + ending,
            src_dir_fd=kept.folder,
            dst_dir_fd=kept.folder,
        )


def let_go(folder: ConfigFolder, kept: Kept) -> None:
    """Take something deleted away for good."""
    _remove(folder, kept.folder, kept.temporary)


def _set_aside(place: Place) -> Kept:
    """Take something out of its place, in one step and with all that is in it."""
    # A file can come back, and is not to be mistaken for something unfinished.
    ending = UNFINISHED if is_folder(place.there) else KEPT
    aside = f".spook-{uuid4().hex}{ending}"
    opened = os.dup(place.folder)
    try:
        os.rename(place.name, aside, src_dir_fd=opened, dst_dir_fd=opened)
    except BaseException:
        os.close(opened)
        raise

    return Kept(opened, place.name, aside, place.there)


def delete(
    folder: ConfigFolder,
    path: str,
    seen: Seen,
    check: Callable[[], None],
    *,
    recursive: bool = False,
) -> Kept | None:
    """Delete what somebody saw in a place, and nothing else that is there now.

    A file only loses its name. VS Code deletes a file before it uploads the one
    that replaces it, and an upload can stop halfway. What comes back has to be
    let go of, or put back.

    A folder goes with everything in it when that is what somebody wants. It
    comes back too when part of it could not be cleared yet: then it still has
    to be let go of.
    """
    with ExitStack() as stack:
        place = folder.place(stack, path, follow_last=False)
        before = place.there
        _refuse_unseen(folder, place, seen)

        if not is_folder(before):
            check()
            _refuse_swapped(place.folder, place.name, before)
            if S_ISREG(before.st_mode):
                return _set_aside(place)

            os.unlink(place.name, dir_fd=place.folder)
            return None

        _refuse_unmovable(folder, place)
        if not recursive:
            _delete_empty(folder, place, check)
            return None

        for _ in _walk(folder, place.folder, place.name, removing=True):
            # Everything below is judged before the first of it goes.
            pass

        check()
        now = os.stat(place.name, dir_fd=place.folder, follow_symlinks=False)
        if identity(now) != identity(before):
            raise FolderRefusedError(Reason.CHANGED)

        # This is the deletion: it is there with all that is in it, or gone.
        # Clearing it never brings half of it back.
        gone = _set_aside(place)
        try:
            _remove(folder, gone.folder, gone.temporary)
        except OSError, FolderRefusedError:
            return gone

        gone.close()
        return None


def _refuse_unseen(folder: ConfigFolder, place: Place, seen: Seen) -> None:
    """Refuse to delete something else than what somebody saw here."""
    now = describe(folder, place.folder, place.names)
    if now is None:
        raise FolderRefusedError(Reason.MISSING)

    if seen != Seen(now["folder"], now.get("link", False), now.get("marker")):
        raise FolderRefusedError(Reason.CHANGED)


def _delete_empty(
    folder: ConfigFolder, place: Place, check: Callable[[], None]
) -> None:
    """Delete a folder only when there is nothing in it, also not at the end."""
    with ExitStack() as stack:
        opened = folder.enter_one(stack, place.folder, place.name)
        _sweep(folder, opened)
        with os.scandir(opened) as found:
            names = [entry.name for entry in found]

    if not all(TEMPORARY.fullmatch(name) for name in names):
        raise FolderRefusedError(Reason.NOT_EMPTY)
    if names:
        # A file that is being replaced here, or was deleted a moment ago.
        raise FolderRefusedError(Reason.BUSY)

    check()
    try:
        os.rmdir(place.name, dir_fd=place.folder)
    except OSError as err:
        if err.errno == errno.ENOTEMPTY:
            raise FolderRefusedError(Reason.NOT_EMPTY) from None
        raise


def _walk(
    folder: ConfigFolder,
    parent: int,
    name: str,
    depth: int = 0,
    *,
    removing: bool = False,
) -> Iterator[os.stat_result]:
    """Go through a folder and refuse what may not be taken along."""
    if depth > 2 * MAX_DEPTH:
        raise FolderRefusedError(Reason.TOO_LARGE)

    with ExitStack() as stack:
        opened = folder.enter_one(stack, parent, name)
        info = os.fstat(opened)
        folder.refuse_above_closed(info)
        yield info

        with os.scandir(opened) as found:
            names = [entry.name for entry in found]
        if removing and names and not os.access(".", os.W_OK | os.X_OK, dir_fd=opened):
            # Better to know now than halfway.
            raise FolderRefusedError(Reason.DENIED)

        for child in names:
            below = os.stat(child, dir_fd=opened, follow_symlinks=False)
            folder.refuse_closed((), below)
            if below.st_dev != info.st_dev:
                # Another disk in here, like a share with somebody's photos.
                raise FolderRefusedError(Reason.OTHER_DISK)

            if is_folder(below):
                yield from _walk(folder, opened, child, depth + 1, removing=removing)
            else:
                yield below


def _remove(folder: ConfigFolder, parent: int, name: str) -> None:
    """Delete one thing with all that is below it, and never follow a link."""
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    folder.refuse_closed((), info)
    if not is_folder(info):
        os.unlink(name, dir_fd=parent)
        return

    folder.refuse_above_closed(info)
    with ExitStack() as stack:
        opened = folder.enter_one(stack, parent, name)
        if os.fstat(opened).st_dev != os.fstat(parent).st_dev:
            raise FolderRefusedError(Reason.OTHER_DISK)

        with os.scandir(opened) as found:
            names = [entry.name for entry in found]
        for child in names:
            _remove(folder, opened, child)

    os.rmdir(name, dir_fd=parent)


def copy(folder: ConfigFolder, path: str, to: str, check: Callable[[], None]) -> None:
    """Copy a file, or a folder with everything in it, to a name that is free."""
    with ExitStack() as stack:
        source = folder.place(stack, path)
        target = folder.place(stack, to, follow_last=False)
        if target.info is not None:
            raise FolderRefusedError(Reason.EXISTS)

        job = _judge_copy(folder, source, check)
        if is_folder(source.there):
            _refuse_inside(source, target)
        _refuse_without_space(target.folder, job.size)

        copied = f".spook-{uuid4().hex}{UNFINISHED}"
        try:
            _copy_one(job, source, target.folder, copied)
            check()
            if is_folder(source.there):
                _refuse_taken(target)
                os.rename(
                    copied,
                    target.name,
                    src_dir_fd=target.folder,
                    dst_dir_fd=target.folder,
                )
            else:
                _take_free_name(target.folder, copied, target.folder, target.name)
        except BaseException:
            with suppress(OSError, FolderRefusedError):
                _remove(folder, target.folder, copied)
            raise


def _refuse_taken(target: Place) -> None:
    """Refuse when somebody else used the name in the meantime."""
    with suppress(FileNotFoundError):
        os.stat(target.name, dir_fd=target.folder, follow_symlinks=False)
        raise FolderRefusedError(Reason.EXISTS)


@dataclass(slots=True)
class _Copying:
    """One copy, and how much of what was judged is not copied yet."""

    folder: ConfigFolder
    check: Callable[[], None]
    things: int = 0
    size: int = 0

    def next_one(self) -> None:
        """Start with one more thing, while there is a yes to that."""
        # A long copy ends when the one who asked loses access halfway.
        self.check()
        self.take(things=1)

    def take(self, *, things: int = 0, size: int = 0) -> None:
        """Copy no more than what was judged: others can add to it meanwhile."""
        self.things -= things
        self.size -= size
        if self.things < 0 or self.size < 0:
            raise FolderRefusedError(Reason.CHANGED)


def _judge_copy(
    folder: ConfigFolder, source: Place, check: Callable[[], None]
) -> _Copying:
    """Judge everything that would be copied, and return how much it is."""
    job = _Copying(folder, check)
    if not is_folder(source.there):
        refuse_unreadable(source.there)
        if source.there.st_size > MAX_FILE:
            raise FolderRefusedError(Reason.TOO_LARGE)
        job.things, job.size = 1, source.there.st_size
        return job

    for info in _walk(folder, source.folder, source.name):
        job.things += 1
        # The folder itself is not one of the things in it.
        if job.things > MAX_COPIED + 1:
            raise FolderRefusedError(Reason.TOO_LARGE)
        if is_folder(info) or is_link(info):
            continue

        refuse_unreadable(info)
        job.size += info.st_size
        if info.st_size > MAX_FILE:
            raise FolderRefusedError(Reason.TOO_LARGE)
    return job


def _copy_one(job: _Copying, source: Place, to_folder: int, to_name: str) -> None:
    """Copy one thing, with all that is below it when it is a folder."""
    job.next_one()

    if is_link(source.there):
        # The link itself. Where it leads is judged when somebody follows it.
        os.symlink(
            os.readlink(source.name, dir_fd=source.folder), to_name, dir_fd=to_folder
        )
        return

    if not is_folder(source.there):
        _copy_file(job, source, to_folder, to_name)
        return

    with ExitStack() as stack:
        opened = job.folder.enter_one(stack, source.folder, source.name)
        os.mkdir(to_name, _NEW_FOLDER, dir_fd=to_folder)
        made = job.folder.enter_one(stack, to_folder, to_name)

        with os.scandir(opened) as found:
            names = [entry.name for entry in found]
        for name in names:
            if TEMPORARY.fullmatch(name):
                continue

            info = os.stat(name, dir_fd=opened, follow_symlinks=False)
            job.folder.refuse_closed((), info)
            below = Place((*source.names, name), opened, name, info)
            _copy_one(job, below, made, name)


def _copy_file(job: _Copying, source: Place, to_folder: int, to_name: str) -> None:
    """Copy the text of one file, and what it may be used for."""
    with ExitStack() as stack:
        opened = open_file(stack, source)
        copied = os.open(
            to_name,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
            0o600,
            dir_fd=to_folder,
        )
        stack.callback(os.close, copied)

        while part := os.read(opened, CHUNK):
            job.take(size=len(part))
            _write_all(copied, part)

        if marker_of(os.fstat(opened)) != marker_of(source.there):
            raise FolderRefusedError(Reason.CHANGED)
        os.fchmod(copied, S_IMODE(source.there.st_mode) & 0o777)
        os.fsync(copied)

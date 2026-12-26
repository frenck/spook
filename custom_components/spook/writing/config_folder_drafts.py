"""Write a file of the configuration folder, a part at a time.

Nothing half ever takes the place of a file. New text is written next to its
target and then takes its name in one step.
"""

from __future__ import annotations

from contextlib import ExitStack, suppress
from dataclasses import dataclass, field
from hashlib import sha256
import os
from stat import S_IMODE
from threading import RLock
from typing import TYPE_CHECKING, Any, Final

from .config_folder import (
    ConfigFolder,
    FolderRefusedError,
    Place,
    Reason,
    marker_of,
    refuse_unreadable,
)
from .config_folder_deleting import Kept, sweep, unfinished_name
from .config_folder_files import MAX_FILE, refuse_swapped, take_free_name

if TYPE_CHECKING:
    from collections.abc import Callable

#: What a home keeps free, after what somebody adds.
KEEP_FREE: Final = 200 * 1024 * 1024
#: A small change still fits when a disk is nearly full: it can be the one
#: that makes room.
SMALL: Final = 1024 * 1024
KEEP_FREE_FOR_SMALL: Final = 5 * 1024 * 1024

_NEW_FILE: Final = 0o644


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
            refuse_without_space(self.folder, self.size - self.written)
            write_all(self.file, part)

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


def write_all(file: int, part: bytes) -> None:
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

        sweep(folder, place.folder)
        refuse_without_space(place.folder, size)

        temporary = unfinished_name()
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
    old = replaces.info if replaces is not None else before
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
    refuse_swapped(draft.folder, draft.temporary, os.fstat(draft.file))

    if before is None:
        take_free_name(draft.folder, draft.temporary, place.folder, place.name)
    else:
        refuse_swapped(place.folder, place.name, before)
        os.replace(
            draft.temporary,
            place.name,
            src_dir_fd=draft.folder,
            dst_dir_fd=place.folder,
        )

    if replaces is not None:
        replaces.name_went_to(place)


def refuse_without_space(folder: int, size: int) -> None:
    """Refuse what would fill the disk of the home."""
    disk = os.statvfs(folder)
    keep = KEEP_FREE_FOR_SMALL if size <= SMALL else KEEP_FREE
    if disk.f_bavail * disk.f_frsize - size < keep:
        raise FolderRefusedError(Reason.NO_SPACE)

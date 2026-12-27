"""Copy a file or a folder of the configuration folder.

A copied folder appears once all of it is there.
"""

from __future__ import annotations

from contextlib import ExitStack, suppress
from dataclasses import dataclass
import os
from stat import S_IMODE
from typing import TYPE_CHECKING, Final

from .config_folder import (
    ConfigFolder,
    FolderRefusedError,
    Place,
    Reason,
    is_folder,
    is_hidden,
    is_link,
    marker_of,
    open_file,
    refuse_unreadable,
)
from .config_folder_deleting import remove, unfinished_name, walk
from .config_folder_drafts import refuse_without_space, write_all
from .config_folder_files import (
    CHUNK,
    MAX_FILE,
    NEW_FOLDER,
    marker_at,
    refuse_inside,
    take_free_name,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from .config_folder_deleting import Kept

#: One copy takes at most this many files and folders.
MAX_COPIED: Final = 20_000


def copy(
    folder: ConfigFolder,
    path: str,
    to: str,
    check: Callable[[], None],
    replaces: Kept | None = None,
) -> str | None:
    """Copy a file, or a folder with everything in it, to a name that is free.

    Returns the marker of the copy.
    """
    with ExitStack() as stack:
        source = folder.place(stack, path)
        target = folder.place(stack, to, follow_last=False)
        if target.info is not None:
            raise FolderRefusedError(Reason.EXISTS)

        job = _judge_copy(folder, source, check)
        if is_folder(source.there):
            refuse_inside(source, target)
        refuse_without_space(target.folder, job.size)

        copied = unfinished_name()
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
                take_free_name(target.folder, copied, target.folder, target.name)
        except BaseException:
            with suppress(OSError, FolderRefusedError):
                remove(folder, target.folder, copied)
            raise

        if replaces is not None:
            replaces.name_went_to(target)
        return marker_at(folder, target)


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

    for info in walk(folder, source.folder, source.name):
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
        os.mkdir(to_name, NEW_FOLDER, dir_fd=to_folder)
        made = job.folder.enter_one(stack, to_folder, to_name)

        with os.scandir(opened) as found:
            names = [entry.name for entry in found]
        for name in names:
            if is_hidden(name):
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
            write_all(copied, part)

        if marker_of(os.fstat(opened)) != marker_of(source.there):
            raise FolderRefusedError(Reason.CHANGED)
        os.fchmod(copied, S_IMODE(source.there.st_mode) & 0o777)
        os.fsync(copied)

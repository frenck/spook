"""Delete from the configuration folder, and keep a deleted file for a while.

A deleted folder is gone from its place, whole, before what was in it goes.
"""

from __future__ import annotations

from contextlib import ExitStack, suppress
from dataclasses import dataclass
import errno
import os
from stat import S_ISREG
import time
from typing import TYPE_CHECKING, Final
from uuid import uuid4

from .config_folder import (
    MAX_DEPTH,
    MAX_NAME_BYTES,
    SET_ASIDE,
    UNFINISHED,
    ConfigFolder,
    FolderRefusedError,
    Place,
    Reason,
    identity,
    is_folder,
    is_hidden,
)
from .config_folder_files import (
    describe,
    refuse_swapped,
    refuse_unmovable,
    take_free_name,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

# What a write leaves behind when Home Assistant stops halfway is taken away
# by a later write in the same folder.
_LEFT_BEHIND_AFTER: Final = 24 * 60 * 60


@dataclass(frozen=True, slots=True)
class Seen:
    """What a listing said is in a place, for somebody who deletes it.

    Yes to deleting a file is no yes to the folder that took its place.
    """

    folder: bool
    link: bool = False
    marker: str | None = None


@dataclass(slots=True)
class Kept:
    """Something deleted that is still there under a name nobody sees.

    It holds on to its folder, and not to the path of it: the folder can get
    another name or another place in the meantime. Whoever is done with it
    closes it. A file that is still there after that is one everybody sees.
    """

    folder: int
    name: str
    temporary: str
    info: os.stat_result
    #: The file that replaces this one has its name now.
    replaced: bool = False

    def name_went_to(self, place: Place) -> None:
        """Remember where the new file went. That can be in another folder."""
        self.replaced = place.name == self.name and os.path.samestat(
            os.fstat(place.folder), os.fstat(self.folder)
        )

    def close(self) -> None:
        """Let go of the folder, and of the name."""
        SET_ASIDE.discard(self.temporary)
        os.close(self.folder)


def put_back(kept: Kept) -> None:
    """Give a deleted file its name again, or end it when the new one has that.

    When it can do neither, this fails and the file stays, next to its place:
    another person can have made a file with that name. And being sure that a
    name is free can take room, on a disk that is full.
    """
    if kept.replaced:
        os.unlink(kept.temporary, dir_fd=kept.folder)
    else:
        take_free_name(kept.folder, kept.temporary, kept.folder, kept.name)


def let_go(folder: ConfigFolder, kept: Kept) -> None:
    """Take something deleted away for good."""
    remove(folder, kept.folder, kept.temporary)


def unfinished_name() -> str:
    """Return a name for what Spook is busy with, that a later write clears."""
    return f".spook-{uuid4().hex}.tmp"


def _old_name(name: str) -> str:
    """Return a name for a deleted file that says which one it was."""
    ending = f".old-{uuid4().hex[:8]}"
    fits = name.encode()[: MAX_NAME_BYTES - len(ending)]
    return fits.decode("utf-8", "ignore") + ending


def _set_aside(place: Place) -> Kept:
    """Take something out of its place, in one step and with all that is in it."""
    # A file can come back, and is not to be mistaken for something unfinished.
    aside = unfinished_name() if is_folder(place.there) else _old_name(place.name)
    kept = Kept(os.dup(place.folder), place.name, aside, place.there)
    # Before it is there: a listing can be looking at this moment.
    SET_ASIDE.add(aside)
    try:
        os.rename(place.name, aside, src_dir_fd=kept.folder, dst_dir_fd=kept.folder)
    except BaseException:
        kept.close()
        raise

    return kept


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
            refuse_swapped(place.folder, place.name, before)
            if S_ISREG(before.st_mode):
                return _set_aside(place)

            os.unlink(place.name, dir_fd=place.folder)
            return None

        refuse_unmovable(folder, place)
        if not recursive:
            _delete_empty(folder, place, check)
            return None

        for _ in walk(folder, place.folder, place.name, removing=True):
            # Everything below is judged before the first of it goes.
            pass

        # This is the deletion: it is there with all that is in it, or gone.
        # Clearing it never brings half of it back.
        check()
        gone = _set_aside(place)
        _refuse_another(gone)
        try:
            remove(folder, gone.folder, gone.temporary)
        except OSError, FolderRefusedError:
            return gone

        gone.close()
        return None


def _refuse_another(gone: Kept) -> None:
    """Give a folder its name back when it is not the one that was judged.

    The same when nobody can tell.
    """
    with suppress(OSError):
        now = os.stat(gone.temporary, dir_fd=gone.folder, follow_symlinks=False)
        if identity(now) == identity(gone.info):
            return

    try:
        os.rename(
            gone.temporary, gone.name, src_dir_fd=gone.folder, dst_dir_fd=gone.folder
        )
    finally:
        gone.close()
    raise FolderRefusedError(Reason.CHANGED)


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
        sweep(folder, opened)
        with os.scandir(opened) as found:
            names = [entry.name for entry in found]

    if not all(is_hidden(name) for name in names):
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


def walk(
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
                yield from walk(folder, opened, child, depth + 1, removing=removing)
            else:
                yield below


def remove(folder: ConfigFolder, parent: int, name: str) -> None:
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
            remove(folder, opened, child)

    os.rmdir(name, dir_fd=parent)


def sweep(folder: ConfigFolder, opened: int) -> None:
    """Take away what an earlier write left when Home Assistant stopped.

    A deleted file is not one of those. After a crash everybody sees it, and
    the person whose file it is decides.
    """
    with os.scandir(opened) as found:
        left = [entry.name for entry in found if UNFINISHED.fullmatch(entry.name)]

    for name in left:
        with suppress(OSError, FolderRefusedError):
            info = os.stat(name, dir_fd=opened, follow_symlinks=False)
            # A folder that is kept aside has the time of its last change. The
            # other time is of when it got this name.
            if time.time() - max(info.st_mtime, info.st_ctime) > _LEFT_BEHIND_AFTER:
                remove(folder, opened, name)

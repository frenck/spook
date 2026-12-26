"""Judge paths in the configuration folder, and open what may be opened.

VS Code shows the configuration folder of a home. What it asks for arrives
as text, and nothing in that text is trusted: every request is judged here,
on the home, each time again.

- A path is a list of names below the folder. No `..`, nothing absolute.
- Links are looked up first. What they lead to is judged like any other
  path, so a link inside the folder works, and one that leaves it does not.
  After that, every folder on the way is opened without following links:
  something swapped for a link in between is refused, not followed.
- What holds sign-ins, keys, backups or the database is closed: by its name,
  in every spelling a file system can take for the same name, and by what it
  is on the disk, so another way in ends at the same closed door.
- A file with a second name (a hard link) stays shut: the other name can be
  one of the closed ones, and a file does not say what its other names are.
"""

from __future__ import annotations

from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass, field
from enum import StrEnum, auto
import errno
from fnmatch import fnmatchcase
from hashlib import sha256
import os
from pathlib import Path
import re
from stat import S_ISDIR, S_ISLNK, S_ISREG
from typing import TYPE_CHECKING, Final
import unicodedata

if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

MAX_PATH: Final = 1024
MAX_NAME_BYTES: Final = 255
MAX_DEPTH: Final = 40

#: What Spook calls something it is still writing, or still clearing.
UNFINISHED: Final = re.compile(r"\.spook-[0-9a-f]{32}\.tmp")

#: The names of the deleted files that Spook holds on to for a moment. A name
#: is in here for as long as it does, and not longer: when Home Assistant
#: crashes, what is left on the disk is a file like any other.
SET_ASIDE: Final[set[str]] = set()


class Why(StrEnum):
    """Why something in the configuration folder stays closed."""

    SETTINGS = auto()
    DATABASE = auto()
    BACKUP = auto()
    KEYS = auto()
    # A link that leads out of the folder, and one that leads nowhere.
    OUTSIDE = auto()
    BROKEN = auto()
    # A file with more than one name on the disk.
    SECOND_NAME = auto()
    # No file and no folder, but a device, a pipe or a socket.
    SPECIAL = auto()
    # A name that cannot be written as text.
    NAME = auto()


class Reason(StrEnum):
    """Why Spook does not do what was asked."""

    BUSY = auto()
    CHANGED = auto()
    CLOSED = auto()
    DENIED = auto()
    EXISTS = auto()
    GONE = auto()
    HOLDS_CLOSED = auto()
    INSIDE_ITSELF = auto()
    MISSING = auto()
    NAME = auto()
    NO_SPACE = auto()
    NOT_A_FILE = auto()
    NOT_A_FOLDER = auto()
    NOT_EMPTY = auto()
    OTHER_DISK = auto()
    STORAGE = auto()
    TOO_LARGE = auto()


class FolderRefusedError(Exception):
    """Spook does not do this, and why. The path is not in the message."""

    def __init__(self, reason: Reason, why: Why | None = None) -> None:
        """Keep the reason, for the one who asked."""
        super().__init__(reason)
        self.reason = reason
        self.why = why


@dataclass(frozen=True, slots=True)
class ClosedRule:
    """Something in the configuration folder that stays closed.

    `folder` is where it is, as names below the configuration folder, and
    `name` is what it is called there: folded, see `fold`, and with `*` for
    any text.
    """

    folder: tuple[str, ...]
    name: str
    why: Why


# What Home Assistant and its integrations write themselves, and that holds
# sign-ins, keys or a copy of them. All of it sits right in the configuration
# folder. The files an integration writes there are from before Home Assistant
# had `.storage`, and are few: new integrations use `.storage`.
CLOSED: Final[tuple[ClosedRule, ...]] = (
    ClosedRule((), ".storage", Why.SETTINGS),
    ClosedRule((), ".cloud", Why.SETTINGS),
    ClosedRule((), "home-assistant_v2.db", Why.DATABASE),
    ClosedRule((), "home-assistant_v2.db[-.]*", Why.DATABASE),
    ClosedRule((), "backups", Why.BACKUP),
    ClosedRule((), "tmp_backups", Why.BACKUP),
    ClosedRule((), ".ha_restore", Why.BACKUP),
    ClosedRule((), "zigbee.db", Why.KEYS),
    ClosedRule((), "zigbee.db[-.]*", Why.KEYS),
    # August, iOS, Matrix, Nanoleaf, Remember The Milk and Schluter.
    ClosedRule((), ".*.conf", Why.KEYS),
    ClosedRule((), "html5_push_registrations.conf", Why.KEYS),
    ClosedRule((), "nexia_config_*.conf", Why.KEYS),
    ClosedRule((), ".google_maps_location_sharing.cookies*", Why.KEYS),
    ClosedRule((), "flume_token_file*", Why.KEYS),
    ClosedRule((), "skybell_*.pickle", Why.KEYS),
    ClosedRule((), "lutron_caseta-*.pem", Why.KEYS),
    ClosedRule((), "tesla_*.key", Why.KEYS),
    ClosedRule((), "abode", Why.KEYS),
    ClosedRule((), "bosch_shc", Why.KEYS),
)


def fold(name: str) -> str:
    """Return what every spelling of the same name has in common.

    A file system can take names that differ in case or in how their letters
    are put together for one name. Some also ignore characters nobody sees,
    or a dot or space at the end.
    """
    folded = unicodedata.normalize("NFKC", name).casefold()
    visible = "".join(
        letter for letter in folded if unicodedata.category(letter) != "Cf"
    )
    return visible.rstrip(". ") or visible


def database_rules(root: Path, database: str | None, why: Why) -> list[ClosedRule]:
    """Return the rules for a database with a path of its own, if it is in here."""
    if not database:
        return []

    rules = []
    for path, base in (
        (Path(database), root),
        (Path(os.path.realpath(database)), Path(os.path.realpath(root))),
    ):
        try:
            *folder, name = path.relative_to(base).parts
        except ValueError:
            # Not in the configuration folder, or the folder itself.
            continue

        rules.extend(_with_what_is_next_to_it(tuple(folder), name, why))

    return rules


def _with_what_is_next_to_it(
    folder: tuple[str, ...], name: str, why: Why
) -> list[ClosedRule]:
    """Close a file, and what a database keeps next to it under the same name."""
    # A name with a `*` or a `[` is a plain name here.
    plain = re.sub(r"([*?[])", r"[\1]", fold(name))
    return [ClosedRule(folder, pattern, why) for pattern in (plain, f"{plain}[-.]*")]


def names_of(path: str) -> tuple[str, ...]:
    """Take a path apart, and refuse one that is not plain names."""
    if path == "":
        return ()

    names = tuple(path.split("/"))
    if len(path) > MAX_PATH or len(names) > MAX_DEPTH:
        raise FolderRefusedError(Reason.NAME)

    for name in names:
        if not usable_name(name) or is_hidden(name):
            raise FolderRefusedError(Reason.NAME)

    return names


def is_hidden(name: str) -> bool:
    """Return if Spook is busy with this. Nobody else sees or uses it."""
    return name in SET_ASIDE or UNFINISHED.fullmatch(name) is not None


def usable_name(name: str) -> bool:
    """Return if Spook can pass this name on and get the same file back."""
    if name in {"", ".", ".."} or "/" in name or "\x00" in name:
        return False

    if any(unicodedata.category(letter) == "Cc" for letter in name):
        return False

    try:
        return len(name.encode("utf-8")) <= MAX_NAME_BYTES
    except UnicodeEncodeError:
        # Bytes that are no text. There is no way to say this name.
        return False


def identity(info: os.stat_result) -> tuple[int, int]:
    """Return what a file or folder is on the disk, whatever it is called."""
    return info.st_dev, info.st_ino


def marker_of(info: os.stat_result) -> str:
    """Return a short text that is another one once the file changed."""
    return f"{info.st_ino:x}.{info.st_size:x}.{info.st_mtime_ns:x}.{info.st_ctime_ns:x}"


def marker_of_folder(info: os.stat_result) -> str:
    """Return a short text that stays the same for as long as the folder does.

    A file that comes or goes does not make it another folder. What the disk
    calls it stays in here.
    """
    return sha256(repr(identity(info)).encode()).hexdigest()[:32]


@contextmanager
def refusing() -> Iterator[None]:
    """Turn what the disk says into a reason Spook has words for."""
    try:
        yield
    except FileNotFoundError:
        raise FolderRefusedError(Reason.MISSING) from None
    except FileExistsError:
        raise FolderRefusedError(Reason.EXISTS) from None
    except NotADirectoryError:
        raise FolderRefusedError(Reason.NOT_A_FOLDER) from None
    except IsADirectoryError:
        raise FolderRefusedError(Reason.NOT_A_FILE) from None
    except PermissionError:
        raise FolderRefusedError(Reason.DENIED) from None
    except OSError as err:
        raise FolderRefusedError(_REASONS.get(err.errno or 0, Reason.STORAGE)) from None


_REASONS: Final[dict[int, Reason]] = {
    # Something became a link after it was judged.
    errno.ELOOP: Reason.CHANGED,
    errno.ENOTEMPTY: Reason.CHANGED,
    errno.ENAMETOOLONG: Reason.NAME,
    errno.EILSEQ: Reason.NAME,
    errno.ENOSPC: Reason.NO_SPACE,
    errno.EDQUOT: Reason.NO_SPACE,
    errno.EFBIG: Reason.TOO_LARGE,
    errno.EROFS: Reason.DENIED,
    errno.EXDEV: Reason.OTHER_DISK,
    errno.EBUSY: Reason.OTHER_DISK,
    errno.EINVAL: Reason.NAME,
}


@dataclass(slots=True)
class Place:
    """One name in a folder that is open, and what is there now, if anything."""

    names: tuple[str, ...]
    folder: int
    name: str
    info: os.stat_result | None

    @property
    def there(self) -> os.stat_result:
        """Return what is there, or refuse when nothing is."""
        if self.info is None:
            raise FolderRefusedError(Reason.MISSING)

        return self.info


@dataclass(slots=True)
class ConfigFolder:
    """The configuration folder of this home, for one request."""

    root: Path
    fd: int
    # The folders with something closed in them, by their folded names, and
    # what is closed there.
    rules: dict[tuple[str, ...], list[tuple[str, Why]]]
    # What the closed things are on the disk.
    closed: dict[tuple[int, int], Why] = field(default_factory=dict)
    # Folders with something closed somewhere below them.
    above_closed: set[tuple[int, int]] = field(default_factory=set)

    def closed_by_name(self, names: Sequence[str]) -> Why | None:
        """Return why a path is closed: it, or a folder it is in."""
        folded = tuple(fold(name) for name in names)
        for depth, name in enumerate(folded):
            for pattern, why in self.rules.get(folded[:depth], ()):
                if fnmatchcase(name, pattern):
                    return why

        return None

    def refuse_closed(
        self, names: Sequence[str], info: os.stat_result | None = None
    ) -> None:
        """Refuse what is closed, by its name or by what it is on the disk."""
        why = self.closed_by_name(names)
        if why is None and info is not None:
            why = self.closed.get(identity(info))
        if why is not None:
            raise FolderRefusedError(Reason.CLOSED, why)

    def real_names(
        self, names: tuple[str, ...], *, follow_last: bool = True
    ) -> tuple[str, ...]:
        """Return where a path leads once its links are followed.

        Without `follow_last` a link at the end stays what it is: deleting or
        renaming a link is about the link.
        """
        if not names:
            return ()

        followed = names if follow_last else names[:-1]
        path = os.path.realpath(self.root.joinpath(*followed))
        try:
            real = Path(path).relative_to(self.root).parts
        except ValueError:
            raise FolderRefusedError(Reason.CLOSED, Why.OUTSIDE) from None

        real = real if follow_last else (*real, names[-1])
        if not all(usable_name(name) for name in real):
            raise FolderRefusedError(Reason.CLOSED, Why.NAME)

        return real

    def enter(self, stack: ExitStack, names: Sequence[str]) -> int:
        """Open a folder, one name at a time and never through a link."""
        self.refuse_closed(names)

        folder = self.fd
        for name in names:
            folder = self.enter_one(stack, folder, name)

        return folder

    def enter_one(self, stack: ExitStack, folder: int, name: str) -> int:
        """Open one folder in a folder that is open."""
        entered = os.open(
            name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder
        )
        stack.callback(os.close, entered)

        self.refuse_closed((), os.fstat(entered))
        return entered

    def place(self, stack: ExitStack, path: str, *, follow_last: bool = True) -> Place:
        """Find the one place a path is about, with its folder open."""
        asked = names_of(path)
        if not asked:
            # The configuration folder itself is never moved or replaced.
            raise FolderRefusedError(Reason.HOLDS_CLOSED)

        # The name it was asked by is judged too: a link called `.storage`
        # is as closed as what it leads to.
        self.refuse_closed(asked)
        names = self.real_names(asked, follow_last=follow_last)
        if not names:
            raise FolderRefusedError(Reason.HOLDS_CLOSED)
        self.refuse_closed(names)

        folder = self.enter(stack, names[:-1])
        try:
            info = os.stat(names[-1], dir_fd=folder, follow_symlinks=False)
        except FileNotFoundError:
            info = None
        self.refuse_closed(names, info)

        return Place(names, folder, names[-1], info)

    def refuse_above_closed(self, info: os.stat_result) -> None:
        """Refuse to move, copy or delete a folder with something closed in it."""
        if identity(info) in self.above_closed:
            raise FolderRefusedError(Reason.HOLDS_CLOSED)


def refuse_unreadable(info: os.stat_result) -> None:
    """Refuse everything that is not one plain file with one name."""
    if S_ISDIR(info.st_mode):
        raise FolderRefusedError(Reason.NOT_A_FILE)

    if (why := unreadable(info)) is not None:
        raise FolderRefusedError(Reason.CLOSED, why)


def unreadable(info: os.stat_result) -> Why | None:
    """Return why this is not one plain file with one name."""
    if not S_ISREG(info.st_mode):
        return Why.SPECIAL

    return Why.SECOND_NAME if info.st_nlink != 1 else None


def open_file(stack: ExitStack, place: Place, *, may_change: bool = False) -> int:
    """Open a file to read, and be sure it is the one that was judged.

    A log gets lines all the time. That is still the same file.
    """
    refuse_unreadable(place.there)

    # A pipe that took its place would make opening wait for a writer.
    opened = os.open(
        place.name,
        os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
        dir_fd=place.folder,
    )
    stack.callback(os.close, opened)

    now = os.fstat(opened)
    refuse_unreadable(now)
    same = identity if may_change else marker_of
    if same(now) != same(place.there):
        raise FolderRefusedError(Reason.CHANGED)

    return opened


@contextmanager
def open_folder(root: Path, rules: Sequence[ClosedRule] = ()) -> Iterator[ConfigFolder]:
    """Open the configuration folder for one request.

    What is closed is looked up on the disk each time: Home Assistant can
    have made or replaced it since.
    """
    with refusing(), ExitStack() as stack:
        # The folder itself can be a link, like in a development setup. It is
        # Home Assistant's own setting, so that one is followed.
        real = Path(os.path.realpath(root))
        fd = os.open(real, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, fd)

        folder = ConfigFolder(real, fd, {})
        everything = (*CLOSED, *rules)
        for rule in everything:
            parent = tuple(fold(name) for name in rule.folder)
            folder.rules.setdefault(parent, []).append((rule.name, rule.why))

        _find_closed(folder, {rule.folder for rule in everything})
        yield folder


def _find_closed(folder: ConfigFolder, parents: set[tuple[str, ...]]) -> None:
    """Remember what the closed things are on the disk, and what is above them."""
    waiting = list(parents)
    while waiting:
        parent = waiting.pop()
        _remember_above(folder, folder.root.joinpath(*parent))

        try:
            names = [path.name for path in folder.root.joinpath(*parent).iterdir()]
        except OSError:
            # Not made yet, or not to be read by Home Assistant either.
            continue

        for name in names:
            why = folder.closed_by_name((*parent, name))
            if why is None:
                continue

            path = folder.root.joinpath(*parent, name)
            real = Path(os.path.realpath(path))
            if real != path:
                # `.storage` can be a link to another folder in here.
                _remember_above(folder, real.parent)
                waiting.extend(_close_target(folder, real, why))

            with suppress(OSError):
                folder.closed[identity(real.stat())] = why


def _close_target(folder: ConfigFolder, real: Path, why: Why) -> list[tuple[str, ...]]:
    """Close the file a closed link leads to by its own name too.

    A database keeps a part of itself in files next to it, and those are named
    after the file and not after the link. Returns the folder it is in when
    something new is closed there, to look at again.
    """
    if not real.is_relative_to(folder.root) or real.is_dir():
        return []

    *parent, name = real.relative_to(folder.root).parts
    rules = folder.rules.setdefault(tuple(fold(part) for part in parent), [])
    new = [
        (rule.name, rule.why)
        for rule in _with_what_is_next_to_it((), name, why)
        if (rule.name, rule.why) not in rules
    ]
    rules.extend(new)
    return [tuple(parent)] if new else []


def _remember_above(folder: ConfigFolder, path: Path) -> None:
    """Remember this folder and the ones above it, up to the configuration folder."""
    real = Path(os.path.realpath(path))
    while real.is_relative_to(folder.root):
        # A folder that is not there holds nothing.
        with suppress(OSError):
            folder.above_closed.add(identity(real.stat()))

        if real == folder.root:
            break
        real = real.parent


def is_link(info: os.stat_result) -> bool:
    """Return if this is a link, and not what it leads to."""
    return S_ISLNK(info.st_mode)


def is_folder(info: os.stat_result) -> bool:
    """Return if this is a folder."""
    return S_ISDIR(info.st_mode)

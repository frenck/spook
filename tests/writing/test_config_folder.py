"""Tests for what may be opened in the configuration folder.

Each of these tries a way around it.
"""

from __future__ import annotations

from contextlib import ExitStack
import os
from typing import TYPE_CHECKING
import unicodedata

import pytest

from custom_components.spook.writing.config_folder import (
    MAX_DEPTH,
    MAX_PATH,
    ConfigFolder,
    FolderRefusedError,
    Reason,
    Why,
    database_rules,
    fold,
    names_of,
    open_file,
    open_folder,
    usable_name,
)

from .config_folder_home import CLOSED_FILES, OPEN_FILES, SIGN_IN, fill, write

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path


@pytest.fixture(name="home")
def fixture_home(tmp_path: Path) -> Path:
    """Return a home in a folder of its own, with something next to it."""
    write(tmp_path / "outside" / "passwords", SIGN_IN)
    return fill(tmp_path / "config")


def read(folder: ConfigFolder, path: str) -> str:
    """Read a file the way every request does."""
    with ExitStack() as stack:
        opened = open_file(stack, folder.place(stack, path))
        return os.read(opened, 1024).decode()


def refusal(home: Path, path: str) -> FolderRefusedError:
    """Return why a path cannot be read."""
    with pytest.raises(FolderRefusedError) as caught, open_folder(home) as folder:
        read(folder, path)
    return caught.value


@pytest.mark.parametrize("path", OPEN_FILES)
def test_open(home: Path, path: str) -> None:
    """Everything somebody works on opens, secrets.yaml like the rest."""
    with open_folder(home) as folder:
        assert read(folder, path) == OPEN_FILES[path]


@pytest.mark.parametrize("path", CLOSED_FILES)
def test_closed(home: Path, path: str) -> None:
    """Nothing with sign-ins, keys, backups or the database opens."""
    error = refusal(home, path)
    assert (error.reason, bool(error.why)) == (Reason.CLOSED, True)


@pytest.mark.parametrize(
    "path",
    [
        "../outside/passwords",
        "packages/../../outside/passwords",
        "packages/../.storage/auth",
        "./.storage/auth",
        ".",
        "..",
        "/etc/hosts",
        "/",
        "//etc/hosts",
        "packages//kitchen.yaml",
        "packages/",
        "packages/kitchen.yaml/",
        "packages/kitchen.yaml\x00.txt",
        "packages/\nkitchen.yaml",
        "packages/\x7f",
        "a" * 256,
        "é" * 128,
        "a/" * MAX_DEPTH + "a",
        "a" * (MAX_PATH + 1),
        "\udcff",
        ".spook-0123456789abcdef0123456789abcdef.tmp",
    ],
)
def test_no_names(home: Path, path: str) -> None:
    """A path is a list of names below the folder, and nothing else."""
    assert refusal(home, path).reason is Reason.NAME


@pytest.mark.parametrize(
    "path",
    [
        ".STORAGE/auth",
        ".Storage/auth",
        ".storage./auth",
        ".storage /auth",
        ".sto\u200crage/auth",
        ".\u017ftorage/auth",  # A long s.
        ".\uff53torage/auth",  # A full width s.
        "HOME-ASSISTANT_V2.DB",
        "Home-Assistant_v2.db-WAL",
        "Zigbee.db",
        "BACKUPS/one.tar",
        ".ha_restore",
        "flume_token_file-me",
        "abode/cookies.json",
    ],
)
def test_other_spellings(home: Path, path: str) -> None:
    """A spelling some file system takes for the same name is as closed."""
    assert refusal(home, path).reason is Reason.CLOSED


def test_letters_put_together() -> None:
    """One letter, or a letter with an accent after it, are the same name."""
    assert fold(unicodedata.normalize("NFD", "Café")) == fold("café")


def test_link_out(home: Path) -> None:
    """A link that leaves the folder is not followed, wherever it is."""
    outside = home.parent / "outside"
    (home / "link").symlink_to(outside)
    (home / "packages" / "up").symlink_to("../../outside")
    (home / "one").symlink_to(outside / "passwords")

    for path in ("link/passwords", "packages/up/passwords", "one", "link"):
        error = refusal(home, path)
        assert (error.reason, error.why) == (Reason.CLOSED, Why.OUTSIDE)


def test_link_next_to(home: Path) -> None:
    """A folder with a name that starts the same is not in the folder."""
    write(home.parent / "config-old" / "passwords", SIGN_IN)
    (home / "old").symlink_to("../config-old")
    assert refusal(home, "old/passwords").why is Why.OUTSIDE


def test_link_inside(home: Path) -> None:
    """A link that stays in the folder works, like in a development setup."""
    (home / "kitchen").symlink_to("packages")
    (home / "kitchen.yaml").symlink_to("packages/kitchen.yaml")
    with open_folder(home) as folder:
        assert read(folder, "kitchen/kitchen.yaml") == "light: []\n"
        assert read(folder, "kitchen.yaml") == "light: []\n"


@pytest.mark.parametrize(
    ("target", "path"),
    [
        (".storage", "link/auth"),
        (".storage/auth", "link"),
        (".", "link/.storage/auth"),
        (".storage/spook", "link/deeper/still"),
        ("../config/.storage", "link/auth"),
        ("home-assistant_v2.db", "link"),
    ],
)
def test_link_to_closed(home: Path, target: str, path: str) -> None:
    """A link is no way around what is closed."""
    (home / "link").symlink_to(target)
    assert refusal(home, path).reason is Reason.CLOSED


def test_link_to_link(home: Path) -> None:
    """Nor is a link to a link, or one that goes around in circles."""
    (home / "first").symlink_to("second")
    (home / "second").symlink_to(".storage")
    assert refusal(home, "first/auth").reason is Reason.CLOSED

    (home / "round").symlink_to("around")
    (home / "around").symlink_to("round")
    assert refusal(home, "round/auth")


def test_storage_is_a_link(home: Path) -> None:
    """Storage kept elsewhere in the folder is closed by both of its names."""
    (home / ".storage").rename(home / "kept")
    (home / ".storage").symlink_to("kept")
    for path in (".storage/auth", "kept/auth", "kept"):
        assert refusal(home, path).reason is Reason.CLOSED


@pytest.mark.parametrize("made", ["now", "later"])
def test_file_next_to_a_closed_target(home: Path, made: str) -> None:
    """What a database keeps next to itself is closed where the database is."""
    (home / "zigbee.db").unlink()
    (home / "zigbee.db").symlink_to("packages/radio[1].db")
    # And that one is a link itself.
    (home / "packages" / "radio[1].db").symlink_to("../www/real.db")
    if made == "now":
        write(home / "www" / "real.db", SIGN_IN)
    for ending in ("-wal", "-shm", "-journal"):
        write(home / "www" / f"real.db{ending}", SIGN_IN)
        assert refusal(home, f"www/real.db{ending}").why is Why.KEYS
        (home / "link").symlink_to(f"www/real.db{ending}")
        assert refusal(home, "link").why is Why.KEYS
        (home / "link").unlink()

    # What is next to it can be a link as well.
    write(home / "packages" / "log", SIGN_IN)
    (home / "www" / "real.db-log").symlink_to("../packages/log")
    assert refusal(home, "packages/log").why is Why.KEYS

    write(home / "www" / "real.dbx", "mine")
    with open_folder(home) as folder:
        assert read(folder, "www/real.dbx") == "mine"
        assert folder.closed_by_name(("www", "REAL.db")) is Why.KEYS


def test_folder_is_a_link(home: Path) -> None:
    """The configuration folder itself can be a link."""
    link = home.parent / "linked"
    link.symlink_to(home)
    with open_folder(link) as folder:
        assert read(folder, "packages/kitchen.yaml") == "light: []\n"
    assert refusal(link, ".storage/auth").reason is Reason.CLOSED


def test_second_name(home: Path) -> None:
    """A file with another name can be one of the closed ones."""
    os.link(home / ".storage" / "auth", home / "innocent.yaml")
    error = refusal(home, "innocent.yaml")
    assert (error.reason, error.why) == (Reason.CLOSED, Why.SECOND_NAME)

    # The database is known by what it is on the disk as well.
    os.link(home / "home-assistant_v2.db", home / "numbers.txt")
    assert refusal(home, "numbers.txt").why is Why.DATABASE


def test_pipe(home: Path) -> None:
    """A pipe would keep a thread waiting for somebody to write."""
    os.mkfifo(home / "pipe.yaml")
    error = refusal(home, "pipe.yaml")
    assert (error.reason, error.why) == (Reason.CLOSED, Why.SPECIAL)


def test_swapped_for_a_link(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A folder that becomes a link after it was judged is not followed."""
    real_names = ConfigFolder.real_names

    def swap(self: ConfigFolder, *args: object, **kwargs: object) -> tuple[str, ...]:
        """Judge first, and then change what was judged."""
        names = real_names(self, *args, **kwargs)  # type: ignore[arg-type]
        (home / "packages").rename(home / "elsewhere")
        (home / "packages").symlink_to(".storage")
        return names

    monkeypatch.setattr(ConfigFolder, "real_names", swap)
    with pytest.raises(FolderRefusedError) as caught, open_folder(home) as folder:
        read(folder, "packages/auth")
    assert caught.value.reason in {Reason.CHANGED, Reason.NOT_A_FOLDER}


def read_after(home: Path, change: Callable[[], object]) -> None:
    """Open a file after something happened between judging and opening."""
    with open_folder(home) as folder, ExitStack() as stack:
        place = folder.place(stack, "packages/kitchen.yaml")
        change()
        open_file(stack, place)


def test_file_swapped_for_a_link(home: Path) -> None:
    """Nor is a file."""
    kitchen = home / "packages" / "kitchen.yaml"

    def swap() -> None:
        """Let the name lead to a sign-in."""
        kitchen.unlink()
        kitchen.symlink_to("../.storage/auth")

    with pytest.raises(FolderRefusedError) as caught:
        read_after(home, swap)
    assert caught.value.reason is Reason.CHANGED


def test_file_swapped_for_another(home: Path) -> None:
    """A file that is another one than was judged is not read either."""
    kitchen = home / "packages" / "kitchen.yaml"
    with pytest.raises(FolderRefusedError) as caught:
        read_after(home, lambda: (home / ".storage" / "auth").replace(kitchen))
    assert caught.value.reason is Reason.CHANGED


@pytest.mark.parametrize("name", ["house.db", "house[1].db", "Hüis.db"])
def test_database_elsewhere(home: Path, name: str) -> None:
    """A recorder with a path of its own in the folder is closed there."""
    for path in (name, f"{name}-wal", f"{name}.corrupt.2026"):
        write(home / "data" / path, SIGN_IN)
    write(home / "data" / "house1.db.yaml", "mine")
    rules = database_rules(home, str(home / "data" / name), Why.DATABASE)

    for path in (name, f"{name}-wal", f"{name}.corrupt.2026", name.upper()):
        with (
            pytest.raises(FolderRefusedError) as caught,
            open_folder(home, rules) as folder,
        ):
            read(folder, f"data/{path}")
        assert caught.value.why is Why.DATABASE

    with open_folder(home, rules) as folder:
        assert read(folder, "data/house1.db.yaml") == "mine"


def test_database_through_a_link(home: Path) -> None:
    """A database reached through a link is closed at both ends."""
    write(home / "disk" / "house.db", SIGN_IN)
    (home / "data").symlink_to("disk")
    rules = database_rules(home, str(home / "data" / "house.db"), Why.DATABASE)
    for path in ("data/house.db", "disk/house.db"):
        with (
            pytest.raises(FolderRefusedError) as caught,
            open_folder(home, rules) as folder,
        ):
            read(folder, path)
        assert caught.value.why is Why.DATABASE


def test_database_outside(home: Path) -> None:
    """A database that is not in the folder has nothing to close."""
    assert not database_rules(home, "/var/lib/house.db", Why.DATABASE)
    assert not database_rules(home, None, Why.DATABASE)
    assert not database_rules(home, "", Why.DATABASE)


def test_names() -> None:
    """The folder itself has no names, and bytes that are no text have none."""
    assert not names_of("")
    assert names_of("a/b c/ü") == ("a", "b c", "ü")
    assert not usable_name(os.fsdecode(b"\xff"))


def test_missing(home: Path) -> None:
    """Not there is another answer than closed."""
    assert refusal(home, "nowhere.yaml").reason is Reason.MISSING
    assert refusal(home, "nowhere/at/all.yaml").reason is Reason.MISSING
    assert refusal(home, "configuration.yaml/x").reason is Reason.NOT_A_FOLDER
    assert refusal(home, "packages").reason is Reason.NOT_A_FILE

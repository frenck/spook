"""Tests for changing files in the configuration folder.

What a test says never happens is compared on the disk afterwards.
"""

from __future__ import annotations

from dataclasses import replace
import errno
from functools import partial
from hashlib import sha256
import os
from pathlib import Path
import re
import time
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.exceptions import Unauthorized

from custom_components.spook.writing import (
    config_folder_copying,
    config_folder_deleting,
    config_folder_drafts,
    config_folder_files,
)
from custom_components.spook.writing.config_folder import (
    MAX_NAME_BYTES,
    SET_ASIDE,
    ConfigFolder,
    FolderRefusedError,
    Reason,
    Why,
    database_rules,
    open_file,
    open_folder,
)
from custom_components.spook.writing.config_folder_copying import copy
from custom_components.spook.writing.config_folder_deleting import (
    Kept,
    Seen,
    delete,
    let_go,
    put_back,
)
from custom_components.spook.writing.config_folder_drafts import (
    finish_draft,
    start_draft,
)
from custom_components.spook.writing.config_folder_files import (
    MAX_FILE,
    list_folder,
    look,
    make_folder,
    marker_of_text,
    read_part,
    rename,
)
from custom_components.spook.writing.config_folder_search import search

from .config_folder_home import CLOSED_FILES, SIGN_IN, everything, names_in, write

if TYPE_CHECKING:
    from collections.abc import Callable

ONE_DAY = 24 * 60 * 60
OWN_RIGHTS = 0o750
FOLDER_RIGHTS = 0o755


def allowed() -> None:
    """Say yes, like the check of somebody who still has access."""


def hashed(text: str) -> str:
    """Return the hash of a text."""
    return sha256(text.encode()).hexdigest()


def do[ResultT](home: Path, job: Callable[..., ResultT], *args: Any) -> ResultT:
    """Do one thing in the folder, the way a request does."""
    with open_folder(home) as folder:
        return job(folder, *args)


def refused(home: Path, job: Callable[..., Any], *args: Any) -> Reason:
    """Return why something is not done, and see that nothing changed."""
    before = everything(home.parent)
    with pytest.raises(FolderRefusedError) as caught:
        do(home, job, *args)
    assert everything(home.parent) == before
    return caught.value.reason


class Marker(str):
    """What a listing said, where a text is what somebody saw otherwise."""

    __slots__ = ()


def save(
    folder: ConfigFolder,
    path: str,
    text: str,
    saw: str | Marker | None,
    check: Callable[[], None] = allowed,
) -> dict[str, Any]:
    """Write a file in one go, over the text or the marker somebody saw."""
    if saw is not None and not isinstance(saw, Marker):
        saw = marker_of_text(folder, path, hashed(saw))
    data = text.encode()
    draft = start_draft(folder, path, len(data))
    try:
        draft.add(0, data)
        return finish_draft(folder, draft, saw, check)
    finally:
        draft.drop()


def remove(
    folder: ConfigFolder,
    path: str,
    check: Callable[[], None] = allowed,
    *,
    recursive: bool = True,
) -> Kept | None:
    """Delete what is there now, the way VS Code does."""
    entry = look(folder, path)
    now = Seen(entry["folder"], entry.get("link", False), entry.get("marker"))
    return delete(folder, path, now, check, recursive=recursive)


def hash_now(folder: ConfigFolder, path: str) -> dict[str, Any]:
    """Look at a file, and ask for its hash."""
    return look(folder, path, digest=True)


def left_in(folder: Path) -> list[str]:
    """Return what is there under a name nobody sees."""
    return [name for name in names_in(folder) if name.startswith(".spook-")]


def listing(home: Path, path: str, marker: str | None = None) -> dict[str, Any]:
    """Return a listing, without how much there was to look at."""
    return do(home, list_folder, path, marker)[0]


def entries(home: Path, path: str = "") -> dict[str, dict[str, Any]]:
    """Return what a listing says, by name."""
    return {entry["name"]: entry for entry in listing(home, path)["entries"]}


def test_list(home: Path) -> None:
    """Everything is there, hidden and closed included, and closed says why."""
    listed = entries(home)
    assert not listed["configuration.yaml"].get("closed")
    assert listed[".hidden"]["size"] == len("light\n")
    assert listed["packages"]["folder"]
    assert listed[".storage"] == {
        "name": ".storage",
        "folder": True,
        "size": 0,
        "changed": 0,
        "closed": Why.SETTINGS,
    }
    assert listed["home-assistant_v2.db"]["closed"] == Why.DATABASE
    assert listed["backups"]["closed"] == Why.BACKUP
    assert listed["zigbee.db"]["closed"] == Why.KEYS
    assert "closed" not in listed["secrets.yaml"]


def test_list_closed(home: Path) -> None:
    """The names in a closed folder stay in there."""
    assert refused(home, list_folder, ".storage") is Reason.CLOSED
    assert refused(home, list_folder, ".storage/spook") is Reason.CLOSED
    assert refused(home, list_folder, "configuration.yaml") is Reason.NOT_A_FOLDER


def test_list_links(home: Path) -> None:
    """A link says what it leads to, or why Spook does not go there."""
    (home / "in").symlink_to("packages")
    (home / "out").symlink_to("../outside")
    (home / "nowhere").symlink_to("gone")
    (home / "storage").symlink_to(".storage")
    (home / "here").symlink_to(".")
    os.mkfifo(home / "pipe")
    os.link(home / "packages" / "kitchen.yaml", home / "twice.yaml")

    listed = entries(home)
    assert (listed["in"]["folder"], listed["in"]["link"]) == (True, True)
    assert listed["here"]["folder"]
    assert {
        name: listed[name]["closed"]
        for name in ("out", "nowhere", "storage", "pipe", "twice.yaml")
    } == {
        "out": Why.OUTSIDE,
        "nowhere": Why.BROKEN,
        "storage": Why.SETTINGS,
        "pipe": Why.SPECIAL,
        "twice.yaml": Why.SECOND_NAME,
    }


def test_list_strange_name(home: Path) -> None:
    """A name that is no text is shown, and cannot be asked for."""
    write(home / "new\nline", "x")
    listed = entries(home)
    assert listed["new?line"]["closed"] == Why.NAME


def test_list_marker(home: Path) -> None:
    """A folder that is as it was costs a short answer."""
    first = listing(home, "packages")
    again = listing(home, "packages", first["marker"])
    assert again == {"path": "packages", "marker": first["marker"]}

    write(home / "packages" / "kitchen.yaml", "light: [a]\n")
    changed = listing(home, "packages", first["marker"])
    assert changed["marker"] != first["marker"]
    assert changed["entries"][0]["size"] == len("light: [a]\n")


def test_list_a_lot(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A folder with more than anybody reads says that there is more."""
    monkeypatch.setattr(config_folder_files, "MAX_LISTED", 3)
    listed = listing(home, "")
    shown = [entry["name"] for entry in listed["entries"]]
    assert (shown, listed["cut"]) == (sorted(names_in(home))[:3], True)


def test_list_hides_drafts(home: Path) -> None:
    """What Spook is still writing is no file yet."""
    with open_folder(home) as folder:
        draft = start_draft(folder, "packages/new.yaml", 10)
        assert set(entries(home, "packages")) == {"kitchen.yaml"}
        draft.drop()
    assert names_in(home / "packages") == ["kitchen.yaml"]


def test_look(home: Path) -> None:
    """One path can be looked at, with its hash."""
    entry = do(home, hash_now, "secrets.yaml")
    assert entry["hash"] == hashed("wifi: hunter2\n")
    assert do(home, look, "")["folder"]
    assert do(home, look, ".storage")["closed"] == Why.SETTINGS
    assert "hash" not in do(home, hash_now, "zigbee.db")
    assert refused(home, look, "nowhere") is Reason.MISSING
    assert refused(home, look, ".storage/auth") is Reason.CLOSED


def test_read_parts(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A file comes in parts that belong together."""
    monkeypatch.setattr(config_folder_files, "CHUNK", 4)
    write(home / "long.txt", "abcdefghij")
    marker, size, part = do(home, read_part, "long.txt", 0, None)
    assert (size, part) == (10, b"abcd")
    assert do(home, read_part, "long.txt", 8, marker) == (marker, 10, b"ij")
    assert do(home, read_part, "long.txt", 10, marker)[2] == b""

    write(home / "long.txt", "ABCDEFGHIJ")
    assert refused(home, read_part, "long.txt", 4, marker) is Reason.CHANGED


@pytest.mark.parametrize(
    "name", ["home-assistant.log", "zigbee.log.12", "x.log.old", "x.log.fault"]
)
def test_read_growing_log(
    home: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """A log gets lines while it is read, and comes as it was at the start."""
    monkeypatch.setattr(config_folder_files, "CHUNK", 4)
    log = home / name
    write(log, "abcdefghij")
    marker, size, text = do(home, read_part, log.name, 0, None)
    while len(text) < size:
        with log.open("a", encoding="utf-8") as stream:
            stream.write("more")
        same, still, part = do(home, read_part, log.name, len(text), marker)
        assert (same, still) == (marker, size)
        text += part
    assert text == b"abcdefghij"


@pytest.mark.parametrize(
    ("name", "text"),
    [
        # Longer, and not a log.
        ("long.txt", "abcdefghijk"),
        ("sensor.log.yaml", "abcdefghijk"),
        ("home-assistant.log.old.txt", "abcdefghijk"),
        # Not longer: somebody wrote in it.
        ("home-assistant.log", "abcdEFGHIJ"),
        ("home-assistant.log", "abcd"),
        # Home Assistant started a new one, and that got longer.
        ("home-assistant.log", "ABCDEFGHIJKLMN"),
    ],
)
def test_read_not_the_same_log(
    home: Path, monkeypatch: pytest.MonkeyPatch, name: str, text: str
) -> None:
    """Two halves of two versions never become one file."""
    monkeypatch.setattr(config_folder_files, "CHUNK", 4)
    write(home / name, "abcdefghij")
    marker, *_ = do(home, read_part, name, 0, None)
    with (home / name).open("r+", encoding="utf-8") as stream:
        stream.write(text)
        stream.truncate()
    assert refused(home, read_part, name, 4, marker) is Reason.CHANGED


def test_read_log_with_a_line_in_between(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A line that comes in while the log is opened is no other log either."""

    def later(*args: Any, **kwargs: Any) -> int:
        """Write a line right before the file is opened."""
        for name in ("home-assistant.log", "long.txt"):
            with (home / name).open("a", encoding="utf-8") as stream:
                stream.write("more")
        return open_file(*args, **kwargs)

    write(home / "home-assistant.log", "abc")
    write(home / "long.txt", "abc")
    monkeypatch.setattr(config_folder_files, "open_file", later)
    assert do(home, read_part, "home-assistant.log", 0, None)[2] == b"abcmore"
    with pytest.raises(FolderRefusedError, match="changed"):
        do(home, read_part, "long.txt", 0, None)

    # The line that makes it too long can be that one.
    monkeypatch.setattr(config_folder_files, "MAX_FILE", 12)
    with pytest.raises(FolderRefusedError) as caught:
        do(home, read_part, "home-assistant.log", 0, None)
    assert caught.value.reason is Reason.TOO_LARGE


def test_read_replaced_log(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Another file under the name of the log is another log, whatever is in it."""
    monkeypatch.setattr(config_folder_files, "CHUNK", 4)
    log = home / "home-assistant.log"
    write(log, "abcdefghij")
    marker, *_ = do(home, read_part, log.name, 0, None)
    log.rename(home / "home-assistant.log.1")
    write(log, "abcdefghijklmn")
    assert refused(home, read_part, log.name, 4, marker) is Reason.CHANGED

    for made_up in ("", "x", "1.2.3.4", "1.z.3.4.5", marker[:-1]):
        assert refused(home, read_part, log.name, 4, made_up) is Reason.CHANGED


@pytest.mark.parametrize("path", CLOSED_FILES)
def test_closed_never_changes(home: Path, path: str) -> None:
    """Nothing closed is written, moved, copied, deleted or replaced."""
    folder = path.split("/", maxsplit=1)[0]
    for name in sorted({path, folder}):
        assert refused(home, save, name, "x", None) is Reason.CLOSED
        saw = SIGN_IN
        assert refused(home, save, name, "x", saw) is Reason.CLOSED
        there = Seen(folder=(home / name).is_dir())
        assert refused(home, delete, name, there, allowed) is Reason.CLOSED
        assert refused(home, rename, name, "mine", allowed) is Reason.CLOSED
        assert refused(home, copy, name, "mine", allowed) is Reason.CLOSED
        assert refused(home, make_folder, name, allowed) is Reason.CLOSED
        for job in (rename, copy):
            assert refused(home, job, ".hidden", name, allowed) is Reason.CLOSED

    if folder != path:
        new = f"{folder}/new"
        assert refused(home, save, new, "x", None) is Reason.CLOSED
        assert refused(home, make_folder, new, allowed) is Reason.CLOSED
        assert refused(home, rename, "www", new, allowed) is Reason.CLOSED


def test_closed_name_that_is_free(tmp_path: Path) -> None:
    """What is not there yet cannot be made by somebody else either."""
    home = tmp_path / "config"
    write(home / "auth", "{}")
    for name in (".storage", ".Storage", ".sto\u200brage", "home-assistant_v2.db"):
        assert refused(home, make_folder, name, allowed) is Reason.CLOSED
        assert refused(home, rename, "auth", name, allowed) is Reason.CLOSED
        assert refused(home, save, name, "x", None) is Reason.CLOSED


@pytest.mark.parametrize("job", [rename, copy])
def test_folder_above_closed(home: Path, job: Callable[..., None]) -> None:
    """A folder with the database in it stays where it is."""
    write(home / "data" / "deep" / "house.db", SIGN_IN)
    write(home / "data" / "mine.yaml", "x")
    path = str(home / "data" / "deep" / "house.db")
    rules = database_rules(home, path, Why.DATABASE)
    before = everything(home)

    for name in ("data", "data/deep"):
        for change in (
            lambda folder, name=name: job(folder, name, "moved", allowed),
            lambda folder, name=name: remove(folder, name),
        ):
            with (
                pytest.raises(FolderRefusedError) as caught,
                open_folder(home, rules) as folder,
            ):
                change(folder)
            assert caught.value.reason is Reason.HOLDS_CLOSED
    assert everything(home) == before


def test_folder_above_linked_storage(home: Path) -> None:
    """Storage kept in another folder keeps that folder in its place too."""
    (home / "kept").mkdir()
    (home / ".storage").rename(home / "kept" / "ha")
    (home / ".storage").symlink_to("kept/ha")
    assert refused(home, remove, "kept") is Reason.HOLDS_CLOSED
    assert refused(home, rename, "kept", "x", allowed) is Reason.HOLDS_CLOSED
    assert refused(home, copy, "kept", "x", allowed) is Reason.HOLDS_CLOSED


@pytest.mark.parametrize("path", ["", ".", ".."])
def test_the_folder_itself(home: Path, path: str) -> None:
    """The configuration folder is not something to move or delete."""
    assert refused(home, remove, path)
    assert refused(home, rename, path, "x", allowed)
    assert refused(home, copy, path, "x", allowed)


def test_through_a_link_out(home: Path) -> None:
    """Nothing is written outside the folder, also not through a link."""
    (home / "out").symlink_to("../outside")
    (home / "file").symlink_to("../outside/passwords")
    saw = SIGN_IN
    assert refused(home, save, "out/new", "x", None) is Reason.CLOSED
    assert refused(home, save, "out/passwords", "x", saw) is Reason.CLOSED
    assert refused(home, save, "file", "x", saw) is Reason.CLOSED
    assert refused(home, make_folder, "out/new", allowed) is Reason.CLOSED
    assert refused(home, remove, "out/passwords") is Reason.CLOSED
    assert refused(home, rename, "out/passwords", "x", allowed) is Reason.CLOSED
    assert refused(home, rename, ".hidden", "out/x", allowed) is Reason.CLOSED
    assert refused(home, copy, "out/passwords", "x", allowed) is Reason.CLOSED
    assert refused(home, copy, ".hidden", "out/x", allowed) is Reason.CLOSED


def test_link_itself(home: Path) -> None:
    """Deleting or renaming a link is about the link, not what it leads to."""
    (home / "out").symlink_to("../outside")
    (home / "storage").symlink_to(".storage")
    do(home, rename, "out", "elsewhere", allowed)
    do(home, remove, "elsewhere")
    do(home, remove, "storage")
    assert (home.parent / "outside" / "passwords").read_text("utf-8") == SIGN_IN
    assert (home / ".storage" / "auth").read_text("utf-8") == SIGN_IN
    assert not (home / "elsewhere").is_symlink()


def test_delete_never_follows(home: Path) -> None:
    """A folder with links in it takes the links, and nothing they lead to."""
    (home / "packages" / "out").symlink_to("../../outside")
    (home / "packages" / "storage").symlink_to("../.storage")
    do(home, remove, "packages")
    assert not (home / "packages").exists()
    assert (home.parent / "outside" / "passwords").read_text("utf-8") == SIGN_IN
    assert (home / ".storage" / "auth").read_text("utf-8") == SIGN_IN


def test_write_through_a_link_inside(home: Path) -> None:
    """A link in the folder stays one, and what it leads to is written."""
    (home / "kitchen.yaml").symlink_to("packages/kitchen.yaml")
    saw = "light: []\n"
    do(home, save, "kitchen.yaml", "light: [a]\n", saw)
    assert (home / "kitchen.yaml").is_symlink()
    kitchen = home / "packages" / "kitchen.yaml"
    assert kitchen.read_text("utf-8") == "light: [a]\n"


def test_second_name(home: Path) -> None:
    """A second name of a sign-in is not read, written or copied."""
    os.link(home / ".storage" / "spook" / "deeper" / "still", home / "mine.yaml")
    saw = SIGN_IN
    assert refused(home, save, "mine.yaml", "x", saw) is Reason.CLOSED
    assert refused(home, copy, "mine.yaml", "x", allowed) is Reason.CLOSED
    os.link(home / ".storage" / "spook" / "deeper" / "still", home / "www" / "x")
    assert refused(home, copy, "www", "x", allowed) is Reason.CLOSED


def test_save(home: Path) -> None:
    """A save replaces what somebody saw, and keeps who may do what with it."""
    script = home / "run.sh"
    write(script, "echo 1")
    script.chmod(OWN_RIGHTS)
    result = do(home, save, "run.sh", "echo 2", "echo 1")
    assert script.read_text("utf-8") == "echo 2"
    assert script.stat().st_mode & 0o7777 == OWN_RIGHTS
    assert result["hash"] == hashed("echo 2")
    assert result["marker"] == entries(home)["run.sh"]["marker"]

    # What the save said is what the next one can go on with.
    do(home, save, "run.sh", "echo 3", Marker(result["marker"]))
    assert script.read_text("utf-8") == "echo 3"


def test_save_new(home: Path) -> None:
    """A new file gets the rights Home Assistant gives its own."""
    do(home, save, "packages/new.yaml", "x", None)
    new = home / "packages" / "new.yaml"
    assert (new.read_text("utf-8"), new.stat().st_mode & 0o777) == ("x", 0o644)
    assert names_in(home / "packages") == ["kitchen.yaml", "new.yaml"]


def test_save_over_something_else(home: Path) -> None:
    """What changed, came or went in the meantime is never written over."""
    marker = entries(home, "packages")["kitchen.yaml"]["marker"]
    write(home / "packages" / "kitchen.yaml", "light: 1\n\n")
    path = "packages/kitchen.yaml"
    assert refused(home, save, path, "x", None) is Reason.EXISTS
    old = "light: []\n"
    assert refused(home, save, path, "x", old) is Reason.CHANGED
    assert refused(home, save, path, "x", Marker(marker)) is Reason.CHANGED
    assert refused(home, save, "gone.yaml", "x", old) is Reason.GONE
    assert refused(home, save, "packages", "x", old) is Reason.NOT_A_FILE


def test_changed_while_writing(home: Path) -> None:
    """Also when it happens at the last moment."""
    path = home / "packages" / "kitchen.yaml"

    def change() -> None:
        """Save the file elsewhere, after the first look."""
        path.write_text("light: 2\n", encoding="utf-8")

    saw = "light: []\n"
    with pytest.raises(FolderRefusedError) as caught:
        do(home, save, "packages/kitchen.yaml", "x", saw, change)
    assert caught.value.reason is Reason.CHANGED
    assert path.read_text("utf-8") == "light: 2\n"
    assert names_in(home / "packages") == ["kitchen.yaml"]


def test_made_while_writing(home: Path) -> None:
    """A new file does not take the place of one that just came."""
    path = home / "new.yaml"

    def make() -> None:
        """Make the file elsewhere, after the first look."""
        path.write_text("theirs", encoding="utf-8")

    with pytest.raises(FolderRefusedError) as caught:
        do(home, save, "new.yaml", "mine", None, make)
    assert caught.value.reason is Reason.EXISTS
    assert path.read_text("utf-8") == "theirs"


def test_without_second_names(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A disk without second names still never loses a file."""

    def link(*_: Any, **__: Any) -> None:
        """Refuse, like a network share."""
        raise PermissionError

    monkeypatch.setattr(os, "link", link)
    do(home, save, "new.yaml", "mine", None)
    assert (home / "new.yaml").read_text("utf-8") == "mine"
    do(home, rename, "new.yaml", "newer.yaml", allowed)
    assert (home / "newer.yaml").read_text("utf-8") == "mine"
    assert not (home / "new.yaml").exists()

    def make() -> None:
        """Make the file elsewhere, after the first look."""
        write(home / "theirs.yaml", "theirs")

    with pytest.raises(FolderRefusedError) as caught:
        do(home, rename, "newer.yaml", "theirs.yaml", make)
    assert caught.value.reason is Reason.EXISTS
    assert (home / "theirs.yaml").read_text("utf-8") == "theirs"
    assert (home / "newer.yaml").read_text("utf-8") == "mine"


@pytest.mark.parametrize("job", ["write", "delete", "rename", "copy", "make"])
def test_access_taken_back(home: Path, job: str) -> None:
    """Somebody who loses access while it runs changes nothing."""

    def check() -> None:
        """Say no, right before it would happen."""
        raise Unauthorized

    saw = "light: []\n"
    path = "packages/kitchen.yaml"
    jobs: dict[str, tuple[Any, ...]] = {
        "write": (save, path, "x", saw, check),
        "delete": (remove, "packages", check),
        "rename": (rename, "packages", "moved", check),
        "copy": (copy, "packages", "copied", check),
        "make": (make_folder, "new", check),
    }
    before = everything(home.parent)
    with pytest.raises(Unauthorized):
        do(home, *jobs[job])
    assert everything(home.parent) == before


def test_disk_error_while_writing(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A write that stops halfway leaves the file and no crumbs."""
    monkeypatch.setattr(os, "write", full)
    saw = "light: []\n"
    path = "packages/kitchen.yaml"
    assert refused(home, save, path, "x", saw) is Reason.NO_SPACE


@pytest.mark.parametrize("offset", [0, 1, 3])
def test_parts_in_order(home: Path, offset: int) -> None:
    """A part that is not the next one is not written."""
    with open_folder(home) as folder:
        draft = start_draft(folder, "new.txt", 4)
        draft.add(0, b"ab")
        with pytest.raises(FolderRefusedError):
            draft.add(offset, b"cd")
        with pytest.raises(FolderRefusedError):
            draft.add(2, b"cde")
        with pytest.raises(FolderRefusedError):
            finish_draft(folder, draft, None, allowed)
    assert not (home / "new.txt").exists()
    assert not any(name.startswith(".spook") for name in names_in(home))


def test_after_the_end(home: Path) -> None:
    """Nothing is added to an upload that ended."""
    with open_folder(home) as folder:
        draft = start_draft(folder, "new.txt", 1)
        draft.drop()
        draft.drop()
        with pytest.raises(FolderRefusedError) as caught:
            draft.add(0, b"a")
        assert caught.value.reason is Reason.GONE
        with pytest.raises(FolderRefusedError):
            finish_draft(folder, draft, None, allowed)


def test_folder_moved_while_writing(home: Path) -> None:
    """A file does not end up in another folder than it was for."""
    with open_folder(home) as folder:
        draft = start_draft(folder, "packages/new.txt", 1)
        draft.add(0, b"a")
        (home / "packages").rename(home / "moved")
        (home / "packages").mkdir()
        with pytest.raises(FolderRefusedError) as caught:
            finish_draft(folder, draft, None, allowed)
    assert caught.value.reason is Reason.CHANGED
    assert names_in(home / "packages") == []
    assert names_in(home / "moved") == ["kitchen.yaml"]


@pytest.mark.parametrize("over", [True, False], ids=["over a file", "a new file"])
def test_link_moved_while_writing(home: Path, *, over: bool) -> None:
    """A file does not end up where a link led when it started."""
    for name in ("first", "second"):
        (home / name).mkdir()
        if over:
            write(home / name / "file.txt", name)
    link = home / "link"
    path = "link/file.txt"
    link.symlink_to("first")
    before = everything(home)

    with open_folder(home) as folder:
        seen = look(folder, path)["marker"] if over else None
        draft = start_draft(folder, path, 3)
        draft.add(0, b"new")
        link.unlink()
        link.symlink_to("second")
        with pytest.raises(FolderRefusedError) as caught:
            finish_draft(folder, draft, seen, allowed)

        assert caught.value.reason is Reason.CHANGED
        link.unlink()
        link.symlink_to("first")
        assert everything(home) == before

        # The same way there and back is no change.
        draft = start_draft(folder, path, 3)
        draft.add(0, b"new")
        finish_draft(folder, draft, seen, allowed)

    assert (home / "first" / "file.txt").read_text("utf-8") == "new"


def test_linked_file_moved_while_writing(home: Path) -> None:
    """Nor over the file a link was about when it started."""
    write(home / "first.txt", "first")
    write(home / "second.txt", "second")
    link = home / "link.txt"
    link.symlink_to("first.txt")

    with open_folder(home) as folder:
        seen = look(folder, "link.txt")["marker"]
        draft = start_draft(folder, "link.txt", 3)
        draft.add(0, b"new")
        link.unlink()
        link.symlink_to("second.txt")
        with pytest.raises(FolderRefusedError) as caught:
            finish_draft(folder, draft, seen, allowed)

    assert caught.value.reason is Reason.CHANGED
    assert (home / "first.txt").read_text("utf-8") == "first"
    assert (home / "second.txt").read_text("utf-8") == "second"
    assert left_in(home) == []


def test_limits(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A file that is too large, or a disk that would be full, is refused."""
    with open_folder(home) as folder, pytest.raises(FolderRefusedError) as caught:
        start_draft(folder, "new.txt", MAX_FILE + 1)
    assert caught.value.reason is Reason.TOO_LARGE

    free = os.statvfs(home)
    available = free.f_bavail * free.f_frsize
    monkeypatch.setattr(config_folder_drafts, "KEEP_FREE", available)
    with open_folder(home) as folder, pytest.raises(FolderRefusedError) as caught:
        start_draft(folder, "new.txt", 2 * 1024 * 1024)
    assert caught.value.reason is Reason.NO_SPACE

    # A small change still fits: it can be the one that makes room.
    do(home, save, "new.txt", "x", None)
    monkeypatch.setattr(config_folder_drafts, "KEEP_FREE_FOR_SMALL", 2 * available)
    assert refused(home, save, "newer.txt", "x", None) is Reason.NO_SPACE
    assert refused(home, copy, "new.txt", "copy", allowed) is Reason.NO_SPACE


def test_hash_limit(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A file that is too large to read is not read for its hash either."""
    monkeypatch.setattr(config_folder_files, "MAX_FILE", 3)
    assert refused(home, hash_now, "www/floor.svg") is Reason.TOO_LARGE
    assert refused(home, save, "www/floor.svg", "x", "<svg/>") is Reason.TOO_LARGE


def test_copy_limits(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A copy has an end as well."""
    for number in range(5):
        write(home / "many" / str(number), "x")
    monkeypatch.setattr(config_folder_copying, "MAX_COPIED", 3)
    assert refused(home, copy, "many", "more", allowed) is Reason.TOO_LARGE

    # Folders with nothing in them count too: each one is made.
    for number in range(4):
        (home / "folders" / str(number)).mkdir(parents=True)
    assert refused(home, copy, "folders", "more", allowed) is Reason.TOO_LARGE
    (home / "folders" / "3").rmdir()
    do(home, copy, "folders", "more", allowed)
    assert names_in(home / "more") == ["0", "1", "2"]

    monkeypatch.setattr(config_folder_copying, "MAX_FILE", 0)
    assert refused(home, copy, "many/1", "one", allowed) is Reason.TOO_LARGE


def test_left_behind(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """What an earlier write left goes with a later one, once it is old.

    A file that was there before never does. It has nowhere else to come from.
    """
    kept = home / "packages" / "hall.yaml.old-33333333"
    write(kept, "x")
    old = home / "packages" / f".spook-{'0' * 32}.tmp"
    young = home / "packages" / f".spook-{'1' * 32}.tmp"
    folder = home / "packages" / f".spook-{'2' * 32}.tmp"
    write(old, "x")
    write(young, "x")
    write(folder / "x", "x")
    before = time.time() - 2 * ONE_DAY
    for path in (old, folder, kept):
        os.utime(path, (before, before))

    # A file that was deleted a moment ago can have an old time too.
    do(home, save, "packages/new.yaml", "x", None)
    assert all(path.exists() for path in (old, young, folder))

    now = time.time() + 2 * ONE_DAY
    monkeypatch.setattr(config_folder_deleting.time, "time", lambda: now)
    os.utime(young, (now, now))
    do(home, save, "packages/newer.yaml", "x", None)
    assert (old.exists(), young.exists(), folder.exists()) == (False, True, False)
    assert kept.exists()


def test_rename(home: Path) -> None:
    """Files and folders move, and never over something."""
    do(home, rename, "packages/kitchen.yaml", "www/kitchen.yaml", allowed)
    do(home, rename, "www", "local", allowed)
    kitchen = home / "local" / "kitchen.yaml"
    assert kitchen.read_text("utf-8") == "light: []\n"
    assert kitchen.stat().st_nlink == 1

    assert refused(home, rename, "local", "packages", allowed) is Reason.EXISTS
    taken = "configuration.yaml"
    assert refused(home, rename, ".hidden", taken, allowed) is Reason.EXISTS
    assert refused(home, rename, "nowhere", "x", allowed) is Reason.MISSING
    assert refused(home, rename, ".hidden", "no/where", allowed) is Reason.MISSING
    inside = "custom_components/mine/deeper"
    assert (
        refused(home, rename, "custom_components", inside, allowed)
        is Reason.INSIDE_ITSELF
    )


def test_rename_case(home: Path) -> None:
    """Another case of the same name works, on every disk."""
    do(home, rename, "packages/kitchen.yaml", "packages/Kitchen.yaml", allowed)
    assert names_in(home / "packages") == ["Kitchen.yaml"]
    do(home, rename, "packages", "Packages", allowed)
    assert "Packages" in names_in(home)


def test_delete(home: Path) -> None:
    """A folder goes with everything in it, and a file only as it was seen."""
    do(home, remove, "custom_components")
    assert not (home / "custom_components").exists()
    assert not left_in(home)

    old = Seen(folder=False, marker=entries(home)[".hidden"]["marker"])
    write(home / ".hidden", "changed")
    assert refused(home, delete, ".hidden", old, allowed) is Reason.CHANGED
    unknown = Seen(folder=False)
    assert refused(home, delete, ".hidden", unknown, allowed) is Reason.CHANGED
    do(home, remove, ".hidden")
    assert not (home / ".hidden").exists()
    assert refused(home, delete, ".hidden", old, allowed) is Reason.MISSING


@pytest.mark.parametrize("now", ["folder", "link", "file"])
def test_delete_something_else(home: Path, now: str) -> None:
    """Yes to one thing is no yes to what took its place."""
    path = home / "www" / "thing"
    if now == "folder":
        write(path, "a file")
    else:
        path.mkdir()
    entry = entries(home, "www")["thing"]
    saw = Seen(entry["folder"], marker=entry.get("marker"))

    if now == "folder":
        path.unlink()
        write(path / "years" / "of.work", "x")
    elif now == "link":
        path.rmdir()
        path.symlink_to("../packages")
    else:
        path.rmdir()
        write(path, "x")

    for recursive in (True, False):
        with (
            pytest.raises(FolderRefusedError) as caught,
            open_folder(home) as folder,
        ):
            delete(folder, "www/thing", saw, allowed, recursive=recursive)
        assert caught.value.reason is Reason.CHANGED
        assert path.exists()
    if now == "folder":
        assert (path / "years" / "of.work").read_text("utf-8") == "x"


@pytest.mark.parametrize("what", ["packages", "link"])
def test_delete_another_folder(home: Path, what: str) -> None:
    """Yes to a folder is no yes to another one that has its name now."""
    (home / "link").symlink_to("packages")
    entry = entries(home)[what]
    saw = Seen(entry["folder"], entry.get("link", False), entry["marker"])
    # What the disk calls it is not for others to know.
    info = (home / "packages").stat()
    assert str(info.st_ino) not in entry["marker"]
    assert f"{info.st_ino:x}" not in entry["marker"]

    (home / "packages").rename(home / "archived")
    write(home / "packages" / "new.yaml", "x")
    for recursive in (True, False):
        with (
            pytest.raises(FolderRefusedError) as caught,
            open_folder(home) as folder,
        ):
            delete(folder, what, saw, allowed, recursive=recursive)
        assert caught.value.reason is Reason.CHANGED
    assert (home / "packages" / "new.yaml").exists()
    assert (home / what).exists()


def test_delete_another_folder_at_the_last_moment(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing is cleared when another program swaps the folder that late."""
    move = os.rename

    def swapped(*args: Any, **kwargs: Any) -> None:
        """Put another folder there right before it goes."""
        monkeypatch.setattr(os, "rename", move)
        (home / "packages").rename(home / "archived")
        write(home / "packages" / "new.yaml", "x")
        move(*args, **kwargs)

    monkeypatch.setattr(os, "rename", swapped)
    with pytest.raises(FolderRefusedError) as caught:
        do(home, remove, "packages")
    assert caught.value.reason is Reason.CHANGED
    assert names_in(home / "packages") == ["new.yaml"]
    assert names_in(home / "archived") == ["kitchen.yaml"]


@pytest.mark.parametrize("taken", [False, True])
def test_delete_a_folder_nobody_can_check(
    home: Path, monkeypatch: pytest.MonkeyPatch, *, taken: bool
) -> None:
    """When the disk does not say which folder it was, it was another one."""
    before = len(list(Path("/dev/fd").iterdir()))
    hidden = set(SET_ASIDE)
    stat = os.stat

    def failing(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        """Fail once, right after the folder got its other name."""
        if not str(path).startswith(".spook-"):
            return stat(path, *args, **kwargs)
        monkeypatch.setattr(os, "stat", stat)
        if taken:
            write(home / "packages", "of another person")
        raise OSError(errno.EIO, "Input/output error")

    monkeypatch.setattr(os, "stat", failing)
    with pytest.raises(FolderRefusedError):
        do(home, remove, "packages")
    assert os.stat is stat
    assert len(list(Path("/dev/fd").iterdir())) == before
    assert hidden == SET_ASIDE

    if taken:
        assert (home / "packages").read_text("utf-8") == "of another person"
        return
    # Not a day later either.
    later = time.time() + 2 * ONE_DAY
    monkeypatch.setattr(time, "time", lambda: later)
    do(home, save, "new.yaml", "x", None)
    assert names_in(home / "packages") == ["kitchen.yaml"]


def test_delete_a_folder_that_got_a_file(home: Path) -> None:
    """A folder stays the same one, whatever comes or goes in it."""
    entry = entries(home)["packages"]
    write(home / "packages" / "late.yaml", "x")
    (home / "packages" / "kitchen.yaml").unlink()
    (home / "packages").chmod(OWN_RIGHTS)
    with open_folder(home) as folder:
        saw = Seen(folder=True, marker=entry["marker"])
        delete(folder, "packages", saw, allowed, recursive=True)
    assert not (home / "packages").exists()


def test_deleted_before_a_crash(home: Path) -> None:
    """A deleted file that a crash left is one that everybody sees and can use."""
    kept = do(home, remove, "packages/kitchen.yaml")
    left = f"packages/{kept.temporary}"
    assert not entries(home, "packages")
    assert refused(home, look, left) is Reason.NAME
    assert not do(home, search, "light: []", ())["matches"]

    # Home Assistant starts again, and holds on to nothing.
    os.close(kept.folder)
    SET_ASIDE.clear()
    assert kept.temporary.startswith("kitchen.yaml.old-")
    assert set(entries(home, "packages")) == {kept.temporary}
    assert do(home, read_part, left, 0, None)[2] == b"light: []\n"
    [match] = do(home, search, "light: []", ())["matches"]
    assert match["path"] == left
    only_when_empty = partial(remove, recursive=False)
    assert refused(home, only_when_empty, "packages") is Reason.NOT_EMPTY

    do(home, copy, left, "packages/again.yaml", allowed)
    do(home, rename, left, "packages/kitchen.yaml", allowed)
    do(home, remove, "packages/kitchen.yaml").close()
    assert (home / "packages" / "again.yaml").read_text("utf-8") == "light: []\n"


def test_delete_a_link_that_became_a_folder(home: Path) -> None:
    """Deleting a link to a folder takes a link, and not the folder now there."""
    (home / "photos").symlink_to("www")
    entry = entries(home)["photos"]
    (home / "photos").unlink()
    write(home / "photos" / "one.jpg", "x")
    saw = Seen(entry["folder"], entry["link"])
    with open_folder(home) as folder, pytest.raises(FolderRefusedError) as caught:
        delete(folder, "photos", saw, allowed, recursive=True)
    assert caught.value.reason is Reason.CHANGED
    assert (home / "photos" / "one.jpg").exists()


def test_delete_only_when_empty(home: Path) -> None:
    """Without a yes to what is in it, a folder only goes when it is empty."""

    def empty(folder: ConfigFolder, check: Callable[[], None] = allowed) -> None:
        """Delete it the careful way."""
        remove(folder, "new", check, recursive=False)

    write(home / "new" / "file", "x")
    assert refused(home, empty) is Reason.NOT_EMPTY

    # The file that was just deleted is still there for its replacement.
    kept = do(home, remove, "new/file")
    assert refused(home, empty) is Reason.BUSY
    do(home, let_go, kept)
    kept.close()

    # Something can come in it at the last moment.
    with pytest.raises(FolderRefusedError) as caught:
        do(home, empty, lambda: write(home / "new" / "late", "x"))
    assert caught.value.reason is Reason.NOT_EMPTY
    assert (home / "new" / "late").exists()

    (home / "new" / "late").unlink()
    do(home, empty)
    assert not (home / "new").exists()


def test_delete_halfway(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A folder is gone at once. What is left of it never comes back as half."""
    write(home / "packages" / "deeper" / "one.yaml", "x")
    rmdir = os.rmdir

    def refuse(*_: Any, **__: Any) -> None:
        """Refuse, like a disk that has enough of it."""
        raise PermissionError

    monkeypatch.setattr(os, "rmdir", refuse)
    gone = do(home, remove, "packages")
    assert not (home / "packages").exists()
    assert left_in(home) == [gone.temporary]
    assert "packages" not in entries(home)

    # Clearing it is a job of its own, that works another time.
    monkeypatch.setattr(os, "rmdir", rmdir)
    do(home, let_go, gone)
    gone.close()
    assert not left_in(home)


@pytest.mark.skipif(os.geteuid() == 0, reason="Nothing is closed to root")
def test_delete_without_permission(home: Path) -> None:
    """A folder of somebody else in it is a no before anything goes."""
    write(home / "packages" / "a" / "one.yaml", "x")
    write(home / "packages" / "theirs" / "two.yaml", "x")
    (home / "packages" / "theirs").chmod(0o500)
    try:
        assert refused(home, remove, "packages") is Reason.DENIED
    finally:
        (home / "packages" / "theirs").chmod(0o700)


def test_put_back(home: Path) -> None:
    """A deleted file comes back where its folder is now."""
    kept = do(home, remove, "packages/kitchen.yaml")
    do(home, rename, "packages", "www/moved", allowed)
    put_back(kept)
    kept.close()
    assert names_in(home / "www" / "moved") == ["kitchen.yaml"]
    kitchen = home / "www" / "moved" / "kitchen.yaml"
    assert kitchen.read_text("utf-8") == "light: []\n"


def test_put_back_when_the_name_is_taken(home: Path) -> None:
    """A deleted file only goes when the one that replaces it has its name."""
    kept = do(home, remove, "packages/kitchen.yaml")
    write(home / "packages" / "kitchen.yaml", "other: []\n")
    with pytest.raises(FileExistsError):
        put_back(kept)
    kept.close()
    assert set(entries(home, "packages")) == {"kitchen.yaml", kept.temporary}
    assert (home / "packages" / kept.temporary).read_text("utf-8") == "light: []\n"


def full(*_: Any, **__: Any) -> int:
    """Say that the disk is full."""
    raise OSError(errno.ENOSPC, "No space left on device")


@pytest.mark.parametrize("name", ["kitchen.yaml", "é" * 125 + ".yaml"])
def test_put_back_without_room(
    home: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """A full disk is no reason to lose a file: it stays next to its place."""
    write(home / "new" / name, "mine")
    kept = do(home, remove, f"new/{name}")
    with monkeypatch.context() as patched:
        patched.setattr(os, "link", full)
        patched.setattr(os, "open", full)
        with pytest.raises(OSError, match="No space"):
            put_back(kept)
    assert not entries(home, "new")
    kept.close()
    assert set(entries(home, "new")) == {kept.temporary}

    [back] = (home / "new").iterdir()
    assert re.fullmatch(r".+\.old-[0-9a-f]{8}", back.name)
    assert name.startswith(back.name[:-13])
    assert len(back.name.encode()) <= MAX_NAME_BYTES
    assert back.read_text("utf-8") == "mine"


def test_put_back_not_at_all(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """What cannot get its name back stays, however old it is."""
    kept = do(home, remove, "packages/kitchen.yaml")
    with monkeypatch.context() as patched:
        for name in ("link", "open"):
            patched.setattr(os, name, full)
        with pytest.raises(OSError, match="No space"):
            put_back(kept)

    later = time.time() + 30 * ONE_DAY
    monkeypatch.setattr(config_folder_deleting.time, "time", lambda: later)
    do(home, save, "packages/new.yaml", "x", None)
    assert names_in(home / "packages") == [kept.temporary, "new.yaml"]
    put_back(kept)
    kept.close()
    assert names_in(home / "packages") == ["kitchen.yaml", "new.yaml"]


def test_replace_keeps_rights(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The new file has the rights and the owner of the one it replaces."""
    write(home / "run.sh", "echo 1")
    (home / "run.sh").chmod(OWN_RIGHTS)
    kept = do(home, remove, "run.sh")
    info = list(kept.info)
    info[4], info[5] = 1234, 5678
    kept = replace(kept, info=os.stat_result(info))
    owners = []
    monkeypatch.setattr(os, "fchown", lambda _, *owner: owners.append(owner))

    with open_folder(home) as folder:
        draft = start_draft(folder, "run.sh", 6)
        draft.add(0, b"echo 2")
        finish_draft(folder, draft, None, allowed, kept)
        let_go(folder, kept)
    kept.close()
    assert (home / "run.sh").read_text("utf-8") == "echo 2"
    assert (home / "run.sh").stat().st_mode & 0o7777 == OWN_RIGHTS
    assert owners == [(1234, 5678)]


def test_another_disk(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A share somebody mounted in the folder does not go with the folder."""
    write(home / "media" / "photos" / "one.jpg", "x")
    photos = (home / "media" / "photos").stat().st_ino
    real_stat, real_fstat = os.stat, os.fstat

    def elsewhere(info: os.stat_result) -> Any:
        """Say that the photos are on another disk."""
        if info.st_ino != photos:
            return info
        fields = {name: getattr(info, name) for name in dir(info) if name[:3] == "st_"}
        return SimpleNamespace(**{**fields, "st_dev": info.st_dev + 1})

    monkeypatch.setattr(os, "stat", lambda *a, **k: elsewhere(real_stat(*a, **k)))
    monkeypatch.setattr(os, "fstat", lambda fd: elsewhere(real_fstat(fd)))
    for name in ("media", "media/photos"):
        with pytest.raises(FolderRefusedError) as caught:
            do(home, remove, name)
        assert caught.value.reason is Reason.OTHER_DISK
    assert (home / "media" / "photos" / "one.jpg").exists()


def test_copy(home: Path) -> None:
    """A copy is whole, with its links and rights, and never over something."""
    (home / "custom_components" / "mine" / "run.sh").touch(OWN_RIGHTS)
    (home / "custom_components" / "mine" / "link").symlink_to("run.sh")
    do(home, copy, "custom_components/mine", "custom_components/yours", allowed)
    mine = everything(home / "custom_components" / "mine")
    assert everything(home / "custom_components" / "yours") == mine
    yours = home / "custom_components" / "yours"
    assert (yours / "run.sh").stat().st_mode & 0o777 == OWN_RIGHTS
    assert str((yours / "link").readlink()) == "run.sh"

    do(home, copy, "secrets.yaml", "packages/secrets.yaml", allowed)
    copied = home / "packages" / "secrets.yaml"
    assert copied.read_text("utf-8") == "wifi: hunter2\n"
    assert (home / "secrets.yaml").stat().st_nlink == 1

    assert refused(home, copy, "www", "packages", allowed) is Reason.EXISTS
    assert refused(home, copy, "www", "www/www", allowed) is Reason.INSIDE_ITSELF


@pytest.mark.parametrize("what", ["more files", "more text"])
def test_copy_that_grows(home: Path, what: str) -> None:
    """What somebody adds while it copies does not get past the limits."""
    write(home / "many" / "one", "x")

    def check() -> None:
        """Add to it once it was judged."""
        if what == "more files":
            (home / "many" / "two").mkdir(exist_ok=True)
        else:
            write(home / "many" / "one", "xx")

    with pytest.raises(FolderRefusedError) as caught:
        do(home, copy, "many", "more", check)
    assert caught.value.reason is Reason.CHANGED
    assert not (home / "more").exists()
    assert not left_in(home)


def test_copy_without_end(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A file that keeps growing while it is copied does not fill the disk."""
    parts = iter([b"x"] * 100)
    monkeypatch.setattr(os, "read", lambda *_: next(parts, b""))
    assert refused(home, copy, "www/floor.svg", "copy", allowed) is Reason.CHANGED
    assert len(list(parts)) == 100 - len("<svg/>") - 1


def test_copy_halfway(home: Path) -> None:
    """A copy that stops halfway was never there."""
    allowed_times = iter(range(3))

    def check() -> None:
        """Take access back while it copies."""
        if next(allowed_times, None) is None:
            raise Unauthorized

    before = everything(home.parent)
    with pytest.raises(Unauthorized):
        do(home, copy, "custom_components", "copy", check)
    assert everything(home.parent) == before


def test_make_folder(home: Path) -> None:
    """A folder is made once, in a folder that is there."""
    do(home, make_folder, "packages/new", allowed)
    assert (home / "packages" / "new").stat().st_mode & 0o777 == FOLDER_RIGHTS
    assert refused(home, make_folder, "packages", allowed) is Reason.EXISTS
    assert refused(home, make_folder, "no/where", allowed) is Reason.MISSING

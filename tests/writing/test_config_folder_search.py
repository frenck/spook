"""Tests for finding text in the configuration folder."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from custom_components.spook.writing import config_folder_search
from custom_components.spook.writing.config_folder import open_folder
from custom_components.spook.writing.config_folder_search import search

from .config_folder_home import SIGN_IN, write

if TYPE_CHECKING:
    from pathlib import Path

    import pytest


def find(home: Path, query: str, *skip: str) -> dict[str, Any]:
    """Search the way a request does."""
    with open_folder(home) as folder:
        return search(folder, query, skip)


def paths(home: Path, query: str, *skip: str) -> list[str]:
    """Return the files with this text."""
    return [match["path"] for match in find(home, query, *skip)["matches"]]


def test_search(home: Path) -> None:
    """Text is found in capitals or not, and never in what is no text."""
    assert paths(home, "LIGHT") == [".hidden", "packages/kitchen.yaml"]
    assert paths(home, "hunter2") == ["secrets.yaml"]
    assert find(home, "nothing at all") == {"matches": [], "cut": False, "unread": 0}


def test_closed(home: Path) -> None:
    """What is closed is not found, also not through a link."""
    (home / "storage").symlink_to(".storage")
    (home / "out").symlink_to("../outside")
    (home / "auth.json").symlink_to(".storage/auth")
    assert find(home, SIGN_IN) == {"matches": [], "cut": False, "unread": 0}


def test_skip(home: Path) -> None:
    """Folders of others can be left out, right in the folder only."""
    write(home / "packages" / "www" / "x.yaml", "svg")
    assert paths(home, "svg") == ["packages/www/x.yaml", "www/floor.svg"]
    assert paths(home, "svg", "www", "custom_components") == ["packages/www/x.yaml"]
    assert paths(home, "DOMAIN", "custom_components") == []


def test_where(home: Path) -> None:
    """A match says where it is, the way an editor counts."""
    write(home / "a.yaml", "\ufeffone\r\n😀 a.*b\u2028 A.*B\rlast " + "x" * 200)
    matches = find(home, "a.*b")["matches"]
    assert [(m["line"], m["start"], m["end"]) for m in matches] == [
        (1, 3, 7),
        (1, 9, 13),
    ]
    assert matches[0]["preview"] == "😀 a.*b\u2028 A.*B"
    last = find(home, "last")["matches"][0]
    assert (last["line"], last["preview"][-1]) == (2, "…")


def test_lines_only_where_it_is(tmp_path: Path) -> None:
    """A file without the text is not cut into lines."""
    write(tmp_path / "a.yaml", "one\ntwo\n")
    write(tmp_path / "b.yaml", "one\nNeedle\n")
    # pylint: disable-next=protected-access
    line_ends = config_folder_search._LINE_ENDS  # noqa: SLF001
    with patch.object(config_folder_search, "_LINE_ENDS", wraps=line_ends) as cut:
        matches = find(tmp_path, "needle")["matches"]
        assert [(match["path"], match["line"]) for match in matches] == [("b.yaml", 1)]
        # Over the end of a line is not in a line.
        assert not find(tmp_path, "one\ntwo")["matches"]
    assert [call.args[0] for call in cut.split.mock_calls] == [
        "one\nNeedle\n",
        "one\ntwo\n",
    ]


def test_long_line(home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A long line is searched a piece at a time, and the clock counts in it."""
    monkeypatch.setattr(config_folder_search, "_PIECE", 10)
    for before in range(25):
        write(home / "a.json", "-" * before + "needle needle" + "-" * 30)
        matches = find(home, "needle")["matches"]
        assert [match["start"] for match in matches] == [before, before + 7]

    # Its time is up a few pieces into the only line of the only file.
    write(tmp_path / "other" / "a.json", "-" * 1000 + "needle")
    now = iter([0.0] * 5)
    monkeypatch.setattr(time, "monotonic", lambda: next(now, 100.0))
    found = find(tmp_path / "other", "needle")
    assert found == {"matches": [], "cut": True, "unread": 0}


def test_limits(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A search has an end, and says when there can be more."""
    write(home / "a.yaml", "same\n" * 60)
    write(home / "b.yaml", "same\n")
    found = find(home, "same")
    assert (len(found["matches"]), found["cut"]) == (51, True)

    monkeypatch.setattr(config_folder_search, "MAX_MATCHES", 10)
    found = find(home, "same")
    assert (len(found["matches"]), found["cut"]) == (10, True)

    monkeypatch.setattr(config_folder_search, "MAX_TIME", -1)
    assert find(home, "same") == {"matches": [], "cut": True, "unread": 0}


def test_too_large(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A file that was too large to look in is counted, not called empty."""
    monkeypatch.setattr(config_folder_search, "MAX_SEARCHED", 10)
    assert find(home, "zzz")["unread"] > 0

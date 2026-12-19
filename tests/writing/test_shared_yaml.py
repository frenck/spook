"""Owner-controlled read access to selected configuration files."""

from __future__ import annotations

import json
import os
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from custom_components.spook.writing.shared_yaml import list_shared, read_shared

if TYPE_CHECKING:
    from pathlib import Path
    from typing import BinaryIO

_MANIFEST = "spook-editor.json"
_FILE = "themes/local/dark.yaml"


def _grant(root: Path, *paths: str) -> None:
    (root / _MANIFEST).write_text(json.dumps({"files": paths}), encoding="utf-8")


@pytest.fixture(name="root")
def fixture_root(tmp_path: Path) -> Path:
    """Use a real directory even when the OS temporary folder is a symlink."""
    root = tmp_path.resolve() / "config"
    (root / _FILE).parent.mkdir(parents=True)
    (root / _FILE).write_bytes("name: 👻\r\n".encode())
    _grant(root, _FILE)
    return root


def test_grants(root: Path) -> None:
    """List only exact grants, in order, and read the original text."""
    paths = [
        _FILE,
        "dashboards/main-v2.yml",
        "blueprints/automation/some.one/Hello_12.yaml",
        "blueprints/script/night.yaml",
        "blueprints/template/mood.yaml",
        "themes/" + "a" * 228 + ".yaml",
    ]
    _grant(root, *paths)
    assert list_shared(root) == paths
    assert read_shared(root, _FILE) == "name: 👻\r\n"
    assert read_shared(root, paths[1]) is None
    _grant(root)
    assert list_shared(root) == []
    assert read_shared(root, _FILE) is None
    (root / _MANIFEST).unlink()
    assert list_shared(root) is None
    assert read_shared(root, _FILE) is None


@pytest.mark.parametrize(
    "path",
    [
        "configuration.yaml",
        "scripts.yaml",
        "blueprints/scene/x.yaml",
        "/themes/x.yaml",
        "themesX/x.yaml",
        "themes/foo/../x.yaml",
        "themes/.private/x.yaml",
        "themes/.x.yaml",
        "themes/./x.yml",
        "themes//x.yaml",
        "themes/local/*.yaml",
        "themes/a\\b.yaml",
        "themes/%2e%2e/x.yaml",
        "themes/x.yaml\x00",
        "themes/x.yaml\n",
        "themes/a..b/file.yaml",
        "themes/foo./a.yaml",
        "themes/é.yaml",
        "themes/secretS.YAML/x.yaml",
        "dashboards/SeCrets.yaml",
        "themes/local/secrets.yml",
        "themes/x.YAML",
        "themes/x.yaml.bak",
        "themes/" + "x" * 229 + ".yaml",
    ],
)
def test_bad_path_invalidates_manifest(root: Path, path: str) -> None:
    """Never accept a partially valid list."""
    _grant(root, _FILE, path)
    assert list_shared(root) is None
    assert read_shared(root, _FILE) is None


@pytest.mark.parametrize(
    "raw",
    [
        b"{}",
        b"null",
        b"[]",
        b'{"files":{}}',
        b'{"files":[false]}',
        b'{"files":[],"other":true}',
        b'{"files":[],"files":[]}',
        b'{"files":["themes/a.yaml","themes/a.yaml"]}',
        b"\xff",
        b"[" * 5000,
    ],
)
def test_bad_manifest(root: Path, raw: bytes) -> None:
    """Deny malformed, ambiguous and non-UTF-8 manifests."""
    (root / _MANIFEST).write_bytes(raw)
    assert list_shared(root) is None
    assert read_shared(root, _FILE) is None


def test_limits(root: Path) -> None:
    """Limit both byte counts and grant count, allowing exact boundaries."""
    paths = [f"themes/{i}.yaml" for i in range(128)]
    _grant(root, *paths, _FILE)
    assert list_shared(root) is None
    _grant(root, *paths)
    assert list_shared(root) == paths
    manifest = root / _MANIFEST
    _grant(root, _FILE)
    raw = manifest.read_bytes().ljust(64 * 1024)
    manifest.write_bytes(raw + b" ")
    assert list_shared(root) is None
    manifest.write_bytes(raw)
    content = "é" * (256 * 1024)
    (root / _FILE).write_bytes(content.encode())
    assert read_shared(root, _FILE) == content
    (root / _FILE).write_bytes(content.encode() + b"x")
    assert read_shared(root, _FILE) is None


@pytest.mark.parametrize("content", [b"\x00", b"\xff", b"a\x1bb"])
def test_binary(root: Path, content: bytes) -> None:
    """Reject binary and invalid UTF-8 data."""
    (root / _FILE).write_bytes(content)
    assert read_shared(root, _FILE) is None


@pytest.mark.parametrize("name", ["", _MANIFEST, "themes", "themes/local", _FILE])
def test_symlinks(root: Path, name: str) -> None:
    """Even a link back into the allowed tree is not a grant."""
    path = root / name
    target = path.rename(path.with_name("elsewhere"))
    path.symlink_to(target)
    assert read_shared(root, _FILE) is None
    if name in ("", _MANIFEST):
        assert list_shared(root) is None


@pytest.mark.parametrize("name", [_MANIFEST, _FILE])
def test_special_files(root: Path, name: str) -> None:
    """Reject hard links, FIFOs and directories before trying to read them."""
    path = root / name
    (root / "second").hardlink_to(path)
    assert read_shared(root, _FILE) is None
    path.unlink()
    os.mkfifo(path)
    assert read_shared(root, _FILE) is None
    path.unlink()
    path.mkdir()
    assert read_shared(root, _FILE) is None


@pytest.mark.parametrize("name", [_MANIFEST, _FILE, "themes/local"])
def test_replacement_during_read(root: Path, name: str) -> None:
    """Discard even a successful read if any grant or ancestor was replaced."""
    fdopen = os.fdopen

    def replace(fd: int, mode: str, *, closefd: bool) -> BinaryIO:
        if os.path.samestat(os.fstat(fd), (root / _FILE).stat()):
            original = root / name
            original.rename(root / "old")
            if name == "themes/local":
                original.mkdir()
            else:
                original.write_text("changed")
        return fdopen(fd, mode, closefd=closefd)

    with patch.object(os, "fdopen", replace):
        assert read_shared(root, _FILE) is None


def test_missing_support(root: Path) -> None:
    """Never fall back to a check-then-open by absolute filename."""
    with patch.object(os, "supports_dir_fd", set()):
        assert list_shared(root) is None
        assert read_shared(root, _FILE) is None

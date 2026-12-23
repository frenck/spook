"""Owner-controlled read access to selected configuration files."""

from __future__ import annotations

from hashlib import sha256
import json
import os
import stat
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from custom_components.spook.writing.config_writing import (
    ConfigConflictError,
    ConfigStorageError,
)
from custom_components.spook.writing.shared_yaml import (
    list_shared,
    manage_workspace,
    read_shared,
    save_workspace,
    workspace_grants,
)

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


def test_workspace_revisions(root: Path) -> None:
    """Track only granted regular files, including same-size replacements."""
    source = root / _FILE
    original = source.stat()
    manifest = root / "spook-workspace.json"
    manifest.write_text(json.dumps({"files": [_FILE, "configuration.yaml"]}))
    (root / "configuration.yaml").write_text("default_config:")
    (root / "unshared.yaml").write_text("unshared: true")

    def snapshot() -> dict[str, str]:
        result = workspace_grants(root, include_revisions=True)["file_revisions"]
        assert isinstance(result, dict)
        return result

    first = snapshot()
    assert set(first) == {_FILE, "configuration.yaml"}
    replacement = root / "replacement.yaml"
    replacement.write_bytes(b"x" * original.st_size)
    os.utime(replacement, ns=(original.st_atime_ns, original.st_mtime_ns))
    replacement.replace(source)
    second = snapshot()
    assert second[_FILE] != first[_FILE]
    assert second["configuration.yaml"] == first["configuration.yaml"]

    source.unlink()
    source.symlink_to(root / "unshared.yaml")
    assert snapshot() == {"configuration.yaml": first["configuration.yaml"]}
    source.unlink()
    source.hardlink_to(root / "unshared.yaml")
    assert _FILE not in snapshot()
    source.parent.rename(root / "elsewhere")
    source.parent.symlink_to(root / "elsewhere", target_is_directory=True)
    assert _FILE not in snapshot()


def test_missing_workspace_manifest(root: Path) -> None:
    """A home that never shared files differs from one with broken settings."""
    assert workspace_grants(root) == {"files": None, "missing": True}
    manifest = root / "spook-workspace.json"
    manifest.write_text("{}")
    assert workspace_grants(root) == {"files": None}

    # The manifest is there, only the folder it names is not.
    manifest.write_text(json.dumps({"files": [], "managed_directories": ["packages"]}))
    assert workspace_grants(root) == {"files": None}

    # A link is something to look at, also when it points nowhere.
    manifest.unlink()
    manifest.symlink_to(root / "elsewhere.json")
    assert workspace_grants(root) == {"files": None}

    # Without a configuration folder, nothing is known about the manifest.
    assert workspace_grants(root / "elsewhere") == {"files": None}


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


def test_workspace_save_aborted_before_replacement(tmp_path: Path) -> None:
    """A session ending after preparation leaves the original and no temporary file."""
    path = "configuration.yaml"
    file = tmp_path / path
    file.write_text("default_config:\n")
    manifest = tmp_path / "spook-workspace.json"
    manifest.write_text(json.dumps({"files": [path], "writable": [path]}))
    revision = sha256(file.read_bytes()).hexdigest()

    def expired() -> None:
        raise PermissionError

    with pytest.raises(ConfigStorageError):
        save_workspace(tmp_path, path, revision, "homeassistant: {}\n", expired)
    assert file.read_text() == "default_config:\n"
    assert set(tmp_path.iterdir()) == {file, manifest}


def test_workspace_save_rejects_replaced_file(tmp_path: Path) -> None:
    """An intervening replacement cannot be overwritten by a prepared save."""
    path = "configuration.yaml"
    file = tmp_path / path
    file.write_text("default_config:\n")
    manifest = tmp_path / "spook-workspace.json"
    manifest.write_text(json.dumps({"files": [path], "writable": [path]}))
    revision = sha256(file.read_bytes()).hexdigest()

    def replace() -> None:
        file.unlink()
        file.write_text("external: true\n")

    with pytest.raises(ValueError, match=r"^$"):
        save_workspace(tmp_path, path, revision, "homeassistant: {}\n", replace)
    assert file.read_text() == "external: true\n"
    assert set(tmp_path.iterdir()) == {file, manifest}


@pytest.mark.parametrize(
    "directories",
    [
        ["."],
        ["/"],
        [""],
        ["themes/.."],
        ["themes/.hidden"],
        ["not_allowed"],
        ["themes/link"],
        ["themes/local", "themes/local"],
        ["themes/local"] * 17,
        ["themes/local", None],
    ],
)
def test_invalid_managed_directories(root: Path, directories: list[str | None]) -> None:
    """Reject root, traversal, missing, duplicate, malformed and symlink grants."""
    (root / "themes/link").symlink_to(root / "themes/local", target_is_directory=True)
    (root / "spook-workspace.json").write_text(
        json.dumps({"files": [], "managed_directories": directories})
    )
    assert list_shared(root, workspace=True) is None


def test_directory_revocation(root: Path) -> None:
    """An owner revoking access during a write leaves the original alone."""
    manifest = root / "spook-workspace.json"
    original = (root / _FILE).read_bytes()
    revision = sha256(original).hexdigest()

    def revoke() -> None:
        manifest.write_text('{"files":[]}')

    for path, change in [
        ("themes/local/new.yaml", {"create": "light: []"}),
        (_FILE, {"revision": revision, "rename": "themes/local/new.yaml"}),
        (_FILE, {"revision": revision, "delete": True}),
    ]:
        manifest.write_text(
            json.dumps({"files": [], "managed_directories": ["themes/local"]})
        )
        with pytest.raises(ValueError, match=r"^$"):
            manage_workspace(root, path, change, revoke)
        assert (root / _FILE).read_bytes() == original
        assert list((root / "themes/local").iterdir()) == [root / _FILE]


def test_directory_does_not_promote_files(root: Path) -> None:
    """An explicit read-only share cannot also belong to a managed directory."""
    manifest = root / "spook-workspace.json"
    manifest.write_text(
        json.dumps({"files": [_FILE], "managed_directories": ["themes/local"]})
    )
    assert list_shared(root, workspace=True) is None


def test_workspace_folder_ownership(root: Path) -> None:
    """A marker cannot grant access to a replacement, copy or symlink."""
    manifest = root / "spook-workspace.json"
    manifest.write_text(
        json.dumps({"files": [], "managed_directories": ["themes/local"]})
    )
    path = "themes/local/room"
    revision = manage_workspace(root, path, {"mkdir": True}, lambda: None)
    folder = root / path
    marker = folder / ".spook-directory"
    original = marker.read_bytes()
    saved = folder.with_name("old")
    folder.rename(saved)
    folder.mkdir()
    marker.write_bytes(original)
    (folder / "hidden.yaml").write_text("light: []")
    assert list_shared(root, workspace=True) == [_FILE]
    marker.unlink()
    marker.symlink_to(saved / marker.name)
    assert list_shared(root, workspace=True) == [_FILE]
    with pytest.raises(ConfigConflictError):
        manage_workspace(
            root, path, {"rmdir": True, "revision": revision}, lambda: None
        )
    assert (folder / "hidden.yaml").exists()


def test_workspace_destination_revoked(root: Path) -> None:
    """Moving cannot overwrite a target or outlive a destination grant."""
    manifest = root / "spook-workspace.json"
    destination = "themes/new"
    (root / destination).mkdir()
    manifest.write_text(
        json.dumps({"files": [], "managed_directories": ["themes/local", destination]})
    )
    target = destination + "/renamed.yaml"
    contents = (root / _FILE).read_bytes()
    change = {"revision": sha256(contents).hexdigest(), "rename": target}
    (root / target).write_text("keep: true")
    with pytest.raises(ConfigConflictError):
        manage_workspace(root, _FILE, change, lambda: None)
    assert (root / target).read_text() == "keep: true"
    (root / target).unlink()

    def revoke() -> None:
        manifest.write_text(
            json.dumps({"files": [], "managed_directories": ["themes/local"]})
        )

    with pytest.raises(ValueError, match=r"^$"):
        manage_workspace(root, _FILE, change, revoke)
    assert not (root / target).exists()
    assert (root / _FILE).read_bytes() == contents


def test_workspace_read_reuses_only_flat_names(root: Path) -> None:
    """Repeated reads still check the manifest, file bytes, links and limits."""
    manifest = root / "spook-workspace.json"
    grants = {"files": [], "managed_directories": ["themes/local"]}
    manifest.write_text(json.dumps(grants))
    source = root / _FILE
    second = source.with_name("second.yaml")
    second.write_text("second: true")
    with patch("os.scandir", wraps=os.scandir) as scans:
        assert read_shared(root, _FILE, workspace=True)
        assert read_shared(root, "themes/local/second.yaml", workspace=True)
        source.write_text("changed: true")
        assert read_shared(root, _FILE, workspace=True) == "changed: true"
        assert scans.call_count == 1
        (root / "link").hardlink_to(source)
        assert read_shared(root, _FILE, workspace=True) is None
        (root / "link").unlink()
        assert scans.call_count == 1
    manifest.write_text(
        json.dumps({**grants, "files": [f"{i}.yaml" for i in range(127)]})
    )
    assert read_shared(root, _FILE, workspace=True) is None
    manifest.write_text('{"files":[]}')
    assert read_shared(root, _FILE, workspace=True) is None
    manifest.write_text(json.dumps(grants))
    third = source.with_name("third.yaml")
    third.write_text("third: true")
    assert read_shared(root, "themes/local/third.yaml", workspace=True) == "third: true"


def test_clear_granted_file(tmp_path: Path) -> None:
    """An explicitly writable include can return to its initially empty state."""
    path = "automations.yaml"
    file = tmp_path / path
    file.write_text("[]\n")
    (tmp_path / "spook-workspace.json").write_text(
        json.dumps({"files": [path], "writable": [path]})
    )
    revision = sha256(file.read_bytes()).hexdigest()
    assert (
        save_workspace(tmp_path, path, revision, "", lambda: None)
        == sha256(b"").hexdigest()
    )
    assert file.read_bytes() == b""


def _mode(path: Path) -> str:
    return oct(stat.S_IMODE(path.stat().st_mode))


def test_new_files_are_readable_by_others(root: Path) -> None:
    """Get the permissions Home Assistant gives the files it writes itself."""
    manifest = {"files": [], "managed_directories": ["packages"]}
    (root / "spook-workspace.json").write_text(json.dumps(manifest))
    (root / "packages").mkdir()

    manage_workspace(root, "packages/new.yaml", {"create": "a: 1\n"}, lambda: None)
    manage_workspace(root, "packages/sub", {"mkdir": True}, lambda: None)

    assert _mode(root / "packages/new.yaml") == "0o644"
    assert _mode(root / "packages/sub") == "0o755"

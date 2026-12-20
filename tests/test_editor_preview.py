"""Check the opt-in Studio app build context."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING
from zipfile import ZipFile

import pytest

from script import editor_package, editor_preview

if TYPE_CHECKING:
    from pathlib import Path


def test_defaults(tmp_path: Path) -> None:
    """Keep the original Studio app and general YAML editing independent."""
    config = tmp_path / "config.yaml"
    config.write_text(
        "name: Studio Code Server\nversion: dev\nslug: vscode\ningress: true\n"
    )
    extensions = tmp_path / "vscode.extensions"
    extensions.write_text(
        "keesschollaart.vscode-home-assistant#2.2.0\nredhat.vscode-yaml#2.0.0\n"
    )
    settings = tmp_path / editor_preview.SETTINGS
    settings.parent.mkdir(parents=True)
    settings.write_text(
        json.dumps(
            {
                "files.associations": {
                    "*.yaml": "home-assistant",
                    "**/esphome/*.yaml": "esphome",
                },
                "[home-assistant]": {"editor.formatOnSave": True},
                "[yaml]": {"editor.tabSize": 2},
                "yaml.customTags": ["!secret scalar"],
            }
        )
    )
    editor_preview.configure(tmp_path, "6.1.1")
    assert "slug: spook_studio_preview\nboot: manual" in config.read_text()
    assert "version: 6.1.1" in config.read_text()
    assert "ingress: true" in config.read_text()
    assert extensions.read_text() == "redhat.vscode-yaml#2.0.0\n"
    data = json.loads(settings.read_text())
    assert "[home-assistant]" not in data
    assert data["[yaml]"] == {"editor.tabSize": 2}
    assert data["[spook-yaml]"] == {
        "editor.tabSize": 2,
        "editor.defaultFormatter": "frenck.spook",
    }
    assert data["files.associations"]["**/esphome/*.yaml"] == "esphome"
    assert data["files.associations"]["configuration.yaml"] == "spook-yaml"
    assert "*.yaml" not in data["files.associations"]
    assert data["yaml.customTags"] == ["!secret scalar", "!input scalar"]


def test_bundle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Extract only the extension payload at code-server's built-in path."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    with ZipFile(tmp_path / editor_package.EXTENSION, "w") as archive:
        archive.writestr("extension/dist/desktop.cjs", b"desktop")
        archive.writestr("extension.vsixmanifest", b"metadata")
    editor_preview.bundle(tmp_path, "6.1.1")
    target = tmp_path / editor_preview.BUILTINS / "frenck.spook-6.1.1"
    assert (target / "dist/desktop.cjs").read_bytes() == b"desktop"
    assert not (target / "extension.vsixmanifest").exists()


def test_wrong_archive(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Never unpack changed sources, even with a verified release."""
    checks = []
    monkeypatch.setattr(
        editor_package, "verify_record", lambda tag: checks.append(("record", tag))
    )
    monkeypatch.setattr(
        editor_package, "verify", lambda tag: checks.append(("pair", tag))
    )
    archive = tmp_path / "studio.tgz"
    archive.write_bytes(b"unexpected archive")
    output = tmp_path / "app"
    with pytest.raises(ValueError, match="pinned app-vscode"):
        editor_preview.stage("v6.1.1", archive, output)
    assert checks == [("record", "v6.1.1"), ("pair", "v6.1.1")]
    assert not output.exists()

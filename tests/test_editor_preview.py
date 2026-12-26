"""Check the opt-in Studio app build context."""

from __future__ import annotations

import hashlib
import json
from typing import TYPE_CHECKING
from zipfile import ZipFile

import pytest

from script import editor_package, editor_preview

if TYPE_CHECKING:
    from pathlib import Path

UPSTREAM_CLEANUP = """# Clean up copies of extensions we deliver from the persistent storage
while read -r ext; do
    extension="${ext%%#*}"
    # shellcheck disable=SC2086
    rm -f -r /data/vscode/extensions/${extension,,}*
done < /root/vscode.extensions

"""


@pytest.fixture(name="app")
def fixture_app(tmp_path: Path) -> Path:
    """Represent the files checked in the pinned app."""
    config = tmp_path / "config.yaml"
    config.write_text(
        "name: Studio Code Server\nversion: dev\nslug: vscode\ningress: true\n"
        "ingress_port: 1337\ningress_stream: true\nhomeassistant_api: true\n"
    )
    startup = tmp_path / editor_preview.STARTUP
    startup.parent.mkdir(parents=True)
    startup.write_text(
        "options+=(--port 1337)\n"
        "options+=(--auth none)\n"
        'export HASS_SERVER="http://supervisor/core"\n'
        'export HASS_TOKEN="${SUPERVISOR_TOKEN:-}"\n'
        'exec code-server "${options[@]}" "${config_path}"\n'
    )
    init = tmp_path / editor_preview.INIT
    init.parent.mkdir(parents=True)
    init.write_text(
        "#!/command/with-contenv bashio\n"
        "readonly -a PREVIOUS_DEFAULT_CONFIG_HASHES=(\n"
        f"    {'a' * 128}\n"
        f"    {'b' * 128}\n"
        ")\n\n"
        f"{UPSTREAM_CLEANUP}"
        "# Ensure user extensions folder exists\n"
        "mkdir -p /data/vscode/extensions\n\n"
        'current=$(sha512sum /data/vscode/User/settings.json|cut -d " " -f 1)\n'
        'if [[ " ${PREVIOUS_DEFAULT_CONFIG_HASHES[*]} " == *" ${current} "* ]]; then\n'
        "    cp /root/.code-server/settings.json /data/vscode/User/settings.json\n"
        "fi\n"
    )
    init.chmod(0o755)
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
    return tmp_path


def test_defaults(app: Path) -> None:
    """Keep the original Studio app and general YAML editing independent."""
    config = app / "config.yaml"
    extensions = app / "vscode.extensions"
    settings = app / editor_preview.SETTINGS
    editor_preview.configure(app, "6.1.1")
    assert "name: Studio Code Server (Spook preview)\n" in config.read_text()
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


def test_default_migration(app: Path) -> None:
    """Only add a match for the exact original bytes, preserving prior upgrades."""
    init = app / editor_preview.INIT
    settings = app / editor_preview.SETTINGS
    original = settings.read_bytes() + b"\r\n"
    settings.write_bytes(original)
    mode = init.stat().st_mode
    before = init.read_text()
    editor_preview.configure(app, "6.1.1")
    digest = hashlib.sha512(original).hexdigest()
    assert init.stat().st_mode == mode
    staged = init.read_text()
    assert staged.partition(")\n")[0] == before.partition(")\n")[0] + f"    {digest}\n"
    assert "while read -r ext" not in staged
    assert "rm " not in staged
    assert "mkdir -p /data/vscode/extensions" in staged
    edited = original.replace(b'"editor.tabSize": 2', b'"editor.tabSize": 4')
    assert hashlib.sha512(edited).hexdigest() not in init.read_text()
    assert hashlib.sha512(settings.read_bytes()).hexdigest() not in init.read_text()


def test_extension_cleanup_drift(app: Path) -> None:
    """Reject changed cleanup commands before staging the preview."""
    init = app / editor_preview.INIT
    changed = init.read_text().replace("rm -f -r", "rm -rf")
    init.write_text(changed)
    with pytest.raises(ValueError, match="Unexpected Studio extension cleanup"):
        editor_preview.configure(app, "6.1.1")
    assert init.read_text() == changed


@pytest.mark.parametrize(
    ("file", "before", "after"),
    [
        ("config.yaml", "name: Studio Code Server", "name: Studio Code Server Pro"),
        ("config.yaml", "slug: vscode", "slug: vscode_new"),
        ("config.yaml", "version: dev", "version: development"),
        ("config.yaml", "slug: vscode", "slug: vscode\nslug: vscode"),
        ("config.yaml", "ingress: true", "ingress: true\nboot: auto"),
        ("config.yaml", "ingress: true", 'ingress: true\n"slug": vscode'),
        ("config.yaml", "ingress: true", "ingress: false"),
        ("config.yaml", "ingress_port: 1337", "ingress_port: 1338"),
        ("config.yaml", "ingress_stream: true", ""),
        ("config.yaml", "homeassistant_api: true", "homeassistant_api: false"),
        ("config.yaml", "ingress: true", "ingress: true\ningress: false"),
        (editor_preview.STARTUP, "--port 1337", "--port 1338"),
        (editor_preview.STARTUP, "--auth none", "--auth password"),
        (editor_preview.STARTUP, "http://supervisor/core", "http://supervisor"),
        (editor_preview.STARTUP, "export HASS_TOKEN", "HASS_TOKEN"),
        (editor_preview.STARTUP, "SUPERVISOR_TOKEN", "OTHER_TOKEN"),
        (editor_preview.STARTUP, '"${options[@]}"', ""),
        (editor_preview.INIT, "readonly -a", "declare -a"),
        (editor_preview.INIT, "a" * 128, "invalid"),
        (editor_preview.INIT, "sha512sum", "sha256sum"),
        (editor_preview.INIT, "PREVIOUS_DEFAULT_CONFIG_HASHES[*]", "OTHER[*]"),
        ("vscode.extensions", "#2.2.0", "#2.3.0"),
        ("vscode.extensions", "keesschollaart.vscode-home-assistant#2.2.0\n", ""),
        ("vscode.extensions", "#2.2.0", "#2.2.0\nfrenck.spook#5.0.0"),
        (
            "vscode.extensions",
            "#2.2.0",
            "#2.2.0\nkeesschollaart.vscode-home-assistant#2.2.0",
        ),
        (editor_preview.SETTINGS, '"home-assistant"', '"yaml"'),
        (editor_preview.SETTINGS, '"*.yaml"', '"configuration.yaml": "yaml", "*.yaml"'),
        (editor_preview.SETTINGS, '"[home-assistant]"', '"[spook-yaml]"'),
        (editor_preview.SETTINGS, "!secret scalar", "!input scalar"),
    ],
)
def test_pin_drift(app: Path, file: str, before: str, after: str) -> None:
    """Reject changed upstream assumptions before modifying the preview."""
    changed = app / file
    changed.write_text(changed.read_text().replace(before, after))
    paths = [
        app / name
        for name in (
            "config.yaml",
            "vscode.extensions",
            editor_preview.SETTINGS,
            editor_preview.STARTUP,
            editor_preview.INIT,
        )
    ]
    original = [path.read_bytes() for path in paths]
    with pytest.raises(ValueError, match="Unexpected Studio"):
        editor_preview.configure(app, "6.1.1")
    assert [path.read_bytes() for path in paths] == original


def test_bundle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Extract only the extension payload at code-server's built-in path."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    with ZipFile(tmp_path / editor_package.EXTENSION, "w") as archive:
        archive.writestr("extension/dist/desktop.cjs", b"desktop")
        archive.writestr("extension.vsixmanifest", b"metadata")
    other = tmp_path / editor_preview.BUILTINS / "frenck.spook-tools-1.0.0"
    other.mkdir(parents=True)
    (other / "package.json").write_text('{"publisher":"frenck","name":"spook-tools"}')
    editor_preview.bundle(tmp_path, "6.1.1")
    target = tmp_path / editor_preview.BUILTINS / "frenck.spook-6.1.1"
    assert (target / "dist/desktop.cjs").read_bytes() == b"desktop"
    assert not (target / "extension.vsixmanifest").exists()


@pytest.mark.parametrize(
    ("folder", "publisher", "name"),
    [
        ("frenck.spook", "", ""),
        ("Frenck.Spook-6.0.0", "", ""),
        ("frenck.spook-6.1.1", "", ""),
        ("renamed", "Frenck", "Spook"),
        ("renamed", "KeesSchollaart", "vscode-home-assistant"),
    ],
)
def test_duplicate_builtin(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    folder: str,
    publisher: str,
    name: str,
) -> None:
    """Refuse duplicate versions before creating or modifying a built-in."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    with ZipFile(tmp_path / editor_package.EXTENSION, "w") as archive:
        archive.writestr("extension/package.json", b"{}")
    root = tmp_path / editor_preview.BUILTINS
    existing = root / folder
    existing.mkdir(parents=True)
    manifest = existing / "package.json"
    original = json.dumps({"publisher": publisher, "name": name})
    manifest.write_text(original)
    with pytest.raises(ValueError, match="already contains") as error:
        editor_preview.bundle(tmp_path, "6.1.1")
    identity = f"{publisher}.{name}".lower() if publisher else "frenck.spook"
    assert identity in str(error.value)
    assert list(root.iterdir()) == [existing]
    assert manifest.read_text() == original


@pytest.mark.parametrize("change", ["missing", "stale", "extra", "redirected"])
def test_bundle_drift(tmp_path: Path, change: str) -> None:
    """Reject missing, stale or unexpected files in the staged extension."""
    vsix = tmp_path / editor_package.EXTENSION
    with ZipFile(vsix, "w") as archive:
        archive.writestr("extension/package.json", b"{}")
        archive.writestr("extension/dist/desktop.cjs", b"desktop")
    root = tmp_path / "extension"
    (root / "dist").mkdir(parents=True)
    (root / "package.json").write_bytes(b"{}")
    if change != "missing":
        (root / "dist/desktop.cjs").write_bytes(
            b"DESKTOP" if change == "stale" else b"desktop"
        )
    if change == "extra":
        (root / "dist/unused.cjs").write_bytes(b"extra")
    if change == "redirected":
        original = root.rename(tmp_path / "original")
        root.symlink_to(original, target_is_directory=True)
    with pytest.raises(ValueError, match="differs from the VSIX"):
        editor_preview.verify_bundle(root, vsix)


@pytest.mark.parametrize("link", ["rootfs", "extension", "dist", "other", "manifest"])
def test_bundle_symlink(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, link: str
) -> None:
    """Reject redirected destinations before writing extension files."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    with ZipFile(tmp_path / editor_package.EXTENSION, "w") as archive:
        archive.writestr("extension/dist/desktop.cjs", b"desktop")
    app = tmp_path / "app"
    target = app / editor_preview.BUILTINS / "frenck.spook-6.1.1"
    path = {
        "rootfs": app / "rootfs",
        "extension": target,
        "dist": target / "dist",
        "other": target.parent / "other",
        "manifest": target.parent / "other" / "package.json",
    }[link]
    path.parent.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    path.symlink_to(outside, target_is_directory=True)
    with pytest.raises((ValueError, FileExistsError)):
        editor_preview.bundle(app, "6.1.1")
    assert not list(outside.iterdir())


@pytest.fixture(name="checks")
def fixture_checks(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """Record the release checks without requiring a published release."""
    checks: list[tuple[str, str]] = []
    monkeypatch.setattr(
        editor_package, "verify_record", lambda tag: checks.append(("record", tag))
    )
    monkeypatch.setattr(
        editor_package, "verify", lambda tag: checks.append(("pair", tag))
    )
    return checks


@pytest.fixture(name="installed")
def fixture_installed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Install a matching built-in under an extracted Studio filesystem."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    target = (
        tmp_path
        / "rootfs/usr/local/lib/code-server/lib/vscode/extensions"
        / "frenck.spook-6.1.1"
    )
    target.mkdir(parents=True)
    manifest = b'{"publisher":"frenck","name":"spook","version":"6.1.1"}'
    with ZipFile(tmp_path / editor_package.EXTENSION, "w") as archive:
        archive.writestr("extension/package.json", manifest)
        archive.writestr("extension/dist/desktop.cjs", b"desktop")
    (target / "package.json").write_bytes(manifest)
    (target / "dist").mkdir()
    (target / "dist/desktop.cjs").write_bytes(b"desktop")
    return target


def test_verify_installed(
    tmp_path: Path, installed: Path, checks: list[tuple[str, str]]
) -> None:
    """Verify both release checks and leave the installed extension intact."""
    editor_preview.verify_installed("v6.1.1", tmp_path / "rootfs")
    assert checks == [("record", "v6.1.1"), ("pair", "v6.1.1")]
    assert (installed / "dist/desktop.cjs").read_bytes() == b"desktop"


@pytest.mark.usefixtures("checks")
@pytest.mark.parametrize(
    ("change", "error"),
    [
        ("missing", "differs from the VSIX"),
        ("stale", "differs from the VSIX"),
        ("duplicate", r"frenck\.spook"),
        ("helper", r"keesschollaart\.vscode-home-assistant"),
        ("redirected", "symlink"),
    ],
)
def test_installed_drift(
    tmp_path: Path, installed: Path, change: str, error: str
) -> None:
    """Reject missing, changed, competing or redirected Studio built-ins."""
    if change == "missing":
        installed.rename(tmp_path / "removed")
    elif change == "stale":
        (installed / "dist/desktop.cjs").write_bytes(b"DESKTOP")
    elif change == "redirected":
        parent = tmp_path / "rootfs/usr/local/lib"
        original = parent.rename(tmp_path / "original")
        parent.symlink_to(original, target_is_directory=True)
    else:
        other = installed.parent / "renamed"
        other.mkdir()
        (other / "package.json").write_text(
            '{"publisher":"Frenck","name":"Spook"}'
            if change == "duplicate"
            else '{"publisher":"KeesSchollaart","name":"vscode-home-assistant"}'
        )
    with pytest.raises(ValueError, match=error):
        editor_preview.verify_installed("v6.1.1", tmp_path / "rootfs")


def test_wrong_archive(tmp_path: Path, checks: list[tuple[str, str]]) -> None:
    """Never unpack changed sources, even with a verified release."""
    archive = tmp_path / "studio.tgz"
    archive.write_bytes(b"unexpected archive")
    output = tmp_path / "app"
    with pytest.raises(ValueError, match="pinned app-vscode"):
        editor_preview.stage("v6.1.1", archive, output)
    assert checks == [("record", "v6.1.1"), ("pair", "v6.1.1")]
    assert not output.exists()

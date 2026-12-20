"""Both packages must describe the release we intended to build."""

from __future__ import annotations

import json
import subprocess
from typing import TYPE_CHECKING
from zipfile import ZipFile

import pytest

from script import editor_package

if TYPE_CHECKING:
    from pathlib import Path

COMMIT = "0" * 40


def test_generated_contract() -> None:
    """Keep local installations in sync with the published minimum too."""
    assert json.loads(editor_package.CONTRACT.read_text()) == editor_package.contract()


@pytest.mark.parametrize(
    ("tag", "version"),
    [
        ("v6.1.1", "6.1.1"),
        ("V6.1.1", "6.1.1"),
        ("6.1.1", "6.1.1"),
        ("v5.0.0.beta1", None),
        ("v6.1.1-rc1", None),
        ("v6.1", None),
        ("latest", None),
        ("v٦.1.1", None),
        ("v6.01.1", None),
        ("v0.0.0", "0.0.0"),
    ],
)
def test_stable_version(tag: str, version: str | None) -> None:
    """Only a plain version is a stable release, and gets a VSIX."""
    assert editor_package.stable_version(tag) == version


@pytest.fixture(name="checkout")
def fixture_checkout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Give the verifier a clean checkout independent of the test archives."""
    source = tmp_path / "source"
    monkeypatch.setattr(editor_package, "SPOOK", source)
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    for folder in (source, source / "integrations/one"):
        folder.mkdir(parents=True)
        (folder / "manifest.json").write_text('{"domain":"spook","version":"0.0.0"}')
        (folder / "__init__.py").write_text("# Source")
    contract = source / "ectoplasms/spook/editor/contract.json"
    contract.parent.mkdir(parents=True)
    contract.write_text(json.dumps(editor_package.contract()))
    keywords = tmp_path / "keywords"
    keywords.mkdir()
    (keywords / "nl.json").write_text("{}")
    (source / "icon_sets").mkdir()
    (source / "icon_sets/keywords").symlink_to(keywords, target_is_directory=True)
    return tmp_path


def write_integration(
    tmp_path: Path, version: str, *, without: str | None = None
) -> None:
    """Write a stamped integration zip independently of the packaging code."""
    with ZipFile(tmp_path / "spook.zip", "w") as integration:
        for folder in ("", "integrations/one/"):
            if folder + "manifest.json" != without:
                integration.writestr(
                    folder + "manifest.json",
                    json.dumps({"domain": "spook", "version": version}, indent=2)
                    + "\n",
                )
            if folder + "__init__.py" != without:
                integration.writestr(folder + "__init__.py", "# Source")
        integration.writestr(
            "ectoplasms/spook/editor/contract.json",
            json.dumps(editor_package.contract()),
        )
        for name in [
            *editor_package.INTEGRATION_FILES,
            "static/panel/assets/figtree-latin-wght-normal-abc123.woff2",
        ]:
            if name != without:
                integration.writestr(name, "{}" if name.endswith(".json") else "")


VSIX_MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="spook" Version="{version}" Publisher="frenck" />
    <Icon>extension/dist/spook.png</Icon>
  </Metadata>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default"
           Path="extension/dist/spook.png" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog"
           Path="extension/changelog.md" Addressable="true" />
  </Assets>
</PackageManifest>"""


def write_changelog(extension: ZipFile, version: str, without: str | None) -> None:
    """Add the expected release notes unless a test replaces them."""
    if without != "changelog.md":
        extension.writestr(
            "extension/changelog.md", editor_package.changelog(f"v{version}")
        )


def write_extension(
    tmp_path: Path, version: str, protocol: int = 1, *, without: str | None = None
) -> None:
    """Write a VSIX like the one the build makes."""
    with ZipFile(tmp_path / "spook.vsix", "w") as extension:
        if without != "extension.vsixmanifest":
            extension.writestr(
                "extension.vsixmanifest", VSIX_MANIFEST.format(version=version)
            )
        manifest = json.loads((editor_package.EDITOR / "package.json").read_text())
        manifest["version"] = version
        if without != "package.json":
            extension.writestr("extension/package.json", json.dumps(manifest))
        if without != "dist/spook.png":
            extension.write(
                editor_package.ROOT / "custom_components/spook/brand/icon.png",
                "extension/dist/spook.png",
            )
        for host in ("main", "browser"):
            name = manifest[host].removeprefix("./")
            if name != without:
                extension.writestr("extension/" + name, "module.exports = {};")
        for theme in manifest["contributes"]["themes"]:
            name = theme["path"].removeprefix("./")
            if name != without:
                extension.writestr(
                    "extension/" + name,
                    json.dumps(
                        {
                            "name": theme["label"],
                            "type": "light" if name.endswith("-light.json") else "dark",
                            "colors": {"foreground": "#ffffff"},
                        }
                    ),
                )
        for name in (
            "media/pass.svg",
            "media/fail.svg",
            "media/spook.svg",
            "media/walkthrough/open.md",
            "media/walkthrough/edit.md",
            "media/walkthrough/save.md",
            "media/icons.css",
            "media/icons.js",
            "syntaxes/jinja.tmLanguage.json",
            "syntaxes/home-assistant.tmLanguage.json",
            "syntaxes/language-configuration.json",
        ):
            if name != without:
                extension.write(editor_package.EDITOR / name, "extension/" + name)
        write_changelog(extension, version, without)
        extension.writestr(
            "extension/dist/contract.json",
            json.dumps({**editor_package.contract(), "protocol_max": protocol}),
        )


@pytest.mark.parametrize(
    ("version", "protocol", "error"),
    [
        ("1.2.3", 1, None),
        ("1.2.4", 1, "Incorrect VSIX version"),
        ("1.2.3", 2, "Packaged editor contracts disagree"),
        ("1.2.3", True, "Packaged editor contracts disagree"),
        ("1.2.3", 1.0, "Packaged editor contracts disagree"),
    ],
)
def test_verify_pair(
    checkout: Path,
    version: str,
    protocol: int,
    error: str | None,
) -> None:
    """Check archive contents even if the build reports success."""
    write_integration(checkout, "1.2.3")
    write_extension(checkout, version, protocol)
    if error is None:
        editor_package.verify("v1.2.3")
    else:
        with pytest.raises(ValueError, match=error):
            editor_package.verify("v1.2.3")


@pytest.mark.parametrize(
    "missing",
    [
        "__init__.py",
        "integrations/one/manifest.json",
        "integrations/one/__init__.py",
        "icon_sets/keywords/nl.json",
        "static/dashboard/spook.js.br",
        "static/panel/spook-panel.css",
        "static/panel/assets/figtree-latin-wght-normal-abc123.woff2",
    ],
)
def test_verify_integration_files(checkout: Path, missing: str) -> None:
    """A zip without what Home Assistant is told to load must not ship."""
    write_integration(checkout, "1.2.3", without=missing)
    write_extension(checkout, "1.2.3")
    with pytest.raises(ValueError, match="Missing"):
        editor_package.verify("v1.2.3")


@pytest.mark.parametrize("name", ["__init__.py", "integrations/one/manifest.json"])
def test_verify_changed_source(checkout: Path, name: str) -> None:
    """Even a matching release record cannot override the signing checkout."""
    write_integration(checkout, "1.2.3")
    write_extension(checkout, "1.2.3")
    (editor_package.SPOOK / name).write_text('{"domain":"changed"}')
    with pytest.raises(ValueError, match="Unexpected contents"):
        editor_package.verify("v1.2.3")


@pytest.mark.parametrize(
    "name", ["unexpected.py", "static/panel/../extra.js", "static/panel/extra.py"]
)
def test_verify_unexpected_file(checkout: Path, name: str) -> None:
    """Reject extra source files and noncanonical archive paths."""
    write_integration(checkout, "1.2.3")
    write_extension(checkout, "1.2.3")
    with ZipFile(checkout / "spook.zip", "a") as archive:
        archive.writestr(name, "extra")
    with pytest.raises(ValueError, match=r"Unexpected file|Ambiguous path"):
        editor_package.verify("v1.2.3")


@pytest.mark.parametrize(
    "missing",
    [
        "extension.vsixmanifest",
        "package.json",
        "dist/spook.png",
        "dist/desktop.cjs",
        "dist/extension.cjs",
        "dist/themes/spook-light.json",
        "media/pass.svg",
        "media/fail.svg",
        "media/spook.svg",
        "media/walkthrough/open.md",
        "media/walkthrough/edit.md",
        "media/walkthrough/save.md",
        "media/icons.css",
        "media/icons.js",
        "syntaxes/jinja.tmLanguage.json",
        "syntaxes/home-assistant.tmLanguage.json",
        "syntaxes/language-configuration.json",
    ],
)
def test_verify_missing_extension_file(checkout: Path, missing: str) -> None:
    """The packaged editor needs its icons and the embedded template grammar."""
    write_integration(checkout, "1.2.3")
    write_extension(checkout, "1.2.3", without=missing)
    with pytest.raises(ValueError, match=f"Missing {missing}"):
        editor_package.verify("v1.2.3")


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("frenck", "other"),
        ("spook", "other"),
        ("1.2.3", "1.2.4"),
        ("Identity", "Other"),
        ("vsx-schema/2011", "other"),
        ("</Metadata>", "<Identity /></Metadata>"),
        ("</Metadata>", '</Metadata><Identity xmlns="urn:other" />'),
        ("</Metadata>", "</Metadata><Metadata />"),
        ('Id="spook"', 'Id="spook" id="other"'),
        ("</PackageManifest>", ""),
        ("<PackageManifest ", "<!DOCTYPE PackageManifest><PackageManifest "),
    ],
)
def test_verify_identity(tmp_path: Path, before: str, after: str) -> None:
    """Reject missing, conflicting or ambiguous VSIX identities."""
    write_extension(tmp_path, "1.2.3", without="extension.vsixmanifest")
    xml = VSIX_MANIFEST.format(version="1.2.3").replace(before, after)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match="Invalid VSIX identity"):
            editor_package.verify_extension(archive, "1.2.3")


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("<Icon>extension/dist/spook.png</Icon>", ""),
        ("<Icon>extension/", "<Icon>other/"),
        ("</Metadata>", "<Icon>extension/dist/spook.png</Icon></Metadata>"),
        ("Icons.Default", "Icons.Other"),
        ('Path="extension/', 'Path="other/'),
        ('Addressable="true"', 'Addressable="false"'),
        (
            "</Assets>",
            '<Asset Type="Microsoft.VisualStudio.Services.Icons.Default" /></Assets>',
        ),
    ],
)
def test_verify_icon(tmp_path: Path, before: str, after: str) -> None:
    """Reject missing, conflicting or ambiguous Marketplace icon references."""
    write_extension(tmp_path, "1.2.3", without="extension.vsixmanifest")
    xml = VSIX_MANIFEST.format(version="1.2.3").replace(before, after)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match="Invalid VSIX icon"):
            editor_package.verify_extension(archive, "1.2.3")


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ('Path="extension/changelog.md"', 'Path="other/changelog.md"'),
        (
            "</Assets>",
            (
                '<Asset Type="Microsoft.VisualStudio.Services.Content.Changelog"'
                ' Path="extension/changelog.md" Addressable="true" /></Assets>'
            ),
        ),
        (
            (
                '<Asset Type="Microsoft.VisualStudio.Services.Content.Changelog"\n'
                '           Path="extension/changelog.md" Addressable="true" />'
            ),
            "",
        ),
    ],
)
def test_verify_changelog_asset(tmp_path: Path, before: str, after: str) -> None:
    """Reject missing, conflicting or misplaced Changelog asset references."""
    write_extension(tmp_path, "1.2.3", without="extension.vsixmanifest")
    xml = VSIX_MANIFEST.format(version="1.2.3").replace(before, after)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match="Invalid VSIX changelog asset"):
            editor_package.verify_extension(archive, "1.2.3")


@pytest.mark.parametrize(
    "field",
    [
        "publisher",
        "icon",
        "name",
        "main",
        "browser",
        "activationEvents",
        "contributes.commands",
        "contributes.themes",
        "contributes.grammars",
        "contributes.viewsContainers",
        "contributes.menus",
    ],
)
def test_verify_extension_manifest(tmp_path: Path, field: str) -> None:
    """Only the version may differ from the signing checkout's manifest."""
    write_extension(tmp_path, "1.2.3", without="package.json")
    manifest = json.loads((editor_package.EDITOR / "package.json").read_text())
    manifest["version"] = "1.2.3"
    parent, _, name = field.partition(".")
    if name:
        del manifest[parent][name]
    else:
        manifest[field] = manifest["browser" if field == "main" else "main"]
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension/package.json", json.dumps(manifest))
        with pytest.raises(ValueError, match="Incorrect VSIX manifest"):
            editor_package.verify_extension(archive, "1.2.3")


@pytest.mark.parametrize(
    ("name", "content", "problem"),
    [
        ("dist/desktop.cjs", "", "Empty"),
        ("dist/spook.png", "other", "Incorrect VSIX icon"),
        ("dist/extension.cjs", "  ", "Empty"),
        ("dist/themes/spook-light.json", "{}", "Incorrect VSIX theme"),
        ("media/spook.svg", "other", "Unexpected contents"),
        ("syntaxes/jinja.tmLanguage.json", "{}", "Unexpected contents"),
        ("changelog.md", "stale", "Incorrect VSIX changelog"),
    ],
)
def test_verify_extension_assets(
    tmp_path: Path,
    name: str,
    content: str,
    problem: str,
) -> None:
    """Require nonempty bundles, working themes and unchanged source assets."""
    write_extension(tmp_path, "1.2.3", without=name)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension/" + name, content)
        with pytest.raises(ValueError, match=problem):
            editor_package.verify_extension(archive, "1.2.3")


@pytest.mark.parametrize(
    "name",
    [
        "extension/../package.json",
        "extension/./extra",
        "extension//extra",
        "/extension/extra",
        r"extension\extra",
        "C:/extension/extra",
        "extension/PACKAGE.json",
        "extension/package.json.",
        "extension/dist",
    ],
)
def test_verify_extension_paths(tmp_path: Path, name: str) -> None:
    """The package has one interpretation across extraction platforms."""
    write_extension(tmp_path, "1.2.3")
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr(name, "extra")
        with pytest.raises(ValueError, match="Ambiguous path"):
            editor_package.verify_extension(archive, "1.2.3")


def test_verify_duplicate_extension_entry(tmp_path: Path) -> None:
    """Even a correct last copy of an entry can hide a different first copy."""
    write_extension(tmp_path, "1.2.3")
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        with pytest.warns(UserWarning, match="Duplicate name"):
            archive.writestr("extension/dist/desktop.cjs", "another bundle")
        with pytest.raises(ValueError, match="Ambiguous path"):
            editor_package.verify_extension(archive, "1.2.3")


def test_verify_rejects_a_prerelease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A prerelease tag never gets the shared stable checks."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    with pytest.raises(ValueError, match="stable tag"):
        editor_package.verify("v1.2.3.beta1")


def test_build_integration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Stamp every manifest of the zip, and none of the source."""
    source = tmp_path / "source"
    (source / "integrations/one").mkdir(parents=True)
    (source / "__pycache__").mkdir()
    for path in (source, source / "integrations/one"):
        (path / "manifest.json").write_text(json.dumps({"version": "0.0.0"}))
    (source / "__pycache__/module.pyc").write_text("")
    (source / "old.zip").write_text("")
    dist = tmp_path / "dist"
    monkeypatch.setattr(editor_package, "SPOOK", source)
    monkeypatch.setattr(editor_package, "DIST", dist)

    editor_package.build_integration("1.2.3")

    with ZipFile(dist / "spook.zip") as integration:
        assert sorted(
            name for name in integration.namelist() if not name.endswith("/")
        ) == ["integrations/one/manifest.json", "manifest.json"]
        for name in ("manifest.json", "integrations/one/manifest.json"):
            assert json.loads(integration.read(name))["version"] == "1.2.3"
    assert json.loads((source / "manifest.json").read_text())["version"] == "0.0.0"


def test_build_extension_removes_changelog_on_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A failed package must not leave generated release notes behind."""
    notes = tmp_path / "CHANGELOG.md"
    commands: list[list[str]] = []

    def run(command: list[str], **_: object) -> None:
        commands.append(command)
        if command[2] == "package":
            assert notes.is_file()
            raise subprocess.CalledProcessError(1, command)

    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    monkeypatch.setattr(editor_package.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(editor_package.subprocess, "run", run)

    with pytest.raises(subprocess.CalledProcessError):
        editor_package.build_extension("1.2.3", "v1.2.3")

    assert [command[2] for command in commands] == ["build", "package"]
    assert not notes.exists()


@pytest.fixture
def recorded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Return a folder with a pair and the record of what built it."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    monkeypatch.setattr(editor_package, "commit", lambda: COMMIT)
    write_integration(tmp_path, "1.2.3")
    write_extension(tmp_path, "1.2.3")
    (tmp_path / "release.json").write_text(
        json.dumps(
            {
                "tag": "v1.2.3",
                "version": "1.2.3",
                "commit": COMMIT,
                "artifacts": {
                    name: editor_package.digest(tmp_path / name)
                    for name in ("spook.zip", "spook.vsix")
                },
            }
        )
    )
    return tmp_path


@pytest.mark.usefixtures("recorded")
def test_verify_record() -> None:
    """What was built is what gets signed."""
    editor_package.verify_record("v1.2.3")


@pytest.mark.usefixtures("recorded")
@pytest.mark.parametrize(
    ("change", "error"),
    [
        ("tag", "built for v1.2.3, not v1.2.4"),
        ("commit", "another commit"),
        ("digest", "spook.vsix is not the package"),
    ],
)
def test_verify_record_mismatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: str, error: str
) -> None:
    """A package that changed on the way, or came from elsewhere, must not ship."""
    tag = "v1.2.3"
    if change == "tag":
        tag = "v1.2.4"
    elif change == "commit":
        monkeypatch.setattr(editor_package, "commit", lambda: "1" * 40)
    else:
        (tmp_path / "spook.vsix").write_bytes(b"changed")
    with pytest.raises(ValueError, match=error):
        editor_package.verify_record(tag)


@pytest.mark.parametrize("tag", ["v6.1.0", "V6.1.0", "6.1.0"])
def test_changelog_tag(tag: str) -> None:
    """GitHub tags are case-sensitive even when the editor version is identical."""
    assert (
        "(https://github.com/frenck/spook/releases/tag/"
        f"{tag}?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)"
    ) in editor_package.changelog(tag)


@pytest.mark.parametrize(
    "tag",
    [
        "v5.0.0.beta1",
        "v6.1.0-rc1",
        "v6.1",
        "v6.1.0.0",
        "v6.01.0",
        "v٦.1.0",
        "latest",
        "",
    ],
)
def test_rejects_non_stable_tag(tag: str) -> None:
    """Prereleases and malformed tags have no release notes to link to."""
    with pytest.raises(ValueError, match="stable"):
        editor_package.changelog(tag)

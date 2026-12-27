"""Both packages must describe the release we intended to build."""

from __future__ import annotations

import json
import subprocess
import tarfile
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
    """Only a plain version is a stable release."""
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
    <Properties>{channel}</Properties>
  </Metadata>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default"
           Path="extension/dist/spook.png" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details"
           Path="extension/readme.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog"
           Path="extension/changelog.md" Addressable="true" />
  </Assets>
</PackageManifest>"""
PREVIEW = '<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="true" />'


def write_markdown(extension: ZipFile, version: str, without: str | None) -> None:
    """Add the listing and release notes unless a test replaces them."""
    if without != "readme.md":
        readme = (editor_package.EDITOR / "README.md").read_text()
        extension.writestr(
            "extension/readme.md",
            readme.replace(
                "](showcase/",
                f"](https://raw.githubusercontent.com/frenck/spook/v{version}/vscode/showcase/",
            ),
        )
    if without != "changelog.md":
        extension.writestr(
            "extension/changelog.md", editor_package.changelog(f"v{version}")
        )


def write_skill(extension: ZipFile, without: str | None) -> None:
    """Pack the same Markdown pages as the editor build."""
    skill = editor_package.ROOT / "plugins/spook/skills/home-assistant"
    for page in skill.rglob("*.md"):
        name = f"dist/skills/home-assistant/{page.relative_to(skill).as_posix()}"
        if name != without:
            extension.write(page, "extension/" + name)


def write_extension(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    tmp_path: Path,
    version: str,
    protocol: int = 1,
    *,
    release: str | None = None,
    beta: bool = False,
    without: str | None = None,
) -> None:
    """Write a VSIX like the one the build makes."""
    with ZipFile(tmp_path / "spook.vsix", "w") as extension:
        if without != "extension.vsixmanifest":
            extension.writestr(
                "extension.vsixmanifest",
                VSIX_MANIFEST.format(version=version, channel=PREVIEW if beta else ""),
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
        write_skill(extension, without)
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
            "agents/spook.agent.md",
            *(
                page.relative_to(editor_package.EDITOR).as_posix()
                for page in (editor_package.EDITOR / "workflows").glob("*/SKILL.md")
            ),
            *(
                entry["path"].removeprefix("./")
                for entry in manifest["contributes"]["chatInstructions"]
            ),
            "media/pass.svg",
            "media/fail.svg",
            "media/spook.svg",
            "media/home-assistant.svg",
            *(
                f"media/walkthrough/{page.name}"
                for page in (editor_package.EDITOR / "media/walkthrough").glob("*.md")
            ),
            "showcase/hallway.png",
            "media/icons.js",
            *(
                f"media/{ghost.name}"
                for kind in ("gif", "svg")
                for ghost in (editor_package.EDITOR / "media").glob(f"*-*.{kind}")
                if ghost.stem.endswith(("-dark", "-light"))
            ),
            "syntaxes/custom-template.tmLanguage.json",
            "syntaxes/jinja.tmLanguage.json",
            "syntaxes/jinja-language-configuration.json",
            "syntaxes/home-assistant.tmLanguage.json",
            "syntaxes/language-configuration.json",
        ):
            if name != without:
                extension.write(editor_package.EDITOR / name, "extension/" + name)
        write_markdown(extension, release or version, without)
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
        "dist/extension.js",
        "dist/themes/spook-light.json",
        "agents/spook.agent.md",
        "workflows/spook-design/SKILL.md",
        "dist/skills/home-assistant/SKILL.md",
        "dist/skills/home-assistant/workflows/design.md",
        "dist/skills/home-assistant/references/guide.md",
        "instructions/home-assistant.instructions.md",
        "instructions/automation.instructions.md",
        "media/pass.svg",
        "media/fail.svg",
        "media/spook.svg",
        "media/home-assistant.svg",
        "media/walkthrough/connect.md",
        "media/walkthrough/open.md",
        "media/walkthrough/open.nl.md",
        "media/walkthrough/change.md",
        "showcase/hallway.png",
        "media/walkthrough/save.md",
        "media/icons.js",
        "media/asleep-dark.gif",
        "media/celebrating-light.gif",
        "media/happy-dark.gif",
        "media/happy-dark.svg",
        "media/happy-light.gif",
        "media/happy-light.svg",
        "media/looking-dark.svg",
        "media/puzzled-light.svg",
        "syntaxes/custom-template.tmLanguage.json",
        "syntaxes/jinja.tmLanguage.json",
        "syntaxes/jinja-language-configuration.json",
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
    xml = VSIX_MANIFEST.format(version="1.2.3", channel="").replace(before, after)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match="Invalid VSIX identity"):
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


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
    xml = VSIX_MANIFEST.format(version="1.2.3", channel="").replace(before, after)
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match="Invalid VSIX icon"):
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


@pytest.mark.parametrize(
    ("kind", "name"), [("Details", "readme"), ("Changelog", "changelog")]
)
@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("{asset}", ""),
        ("{asset}", "{asset}{asset}"),
        ("</Metadata>", "{asset}</Metadata>"),
        ('Path="extension/{name}.md"', 'Path="other/{name}.md"'),
        (
            'Path="extension/{name}.md" Addressable="true"',
            'Path="extension/{name}.md" Addressable="false"',
        ),
    ],
)
def test_verify_markdown_asset(
    tmp_path: Path, kind: str, name: str, before: str, after: str
) -> None:
    """Require one addressable reference under Assets for each Marketplace tab."""
    write_extension(tmp_path, "1.2.3", without="extension.vsixmanifest")
    asset = (
        f'<Asset Type="Microsoft.VisualStudio.Services.Content.{kind}"\n'
        f'           Path="extension/{name}.md" Addressable="true" />'
    )
    xml = VSIX_MANIFEST.format(version="1.2.3", channel="").replace(
        before.format(asset=asset, name=name), after.format(asset=asset, name=name)
    )
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        archive.writestr("extension.vsixmanifest", xml)
        with pytest.raises(ValueError, match=f"Invalid VSIX {name} asset"):
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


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
        "contributes.chatAgents",
        "contributes.chatSkills",
        "contributes.chatInstructions",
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
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


@pytest.mark.parametrize(
    ("name", "content", "problem"),
    [
        ("dist/desktop.cjs", "", "Empty"),
        ("dist/spook.png", "other", "Incorrect VSIX icon"),
        ("dist/extension.js", "  ", "Empty"),
        ("dist/themes/spook-light.json", "{}", "Incorrect VSIX theme"),
        ("instructions/home-assistant.instructions.md", "stale", "Unexpected contents"),
        ("media/spook.svg", "other", "Unexpected contents"),
        ("syntaxes/jinja.tmLanguage.json", "{}", "Unexpected contents"),
        ("readme.md", "stale", "Incorrect VSIX readme"),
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
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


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
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


def test_verify_duplicate_extension_entry(tmp_path: Path) -> None:
    """Even a correct last copy of an entry can hide a different first copy."""
    write_extension(tmp_path, "1.2.3")
    with ZipFile(tmp_path / "spook.vsix", "a") as archive:
        with pytest.warns(UserWarning, match="Duplicate name"):
            archive.writestr("extension/dist/desktop.cjs", "another bundle")
        with pytest.raises(ValueError, match="Ambiguous path"):
            editor_package.verify_extension(archive, "1.2.3", tag="v1.2.3")


def test_beta_pair(checkout: Path) -> None:
    """A beta has a number of its own and links to the original tag."""
    write_integration(checkout, "1.2.0.beta1")
    write_extension(checkout, "1.1.1000001", release="1.2.0.beta1", beta=True)
    editor_package.verify("v1.2.0.beta1")
    write_extension(checkout, "1.2.0", beta=True)
    with pytest.raises(ValueError, match="Incorrect VSIX version"):
        editor_package.verify("v1.2.0.beta1")


@pytest.mark.parametrize(
    ("tag", "version", "beta"),
    [("v1.2.0.beta1", "1.1.1000001", False), ("v1.2.0", "1.2.0", True)],
)
def test_verify_channel(checkout: Path, tag: str, version: str, *, beta: bool) -> None:
    """A beta without its mark reaches everybody, and a release with it nobody."""
    release = tag.removeprefix("v")
    write_integration(checkout, release)
    write_extension(checkout, version, release=release, beta=beta)
    with pytest.raises(ValueError, match="pre-release channel"):
        editor_package.verify(tag)


def test_editor_version() -> None:
    """Stable releases keep their exact version, including patch releases."""
    assert editor_package.editor_version("v6.2.0.beta1") == "6.1.1000001"
    assert editor_package.editor_version("v6.2.0.beta100") == "6.1.1000100"
    assert editor_package.editor_version("v7.0.0.beta2") == "6.1000000.2"
    assert editor_package.editor_version("v6.2.1.beta1") is None
    assert editor_package.editor_version("v0.0.0.beta1") is None
    assert editor_package.editor_version("v6.2.0") == "6.2.0"
    assert editor_package.editor_version("v6.2.1") == "6.2.1"


@pytest.mark.parametrize("tag", ["6.2.0", "V6.2.0", "6.2.0.beta1", "V6.2.0.beta1"])
def test_integration_only_spelling(tag: str) -> None:
    """The rules on GitHub only protect tags that start with a small v."""
    assert editor_package.release_version(tag)
    assert editor_package.editor_version(tag) is None
    assert not editor_package.ships_stable_extension(tag)
    with pytest.raises(ValueError, match="Expected a stable or beta tag like v6"):
        editor_package.paired_versions(tag)


@pytest.mark.parametrize(
    ("tag", "stable"),
    [("v6.2.0", True), ("v6.2.0.beta1", False), ("v6.2.0.rc1", False)],
)
def test_ships_stable_extension(tag: str, *, stable: bool) -> None:
    """Only a plain version reaches everybody."""
    assert editor_package.ships_stable_extension(tag) is stable


def test_editor_versions_follow_the_releases() -> None:
    """A beta replaces the release before it, and the release replaces the beta."""
    releases = [
        "v6.1.0",
        "v6.1.9",
        "v6.2.0.beta1",
        "v6.2.0.beta2",
        "v6.2.0",
        "v6.2.1",
        "v7.0.0.beta1",
        "v7.0.0.beta11",
        "v7.0.0",
    ]
    versions = [
        tuple(map(int, str(editor_package.editor_version(tag)).split(".")))
        for tag in releases
    ]
    assert versions == sorted(set(versions))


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


@pytest.mark.parametrize(
    ("tag", "event", "marketplace"),
    [
        ("v1.2.3", "release", True),
        ("v1.2.0.beta1", "release", False),
        ("v1.2.3", "", False),
    ],
)
def test_build_extension_removes_changelog_on_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    tag: str,
    event: str,
    *,
    marketplace: bool,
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

    monkeypatch.setenv("GITHUB_EVENT_NAME", event)
    with pytest.raises(subprocess.CalledProcessError):
        editor_package.build_extension(editor_package.editor_version(tag), tag)

    assert ("--marketplace" in commands[0]) is marketplace
    assert ("--pre-release" in commands[1]) is ("beta" in tag)

    assert [command[2] for command in commands] == ["build", "package"]
    assert not notes.exists()


@pytest.fixture(name="recorded")
def recorded_fixture(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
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
                "editor_version": "1.2.3",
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


def write_archives(folder: Path, zip_commit: str, tar_commit: str) -> None:
    """Write Git's ZIP comment and global PAX comment independently."""
    name = "spook-1.2.3/README.md"
    with ZipFile(folder / "v1.2.3.zip", "w") as archive:
        archive.comment = zip_commit.encode()
        archive.writestr(name, b"release source")
    headers = {"comment": tar_commit} if tar_commit else {}
    with tarfile.open(folder / "v1.2.3.tar.gz", "w:gz", pax_headers=headers) as source:
        source.addfile(tarfile.TarInfo(name))


def test_verify_archives(recorded: Path) -> None:
    """Both GitHub source archives identify the checkout that built the pair."""
    write_archives(recorded, COMMIT, COMMIT)
    editor_package.verify_archives("v1.2.3")


def test_corrupt_source_zip(recorded: Path) -> None:
    """Keep the commit comment intact but change a stored entry."""
    write_archives(recorded, COMMIT, COMMIT)
    path = recorded / "v1.2.3.zip"
    path.write_bytes(path.read_bytes().replace(b"release source", b"changed source"))
    with pytest.raises(ValueError, match="corrupt source ZIP"):
        editor_package.verify_archives("v1.2.3")


def test_truncated_source_tarball(recorded: Path) -> None:
    """The PAX header and members can survive a missing gzip trailer."""
    write_archives(recorded, COMMIT, COMMIT)
    path = recorded / "v1.2.3.tar.gz"
    path.write_bytes(path.read_bytes()[:-8])
    with pytest.raises(EOFError):
        editor_package.verify_archives("v1.2.3")


@pytest.mark.parametrize(
    ("zip_commit", "tar_commit"),
    [(COMMIT, "1" * 40), ("1" * 40, COMMIT), (COMMIT, ""), ("", COMMIT)],
)
def test_verify_archive_commit(
    recorded: Path, zip_commit: str, tar_commit: str
) -> None:
    """Either missing or moved source revision must stop signing."""
    write_archives(recorded, zip_commit, tar_commit)
    with pytest.raises(ValueError, match="commit"):
        editor_package.verify_archives("v1.2.3")


@pytest.mark.usefixtures("recorded")
def test_verify_archives_rejects_invalid_tag() -> None:
    """Reject a non-release tag before looking for archives."""
    with pytest.raises(ValueError, match="stable"):
        editor_package.verify_archives("latest")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "# Changelog\n\n## Unreleased\n\nNew.\n\n## 6.0.0\n\nOld.\n",
            ["# Changelog", "## 6.1.0", "[Release notes", "New.", "## 6.0.0", "Old."],
        ),
        (
            "# Changelog\n\n## 6.0.0\n\nOld.\n",
            ["# Changelog", "## 6.1.0", "[Release notes", "## 6.0.0", "Old."],
        ),
    ],
)
def test_changelog_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, text: str, expected: list[str]
) -> None:
    """The released version heads the changelog, also without anything new in it."""
    monkeypatch.setattr(editor_package, "EDITOR", tmp_path)
    (tmp_path / "CHANGELOG.md").write_text(text)
    blocks = editor_package.changelog("v6.1.0").strip().split("\n\n")
    assert all(
        block.startswith(start) for block, start in zip(blocks, expected, strict=True)
    )


def test_changelog_source() -> None:
    """What the extension does stands in the changelog of the checkout."""
    text = (editor_package.EDITOR / "CHANGELOG.md").read_text()
    assert text.startswith("# Changelog\n")
    assert text.count(editor_package.UNRELEASED) <= 1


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
        "v5.0.0.beta0",
        "v5.0.0.beta01",
        "v6.1.0-rc1",
        "v6.1",
        "v6.1.0.0",
        "v6.01.0",
        "v٦.1.0",
        "latest",
        "",
    ],
)
def test_rejects_unsupported_tag(tag: str) -> None:
    """Unsupported and malformed tags have no release notes to link to."""
    with pytest.raises(ValueError, match="stable"):
        editor_package.changelog(tag)

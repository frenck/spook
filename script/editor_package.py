"""Build and inspect a Spook release pair without publishing it.

A stable release ships two packages from one commit: the integration zip and
the VS Code extension. This script is the one place that builds, checks and
records them. The release workflow runs it once, in a job with nothing but
read access, and every later job only inspects what that job produced.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SPOOK = ROOT / "custom_components/spook"
EDITOR = ROOT / "vscode"
DIST = EDITOR / "dist"
CONTRACT = SPOOK / "ectoplasms/spook/editor/contract.json"

EXCLUDE = ("__pycache__", "*.pyc", "*.zip")
INTEGRATION = "spook.zip"
EXTENSION = "spook.vsix"
ICON = "dist/spook.png"
RECORD = "release.json"

# What Home Assistant is told to load has to be in the zip, at the path Spook
# serves it from. The panel links its stylesheet, which links the fonts: a
# panel without them looks broken, not empty. The compressed copies too: Home
# Assistant compresses nothing itself.
INTEGRATION_FILES = (
    "static/dashboard/spook.js",
    "static/dashboard/spook.js.br",
    "static/panel/spook-panel.js",
    "static/panel/spook-panel.css",
    # A link to design/icons/keywords: it has to be followed into the zip, as
    # the icon search falls back to English without a word when it is not.
    "icon_sets/keywords/nl.json",
)
INTEGRATION_PATTERNS = (r"static/panel/assets/figtree-latin-wght-normal-[^/]+\.woff2",)


def stable_version(tag: str) -> str | None:
    """Return the version of a stable tag, or nothing for any other tag.

    Spook tags its prereleases like `v5.0.0.beta1`. Those are not a version
    the VS Code Marketplace accepts, so they never get this treatment.
    """
    version = tag.lower().removeprefix("v")
    if re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
        return version
    return None


def contract() -> dict[str, int | str]:
    """Derive the editor requirement from the project's installation metadata."""
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    (minimum,) = (
        dep.removeprefix("homeassistant>=")
        for dep in project["dependencies"]
        if dep.startswith("homeassistant>=")
    )
    if minimum != json.loads((ROOT / "hacs.json").read_text())["homeassistant"]:
        msg = "Home Assistant requirements disagree in pyproject.toml and hacs.json"
        raise ValueError(msg)
    return {"protocol_min": 1, "protocol_max": 1, "homeassistant_min": minimum}


def commit() -> str:
    """Return the commit the packages are built from."""
    git = shutil.which("git")
    if not git:
        msg = "git is required"
        raise RuntimeError(msg)
    return subprocess.run(  # noqa: S603
        [git, "rev-parse", "HEAD"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def digest(path: Path) -> str:
    """Return the SHA-256 of a file."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def changelog(tag: str) -> str:
    """Point the editor's Changelog tab at the shared GitHub release."""
    version = stable_version(tag)
    if version is None:
        msg = "Expected a stable release tag"
        raise ValueError(msg)
    return (
        f"# Spook {version}\n\n"
        f"[Release notes for the Home Assistant integration and VS Code extension]"
        f"(https://github.com/frenck/spook/releases/tag/{tag}"
        "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)\n"
    )


def build_extension(version: str, tag: str) -> None:
    """Build the VSIX with the version of this release."""
    npm = shutil.which("npm")
    if not npm:
        msg = "npm is required"
        raise RuntimeError(msg)
    subprocess.run([npm, "run", "build"], cwd=EDITOR, check=True)  # noqa: S603
    notes = DIST / "CHANGELOG.md"
    notes.write_text(changelog(tag), encoding="utf-8")
    try:
        subprocess.run(  # noqa: S603
            [
                npm,
                "run",
                "package",
                "--",
                version,
                "--changelog-path",
                "dist/CHANGELOG.md",
                "--out",
                str(DIST / EXTENSION),
            ],
            cwd=EDITOR,
            check=True,
        )
    finally:
        notes.unlink(missing_ok=True)


def stage_integration(stage: Path, version: str, *exclude: str) -> None:
    """Follow symlinks and stamp the manifests without touching the checkout."""
    shutil.copytree(SPOOK, stage, ignore=shutil.ignore_patterns(*EXCLUDE, *exclude))
    for path in [stage / "manifest.json", *stage.glob("integrations/*/manifest.json")]:
        manifest = json.loads(path.read_text())
        manifest["version"] = version
        path.write_text(json.dumps(manifest, indent=2) + "\n")


def build_integration(version: str) -> None:
    """Package the integration and its built frontends."""
    with TemporaryDirectory() as temp:
        stage = Path(temp) / "spook"
        stage_integration(stage, version)
        DIST.mkdir(parents=True, exist_ok=True)
        shutil.make_archive(str(DIST / Path(INTEGRATION).stem), "zip", stage)


def package(tag: str) -> None:
    """Build both packages, inspect them and record what was built."""
    version = stable_version(tag)
    if version is None:
        msg = f"Expected a stable tag like v6.1.1, got {tag}"
        raise ValueError(msg)
    if json.loads(CONTRACT.read_text()) != contract():
        msg = "Run python3 script/editor_package.py --generate"
        raise ValueError(msg)
    if not (SPOOK / "static/panel/spook-panel.js").is_file():
        msg = "Run npm run build:release in frontend first"
        raise ValueError(msg)

    build_extension(version, tag)
    build_integration(version)
    verify(tag)

    record = {
        "tag": tag,
        "version": version,
        "commit": commit(),
        "artifacts": {name: digest(DIST / name) for name in (INTEGRATION, EXTENSION)},
    }
    (DIST / RECORD).write_text(json.dumps(record, indent=2) + "\n")


def verify_frontends(integration: ZipFile) -> None:
    """Check that the zip carries everything Home Assistant is told to load."""
    names = set(integration.namelist())
    for name in INTEGRATION_FILES:
        if name not in names:
            msg = f"Missing {name} in {INTEGRATION}"
            raise ValueError(msg)
    for pattern in INTEGRATION_PATTERNS:
        if not any(re.fullmatch(pattern, name) for name in names):
            msg = f"Missing {pattern} in {INTEGRATION}"
            raise ValueError(msg)


def verify_sources(integration: ZipFile, version: str) -> None:
    """Compare every non-generated file with the signing job's own checkout."""
    remaining: set[str] = set()
    for entry in integration.infolist():
        name = entry.filename
        if entry.is_dir():
            continue
        if (
            name in remaining
            or Path(name).as_posix() != name
            or ".." in Path(name).parts
        ):
            msg = f"Ambiguous path in {INTEGRATION}: {name}"
            raise ValueError(msg)
        remaining.add(name)

    with TemporaryDirectory() as temp:
        stage = Path(temp) / "spook"
        stage_integration(stage, version, "static")
        for path in stage.rglob("*"):
            if not path.is_file():
                continue
            name = path.relative_to(stage).as_posix()
            if name not in remaining:
                msg = f"Missing {name} in {INTEGRATION}"
                raise ValueError(msg)
            if integration.read(name) != path.read_bytes():
                msg = f"Unexpected contents of {name} in {INTEGRATION}"
                raise ValueError(msg)
            remaining.remove(name)

    for name in remaining:
        if not name.startswith(
            ("static/dashboard/", "static/panel/")
        ) or not name.endswith((".js", ".css", ".woff2", ".json", ".br", ".gz")):
            msg = f"Unexpected file in {INTEGRATION}: {name}"
            raise ValueError(msg)


def verify_extension_paths(extension: ZipFile) -> None:
    """Reject paths that can extract to the same file on another host."""
    seen: set[str] = set()
    files: set[str] = set()
    for entry in extension.infolist():
        name = entry.filename.removesuffix("/")
        key = unicodedata.normalize("NFC", name).casefold()
        if (
            key in seen
            or entry.orig_filename != entry.filename
            or "\\" in name
            or ":" in name
            or any(not part or part.endswith((".", " ")) for part in name.split("/"))
        ):
            msg = f"Ambiguous path in {EXTENSION}: {entry.filename}"
            raise ValueError(msg)
        seen.add(key)
        if not entry.is_dir():
            files.add(key)
    for name in seen:
        if any(str(parent) in files for parent in PurePosixPath(name).parents):
            msg = f"Ambiguous path in {EXTENSION}: {name}"
            raise ValueError(msg)


def extension_file(extension: ZipFile, path: str) -> bytes:
    """Read a required, nonempty VSIX file."""
    name = path.removeprefix("./")
    try:
        content = extension.read("extension/" + name)
    except KeyError as err:
        msg = f"Missing {name} in {EXTENSION}"
        raise ValueError(msg) from err
    if not content.strip():
        msg = f"Empty {name} in {EXTENSION}"
        raise ValueError(msg)
    return content


def verify_icon(root: ET.Element, ns: str) -> None:
    """Require the same icon in Marketplace metadata and its addressable asset."""
    path = f"extension/{ICON}"
    icon = root.find(f"{ns}Metadata/{ns}Icon")
    if (
        icon is None
        or root.findall(".//{*}Icon") != [icon]
        or icon.text != path
        or len(icon)
    ):
        msg = "Invalid VSIX icon metadata"
        raise ValueError(msg)

    kind = "Microsoft.VisualStudio.Services.Icons.Default"
    asset = root.find(f"{ns}Assets/{ns}Asset[@Type='{kind}']")
    if (
        asset is None
        or len(root.findall("{*}Assets")) != 1
        or root.findall(f".//{{*}}Asset[@Type='{kind}']") != [asset]
        or asset.get("Path") != path
        or asset.get("Addressable") != "true"
    ):
        msg = "Invalid VSIX icon asset"
        raise ValueError(msg)


def verify_identity(extension: ZipFile, expected: dict[str, str]) -> None:
    """Require the single VSIX identity emitted by vsce for this release."""
    limit = 64 * 1024
    try:
        with extension.open("extension.vsixmanifest") as manifest:
            data = manifest.read(limit + 1)
    except KeyError as err:
        msg = f"Missing extension.vsixmanifest in {EXTENSION}"
        raise ValueError(msg) from err

    # vsce emits small UTF-8 documents without DTDs or entity declarations.
    msg = "Invalid VSIX identity"
    if len(data) > limit or b"\0" in data or b"<!" in data:
        raise ValueError(msg)
    try:
        root = ET.fromstring(data.decode("utf-8"))  # noqa: S314
    except (UnicodeDecodeError, ET.ParseError) as err:
        raise ValueError(msg) from err

    ns = "{http://schemas.microsoft.com/developer/vsx-schema/2011}"
    identity = root.find(f"{ns}Metadata/{ns}Identity")
    if (
        root.tag != f"{ns}PackageManifest"
        or identity is None
        or len(root.findall("{*}Metadata")) != 1
        or root.findall(".//{*}Identity") != [identity]
    ):
        raise ValueError(msg)
    attributes = dict(identity.attrib)
    attributes.pop("Language", None)
    if attributes != expected:
        raise ValueError(msg)
    verify_icon(root, ns)
    kind = "Microsoft.VisualStudio.Services.Content.Changelog"
    assets = root.findall(f"{ns}Assets/{ns}Asset[@Type='{kind}']")
    if (
        len(assets) != 1
        or assets[0].get("Path") != "extension/changelog.md"
        or assets[0].get("Addressable") != "true"
    ):
        msg = "Invalid VSIX changelog asset"
        raise ValueError(msg)


def verify_changelog(extension: ZipFile, tag: str) -> None:
    """Check that the Changelog tab points to this exact tag."""
    if extension_file(extension, "changelog.md") != changelog(tag).encode():
        msg = "Incorrect VSIX changelog"
        raise ValueError(msg)


def verify_extension(
    extension: ZipFile, version: str, *, tag: str | None = None
) -> None:
    """Check the stamped manifest and every asset the editor depends on."""
    verify_extension_paths(extension)

    manifest = json.loads(extension_file(extension, "package.json"))
    source = json.loads((EDITOR / "package.json").read_text())
    source["version"] = version
    if not isinstance(manifest, dict) or manifest.get("version") != version:
        msg = "Incorrect VSIX version"
        raise ValueError(msg)
    if manifest != source:
        msg = "Incorrect VSIX manifest: expected package.json with the release version"
        raise ValueError(msg)
    verify_identity(
        extension,
        {"Id": source["name"], "Publisher": source["publisher"], "Version": version},
    )
    verify_changelog(extension, tag or f"v{version}")
    brand = ROOT / "custom_components/spook/brand/icon.png"
    if (
        source.get("icon") != ICON
        or extension_file(extension, ICON) != brand.read_bytes()
    ):
        msg = f"Incorrect VSIX icon: expected {ICON} to match Spook's brand icon"
        raise ValueError(msg)
    for host in ("main", "browser"):
        extension_file(extension, source[host])

    contributes = source["contributes"]
    # Themes are generated in the build job, absent from the signing checkout.
    for theme in contributes["themes"]:
        data = json.loads(extension_file(extension, theme["path"]))
        theme_mode = "light" if theme["uiTheme"] in {"vs", "hc-light"} else "dark"
        if (
            not isinstance(data, dict)
            or data.get("name") != theme["label"]
            or data.get("type") != theme_mode
            or not isinstance(data.get("colors"), dict)
            or not data["colors"]
        ):
            msg = f"Incorrect VSIX theme: {theme['path']}"
            raise ValueError(msg)

    media = {"media/pass.svg", "media/fail.svg", "media/icons.css", "media/icons.js"}
    media.update(
        step["media"]["markdown"]
        for walkthrough in contributes["walkthroughs"]
        for step in walkthrough["steps"]
    )
    media.update(grammar["path"] for grammar in contributes["grammars"])
    media.update(language["configuration"] for language in contributes["languages"])
    for views in contributes["viewsContainers"].values():
        media.update(view["icon"] for view in views)
    for name in media:
        if extension_file(extension, name) != (EDITOR / name).read_bytes():
            msg = f"Unexpected contents of {name} in {EXTENSION}"
            raise ValueError(msg)


def verify(tag: str) -> None:
    """Inspect what each host actually installs."""
    version = stable_version(tag)
    if version is None:
        msg = f"Expected a stable tag like v6.1.1, got {tag}"
        raise ValueError(msg)
    with (
        ZipFile(DIST / INTEGRATION) as integration,
        ZipFile(DIST / EXTENSION) as extension,
    ):
        verify_sources(integration, version)
        verify_frontends(integration)
        verify_extension(extension, version, tag=tag)
        server = json.loads(integration.read("ectoplasms/spook/editor/contract.json"))
        client = json.loads(extension.read("extension/dist/contract.json"))
        expected = contract()
        if any(
            data != expected
            or any(
                type(data[key]) is not type(value) for key, value in expected.items()
            )
            for data in (server, client)
        ):
            msg = "Packaged editor contracts disagree"
            raise ValueError(msg)


def verify_record(tag: str) -> None:
    """Check that the files are the ones the build recorded, for this commit.

    The job that signs and uploads the release did not build the packages. It
    runs this on what it was handed, so a package that changed on the way, or
    came from another commit, never ships.
    """
    record = json.loads((DIST / RECORD).read_text())
    if record["tag"] != tag or record["version"] != stable_version(tag):
        msg = f"The packages were built for {record['tag']}, not {tag}"
        raise ValueError(msg)
    if record["commit"] != commit():
        msg = "The packages were built from another commit"
        raise ValueError(msg)
    for name in (INTEGRATION, EXTENSION):
        if record["artifacts"][name] != digest(DIST / name):
            msg = f"{name} is not the package that was built"
            raise ValueError(msg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--generate", action="store_true", help="Update the integration contract"
    )
    mode.add_argument(
        "--classify",
        metavar="TAG",
        help="Say whether a tag is stable, as lines for $GITHUB_OUTPUT",
    )
    mode.add_argument(
        "--verify",
        metavar="TAG",
        help="Inspect the packages already in vscode/dist, build nothing",
    )
    mode.add_argument("tag", nargs="?", help="Build and inspect a stable tag")
    args = parser.parse_args()
    if args.generate:
        CONTRACT.write_text(json.dumps(contract(), indent=2) + "\n")
    elif args.classify:
        found = stable_version(args.classify)
        sys.stdout.write(f"stable={'false' if found is None else 'true'}\n")
        sys.stdout.write(f"version={found or ''}\n")
    elif args.verify:
        verify(args.verify)
        verify_record(args.verify)
    else:
        if stable_version(args.tag) is None:
            parser.error("Expected a stable tag like v6.1.1")
        package(args.tag)

"""Build and inspect a Spook release pair without publishing it.

A stable or beta release ships two packages from one commit: the integration zip and
the VS Code extension. This script is the one place that builds, checks and
records them. The release workflow runs it once, in a job with nothing but
read access, and every later job only inspects what that job produced.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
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

# Higher than a minor or patch number of a release will ever get.
BETA_OFFSET = 1_000_000

# The heading in vscode/CHANGELOG.md that packaging replaces with the version.
UNRELEASED = "## Unreleased\n"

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
    """Return a plain three-part version, without a tag prefix."""
    version = tag.lower().removeprefix("v")
    if re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
        return version
    return None


def release_version(tag: str) -> str | None:
    """Keep the Home Assistant version intact, including Spook's beta suffix."""
    base, separator, beta = tag.lower().partition(".beta")
    version = stable_version(base)
    if not version or (separator and not re.fullmatch(r"[1-9][0-9]*", beta)):
        return None
    return version + separator + beta


def editor_version(tag: str) -> str | None:
    """Give the extension a version the Marketplace accepts.

    A stable release keeps its own. The Marketplace takes three plain numbers
    and nothing else, so a beta needs one of its own: above every release that
    came before, below the release it leads to. For 6.2.0.beta1 that is
    6.1.1000001, and for 7.0.0.beta1 it is 6.1000000.1. VS Code then moves
    somebody from the beta to the release without being asked.

    A beta of a patch release has no number left to sit on: nothing fits
    between 6.2.0 and 6.2.1.

    Only a tag like v6.2.0 ships the extension, as the rules on GitHub that
    protect releases match on that v. Under 6.2.0 or V6.2.0, the integration
    ships alone.
    """
    version = release_version(tag)
    if version is None or not tag.startswith("v"):
        return None
    base, _, beta = version.partition(".beta")
    if not beta:
        return base
    major, minor, patch = map(int, base.split("."))
    if patch:
        return None
    if minor:
        return f"{major}.{minor - 1}.{BETA_OFFSET + int(beta)}"
    return f"{major - 1}.{BETA_OFFSET}.{beta}" if major else None


def ships_stable_extension(tag: str) -> bool:
    """Say whether everybody gets the extension of this tag, and not only testers."""
    return stable_version(tag) is not None and editor_version(tag) is not None


def paired_versions(tag: str) -> tuple[str, str]:
    """Return the versions of the integration and the extension of a release."""
    version = release_version(tag)
    editor = editor_version(tag)
    if version is None or editor is None:
        msg = f"Expected a stable or beta tag like v6.1.1 or v6.2.0.beta1, got {tag}"
        raise ValueError(msg)
    return version, editor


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
    """Fill in the version for the editor's Changelog tab.

    A release that has nothing under Unreleased still gets its own heading, with
    the link to what changed in the integration and the extension.
    """
    version = release_version(tag)
    if version is None:
        msg = "Expected a stable or beta release tag"
        raise ValueError(msg)
    release = (
        f"## {version}\n\n"
        f"[Release notes for the Home Assistant integration and VS Code extension]"
        f"(https://github.com/frenck/spook/releases/tag/{tag}"
        "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)\n"
    )
    text = (EDITOR / "CHANGELOG.md").read_text(encoding="utf-8")
    if UNRELEASED in text:
        return text.replace(UNRELEASED, release, 1)
    title, heading, older = text.partition("\n## ")
    return f"{title}\n{release}{heading}{older}"


def image_base(tag: str) -> str:
    """Resolve listing screenshots against the same release as the VSIX."""
    if release_version(tag) is None:
        msg = "Expected a stable or beta release tag"
        raise ValueError(msg)
    return f"https://raw.githubusercontent.com/frenck/spook/{tag}/vscode/"


def build_extension(version: str, tag: str) -> None:
    """Build the VSIX with the version of this release."""
    npm = shutil.which("npm")
    if not npm:
        msg = "npm is required"
        raise RuntimeError(msg)
    build = [npm, "run", "build"]
    # Only the desktop bundle from a stable GitHub release invites reviews.
    if stable_version(tag) and os.environ.get("GITHUB_EVENT_NAME") == "release":
        build.extend(["--", "--marketplace"])
    subprocess.run(build, cwd=EDITOR, check=True)  # noqa: S603
    # The Marketplace and VS Code read the channel from this mark, not from the
    # version.
    channel = [] if stable_version(tag) else ["--pre-release"]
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
                "--baseImagesUrl",
                image_base(tag),
                "--changelog-path",
                "dist/CHANGELOG.md",
                "--out",
                str(DIST / EXTENSION),
                *channel,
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
    version, editor = paired_versions(tag)
    if json.loads(CONTRACT.read_text()) != contract():
        msg = "Run python3 script/editor_package.py --generate"
        raise ValueError(msg)
    if not (SPOOK / "static/panel/spook-panel.js").is_file():
        msg = "Run npm run build:release in frontend first"
        raise ValueError(msg)

    build_extension(editor, tag)
    build_integration(version)
    verify(tag)

    record = {
        "tag": tag,
        "version": version,
        "editor_version": editor,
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


def verify_identity(
    extension: ZipFile, expected: dict[str, str], *, beta: bool
) -> None:
    """Require the single VSIX identity and channel of this release."""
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
    markers = [
        marker.get("Value")
        for marker in root.findall(
            f"{ns}Metadata/{ns}Properties/{ns}Property[@Id='Microsoft.VisualStudio.Code.PreRelease']"
        )
    ]
    if markers != (["true"] if beta else []):
        msg = "Incorrect VSIX pre-release channel"
        raise ValueError(msg)
    verify_icon(root, ns)
    verify_listing_assets(root, ns)


def verify_listing_assets(root: ET.Element, ns: str) -> None:
    """Require one unambiguous asset per public listing tab."""
    for tab, name in (("Details", "readme"), ("Changelog", "changelog")):
        kind = f"Microsoft.VisualStudio.Services.Content.{tab}"
        assets = root.findall(f"{ns}Assets/{ns}Asset[@Type='{kind}']")
        if (
            len(assets) != 1
            or root.findall(f".//{{*}}Asset[@Type='{kind}']") != assets
            or assets[0].get("Path") != f"extension/{name}.md"
            or assets[0].get("Addressable") != "true"
        ):
            msg = f"Invalid VSIX {name} asset"
            raise ValueError(msg)


def verify_listing(extension: ZipFile, tag: str) -> None:
    """Match the Details tab to this checkout and the Changelog to this tag."""
    expected = (
        (EDITOR / "README.md")
        .read_bytes()
        .replace(b"](showcase/", b"](" + image_base(tag).encode() + b"showcase/")
    )
    if extension_file(extension, "readme.md") != expected:
        msg = "Incorrect VSIX readme"
        raise ValueError(msg)
    if extension_file(extension, "changelog.md") != changelog(tag).encode():
        msg = "Incorrect VSIX changelog"
        raise ValueError(msg)


def verify_skill(extension: ZipFile, skills: list[dict[str, str]]) -> None:
    """Check that the standalone skill and all its linked pages shipped together."""
    source = ROOT / "plugins/spook/skills/home-assistant"
    directory = "dist/skills/home-assistant"
    if not skills or skills[0]["path"] != f"./{directory}/SKILL.md":
        msg = "Incorrect VSIX Home Assistant skill path"
        raise ValueError(msg)
    if not (source / "SKILL.md").is_file():
        msg = "Missing Home Assistant skill source"
        raise ValueError(msg)
    for page in source.rglob("*.md"):
        name = f"{directory}/{page.relative_to(source).as_posix()}"
        if extension_file(extension, name) != page.read_bytes():
            msg = f"Incorrect VSIX skill page: {name}"
            raise ValueError(msg)


def walkthrough_files(walkthroughs: list[dict]) -> set[str]:
    """Resolve localized Markdown paths just as VS Code does."""
    media: set[str] = set()
    for catalog in EDITOR.glob("package.nls*.json"):
        strings = json.loads(catalog.read_text(encoding="utf-8"))
        media.update(
            strings[step["media"]["markdown"].strip("%")]
            if "markdown" in step["media"]
            else step["media"]["image"]
            for walkthrough in walkthroughs
            for step in walkthrough["steps"]
        )
    return media


def verify_extension(extension: ZipFile, version: str, *, tag: str) -> None:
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
        beta=stable_version(tag) is None,
    )
    verify_listing(extension, tag)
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
    verify_skill(extension, contributes["chatSkills"])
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

    media = {"media/pass.svg", "media/fail.svg", "media/icons.js"}
    # A page of the tour shows it, and the manifest only names the page.
    media.add("showcase/hallway.png")
    media.update(
        f"media/{mood}-{mode}.{kind}"
        for mood in ("asleep", "celebrating", "happy", "looking", "puzzled")
        for mode in ("light", "dark")
        for kind in ("gif", "svg")
    )
    media.update(walkthrough_files(contributes["walkthroughs"]))
    media.update(item["path"] for item in contributes["chatInstructions"])
    media.update(item["path"] for item in contributes["chatAgents"])
    media.update(item["path"] for item in contributes["chatSkills"][1:])
    media.update(grammar["path"] for grammar in contributes["grammars"])
    media.update(
        language["configuration"]
        for language in contributes["languages"]
        if "configuration" in language
    )
    for views in contributes["viewsContainers"].values():
        media.update(view["icon"] for view in views)
    for name in media:
        if extension_file(extension, name) != (EDITOR / name).read_bytes():
            msg = f"Unexpected contents of {name} in {EXTENSION}"
            raise ValueError(msg)


def verify(tag: str) -> None:
    """Inspect what each host actually installs."""
    version, editor = paired_versions(tag)
    with (
        ZipFile(DIST / INTEGRATION) as integration,
        ZipFile(DIST / EXTENSION) as extension,
    ):
        verify_sources(integration, version)
        verify_frontends(integration)
        verify_extension(extension, editor, tag=tag)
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
    if (
        record["tag"] != tag
        or record["version"] != release_version(tag)
        or record["editor_version"] != editor_version(tag)
    ):
        msg = f"The packages were built for {record['tag']}, not {tag}"
        raise ValueError(msg)
    if record["commit"] != commit():
        msg = "The packages were built from another commit"
        raise ValueError(msg)
    for name in (INTEGRATION, EXTENSION):
        if record["artifacts"][name] != digest(DIST / name):
            msg = f"{name} is not the package that was built"
            raise ValueError(msg)


def verify_archives(tag: str) -> None:
    """Check GitHub's tag archives against the tested checkout before signing."""
    if release_version(tag) is None:
        msg = "Expected a stable or beta tag for source archives"
        raise ValueError(msg)
    expected = commit()
    # Git records the commit in the ZIP comment and the global PAX header.
    # A tag could have moved between checkout and either download.
    with ZipFile(DIST / f"{tag}.zip") as archive:
        if archive.comment != expected.encode():
            msg = "Source ZIP commit differs from the tested checkout"
            raise ValueError(msg)
        if not archive.infolist() or archive.testzip() is not None:
            msg = "Empty or corrupt source ZIP"
            raise ValueError(msg)
    with gzip.open(DIST / f"{tag}.tar.gz", "rb") as stream:
        with tarfile.open(fileobj=stream, mode="r:") as source:
            if source.pax_headers.get("comment") != expected:
                msg = "Source tarball commit differs from the tested checkout"
                raise ValueError(msg)
            if not source.getmembers():
                msg = "Empty source tarball"
                raise ValueError(msg)
        # Tar ends before the gzip trailer. Read through it to check the CRC.
        while stream.read(1024 * 1024):
            pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--generate", action="store_true", help="Update the integration contract"
    )
    mode.add_argument(
        "--classify",
        metavar="TAG",
        help="Say whether a tag ships both packages, as lines for $GITHUB_OUTPUT",
    )
    mode.add_argument(
        "--verify",
        metavar="TAG",
        help="Inspect the packages already in vscode/dist, build nothing",
    )
    mode.add_argument(
        "--verify-archives", metavar="TAG", help="Inspect GitHub source archives"
    )
    mode.add_argument("tag", nargs="?", help="Build and inspect a stable or beta tag")
    args = parser.parse_args()
    if args.generate:
        CONTRACT.write_text(json.dumps(contract(), indent=2) + "\n")
    elif args.classify:
        # Without a version for the extension, the integration ships alone.
        found = (
            release_version(args.classify) if editor_version(args.classify) else None
        )
        stable = ships_stable_extension(args.classify)
        sys.stdout.write(f"stable={str(stable).lower()}\n")
        sys.stdout.write(f"paired={'false' if found is None else 'true'}\n")
        sys.stdout.write(f"version={found or ''}\n")
    elif args.verify_archives:
        verify_archives(args.verify_archives)
    elif args.verify:
        verify(args.verify)
        verify_record(args.verify)
    else:
        if editor_version(args.tag) is None:
            parser.error("Expected a stable or beta tag like v6.1.1 or v6.2.0.beta1")
        package(args.tag)

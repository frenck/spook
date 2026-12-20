"""Stage a separate Studio Code Server app from a verified Spook release."""

from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import shutil
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from script import editor_package as release

STUDIO = "1f03c02cf71736c00b9b8ac919e3bd847fb5713d"
SHA256 = "1b542e2efaad95d60c5259e29a97d10f4348c95dc63f4bd2a925d636b5fb9d9c"
BUILTINS = "rootfs/usr/local/lib/code-server/lib/vscode/extensions"
SETTINGS = "rootfs/root/.code-server/settings.json"


def _preview_config(text: str, version: str) -> str:
    """Require each top-level identity line exactly once before changing it."""
    replacements = {
        "name: Studio Code Server": "name: Studio Code Server (Spook preview)",
        "slug: vscode": "slug: spook_studio_preview\nboot: manual",
        "version: dev": f"version: {version}",
    }
    lines = text.splitlines()
    identity = [
        line
        for line in lines
        if line.partition(":")[0].rstrip().strip("'\"")
        in {"name", "slug", "version", "boot"}
    ]
    if (
        sorted(identity) != sorted(replacements)
        or release.stable_version(version) != version
    ):
        msg = "Unexpected Studio app identity, boot setting or version"
        raise ValueError(msg)
    return "\n".join(replacements.get(line, line) for line in lines) + "\n"


def _preview_extensions(text: str) -> str:
    """Remove only the pinned extension that owns Home Assistant YAML."""
    old = "keesschollaart.vscode-home-assistant#2.2.0"
    lines = text.splitlines()
    conflicts = [
        line
        for line in lines
        if line.partition("#")[0].strip().lower()
        in {"keesschollaart.vscode-home-assistant", "frenck.spook"}
    ]
    if conflicts != [old]:
        msg = "Unexpected Studio extension list"
        raise ValueError(msg)
    lines.remove(old)
    return "\n".join(lines) + "\n"


def configure(app: Path, version: str) -> None:
    """Give the preview its own app storage and fresh-profile defaults."""
    config = app / "config.yaml"
    extensions = app / "vscode.extensions"
    settings = app / SETTINGS
    # A new upstream pin must still match all three files before writing any.
    preview = _preview_config(config.read_text(), version)
    remaining = _preview_extensions(extensions.read_text())
    data = json.loads(settings.read_text())
    patterns = (
        "configuration.yaml",
        "automations.yaml",
        "scripts.yaml",
        "scenes.yaml",
        "**/packages/**/*.yaml",
        "**/blueprints/**/*.yaml",
    )
    if not isinstance(data, dict):
        msg = "Unexpected Studio settings document"
        raise TypeError(msg)
    associations = data.get("files.associations")
    tags = data.get("yaml.customTags")
    if (
        not isinstance(associations, dict)
        or associations.get("*.yaml") != "home-assistant"
        or any(pattern in associations for pattern in patterns)
    ):
        msg = "Unexpected Studio YAML settings for file associations"
        raise ValueError(msg)
    if (
        not isinstance(data.get("[home-assistant]"), dict)
        or not isinstance(data.get("[yaml]"), dict)
        or "[spook-yaml]" in data
        or not isinstance(tags, list)
        or any(
            not isinstance(tag, str) or tag.split()[:1] == ["!input"] for tag in tags
        )
    ):
        msg = "Unexpected Studio YAML settings"
        raise ValueError(msg)
    del data["[home-assistant]"]
    del associations["*.yaml"]
    for pattern in patterns:
        associations[pattern] = "spook-yaml"
    data["[spook-yaml]"] = {**data["[yaml]"], "editor.defaultFormatter": "frenck.spook"}
    tags.append("!input scalar")
    config.write_text(preview)
    extensions.write_text(remaining)
    settings.write_text(json.dumps(data, indent=2) + "\n")


def bundle(app: Path, version: str) -> None:
    """Use the app's COPY rootfs step instead of the Marketplace install loop."""
    target = app / BUILTINS / f"frenck.spook-{version}"
    with ZipFile(release.DIST / release.EXTENSION) as archive:
        release.verify_extension_paths(archive)
        for entry in archive.infolist():
            if entry.is_dir() or not entry.filename.startswith("extension/"):
                continue
            path = target / entry.filename.removeprefix("extension/")
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, path.open("xb") as output:
                shutil.copyfileobj(source, output)


def stage(tag: str, archive: Path, output: Path) -> None:
    """Create a new local build context without touching either installed app."""
    release.verify_record(tag)
    release.verify(tag)
    version = release.stable_version(tag)
    content = archive.read_bytes()
    if not version or hashlib.sha256(content).hexdigest() != SHA256:
        msg = f"Expected the pinned app-vscode source archive at {STUDIO}"
        raise ValueError(msg)
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    with TemporaryDirectory(dir=output.parent) as temp:
        with tarfile.open(fileobj=BytesIO(content), mode="r:gz") as source:
            source.extractall(temp, filter="data")
        root = Path(temp) / f"app-vscode-{STUDIO}"
        app = root / "vscode"
        shutil.copyfile(root / "LICENSE.md", app / "LICENSE.md")
        configure(app, version)
        bundle(app, version)
        release.verify_record(tag)
        app.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    stage(args.tag, args.archive, args.output)

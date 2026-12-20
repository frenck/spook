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


def configure(app: Path, version: str) -> None:
    """Give the preview its own app storage and fresh-profile defaults."""
    config = app / "config.yaml"
    config.write_text(
        config.read_text()
        .replace("name: Studio Code Server", "name: Studio Code Server (Spook preview)")
        .replace("slug: vscode", "slug: spook_studio_preview\nboot: manual")
        .replace("version: dev", f"version: {version}")
    )
    extensions = app / "vscode.extensions"
    extensions.write_text(
        extensions.read_text().replace(
            "keesschollaart.vscode-home-assistant#2.2.0\n", ""
        )
    )
    settings = app / SETTINGS
    data = json.loads(settings.read_text())
    del data["[home-assistant]"]
    associations = data["files.associations"]
    del associations["*.yaml"]
    for pattern in (
        "configuration.yaml",
        "automations.yaml",
        "scripts.yaml",
        "scenes.yaml",
        "**/packages/**/*.yaml",
        "**/blueprints/**/*.yaml",
    ):
        associations[pattern] = "spook-yaml"
    data["[spook-yaml]"] = {**data["[yaml]"], "editor.defaultFormatter": "frenck.spook"}
    data["yaml.customTags"].append("!input scalar")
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

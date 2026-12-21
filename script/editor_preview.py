"""Stage a Studio Code Server preview or verify its installed Spook extension."""

from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from script import editor_package as release

STUDIO = "1f03c02cf71736c00b9b8ac919e3bd847fb5713d"
SHA256 = "1b542e2efaad95d60c5259e29a97d10f4348c95dc63f4bd2a925d636b5fb9d9c"
BUILTINS = "rootfs/usr/local/lib/code-server/lib/vscode/extensions"
STARTUP = "rootfs/etc/s6-overlay/s6-rc.d/code-server/run"
INIT = "rootfs/etc/s6-overlay/s6-rc.d/init-code-server/run"
SETTINGS = "rootfs/root/.code-server/settings.json"
YAML_PATTERNS = (
    "configuration.yaml",
    "automations.yaml",
    "scripts.yaml",
    "scenes.yaml",
    "**/packages/**/*.yaml",
    "**/blueprints/**/*.yaml",
)


def _preview_config(text: str, version: str) -> str:
    """Require each top-level identity line exactly once before changing it."""
    replacements = {
        "name: Studio Code Server": "name: Studio Code Server (Spook preview)",
        "slug: vscode": "slug: spook_studio_preview\nboot: manual",
        "version: dev": f"version: {version}",
    }
    lines = text.splitlines()
    required = {
        *replacements,
        "ingress: true",
        "ingress_port: 1337",
        "ingress_stream: true",
        "homeassistant_api: true",
    }
    keys = {line.partition(":")[0] for line in required} | {"boot"}
    actual = [
        line for line in lines if line.partition(":")[0].rstrip().strip("'\"") in keys
    ]
    if (
        sorted(actual) != sorted(required)
        or release.editor_version(version.replace("-beta.", ".beta")) != version
    ):
        msg = "Unexpected Studio app identity, boot setting, version or access"
        raise ValueError(msg)
    return "\n".join(replacements.get(line, line) for line in lines) + "\n"


def _check_startup(text: str) -> None:
    """Check that code-server still uses Ingress and the Supervisor connection."""
    launch = [
        line
        for line in text.splitlines()
        if any(
            marker in line
            for marker in (
                "--port",
                "--auth",
                "HASS_SERVER",
                "HASS_TOKEN",
                "exec code-server",
            )
        )
    ]
    if launch != [
        "options+=(--port 1337)",
        "options+=(--auth none)",
        'export HASS_SERVER="http://supervisor/core"',
        'export HASS_TOKEN="${SUPERVISOR_TOKEN:-}"',
        'exec code-server "${options[@]}" "${config_path}"',
    ]:
        msg = "Unexpected Studio code-server startup"
        raise ValueError(msg)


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


def _preview_init(text: str, original: bytes) -> str:
    """Preserve user extensions and migrate only unchanged app settings."""
    # The upstream prefix glob also removes unrelated extensions with longer IDs.
    cleanup = """# Clean up copies of extensions we deliver from the persistent storage
while read -r ext; do
    extension="${ext%%#*}"
    # shellcheck disable=SC2086
    rm -f -r /data/vscode/extensions/${extension,,}*
done < /root/vscode.extensions
"""
    if text.count(cleanup) != 1:
        msg = "Unexpected Studio extension cleanup"
        raise ValueError(msg)
    text = text.replace(cleanup, "# Keep user-installed extensions in the preview.\n")
    header = "readonly -a PREVIOUS_DEFAULT_CONFIG_HASHES=(\n"
    before, _, rest = text.partition(header)
    hashes, _, after = rest.partition(")\n")
    migration = (
        'current=$(sha512sum /data/vscode/User/settings.json|cut -d " " -f 1)\n'
        'if [[ " ${PREVIOUS_DEFAULT_CONFIG_HASHES[*]} " == *" ${current} "* ]]; then\n'
        "    cp /root/.code-server/settings.json /data/vscode/User/settings.json\n"
        "fi\n"
    )
    if (
        text.count(header) != 1
        or not re.fullmatch(r"(?:    [0-9a-f]{128}\n)+", hashes)
        or migration not in after
    ):
        msg = "Unexpected Studio settings migration"
        raise ValueError(msg)
    digest = hashlib.sha512(original).hexdigest()
    if digest in hashes.split():
        return text
    return f"{before}{header}{hashes}    {digest}\n)\n{after}"


def configure(app: Path, version: str) -> None:
    """Give the preview its own app storage and migrate unchanged defaults."""
    config = app / "config.yaml"
    extensions = app / "vscode.extensions"
    settings = app / SETTINGS
    init = app / INIT
    # A new upstream pin must still match all files before writing any.
    preview = _preview_config(config.read_text(), version)
    _check_startup((app / STARTUP).read_text())
    remaining = _preview_extensions(extensions.read_text())
    original = settings.read_bytes()
    migration = _preview_init(init.read_text(), original)
    data = json.loads(original)
    if not isinstance(data, dict):
        msg = "Unexpected Studio settings document"
        raise TypeError(msg)
    associations = data.get("files.associations")
    tags = data.get("yaml.customTags")
    if (
        not isinstance(associations, dict)
        or associations.get("*.yaml") != "home-assistant"
        or any(pattern in associations for pattern in YAML_PATTERNS)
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
    for pattern in YAML_PATTERNS:
        associations[pattern] = "spook-yaml"
    data["[spook-yaml]"] = {**data["[yaml]"], "editor.defaultFormatter": "frenck.spook"}
    tags.append("!input scalar")
    config.write_text(preview)
    extensions.write_text(remaining)
    settings.write_text(json.dumps(data, indent=2) + "\n")
    init.write_text(migration)


def verify_bundle(root: Path, vsix: Path) -> None:
    """Require the staged built-in extension to match the release payload."""
    if root.is_symlink() or not root.is_dir():
        msg = "Bundled Spook directory differs from the VSIX destination"
        raise ValueError(msg)
    with ZipFile(vsix) as archive:
        release.verify_extension_paths(archive)
        expected = {
            entry.filename.removeprefix("extension/"): entry
            for entry in archive.infolist()
            if not entry.is_dir() and entry.filename.startswith("extension/")
        }
        actual = {
            path.relative_to(root).as_posix()
            for path in root.rglob("*")
            if path.is_symlink() or not path.is_dir()
        }
        if not expected or actual != expected.keys():
            msg = "Bundled Spook file list differs from the VSIX"
            raise ValueError(msg)
        for name, entry in expected.items():
            path = root / name
            if (
                path.is_symlink()
                or not path.is_file()
                or path.read_bytes() != archive.read(entry)
            ):
                msg = f"Bundled Spook file differs from the VSIX: {name}"
                raise ValueError(msg)


def _check_builtins(root: Path, *, installed: Path | None = None) -> None:
    """Reject duplicate Spook or Config Helper installations, even if renamed."""
    if not root.exists():
        return
    for extension in root.iterdir():
        if extension.is_symlink():
            msg = f"Unexpected symlink in Studio extensions: {extension}"
            raise ValueError(msg)
        if extension == installed or not extension.is_dir():
            continue
        if re.match(r"frenck\.spook(?:$|-[0-9])", extension.name, re.IGNORECASE):
            msg = f"Studio already contains frenck.spook: {extension}"
            raise ValueError(msg)
        manifest = extension / "package.json"
        if manifest.is_symlink():
            msg = f"Unexpected symlink in Studio extension manifest: {manifest}"
            raise ValueError(msg)
        if not manifest.exists():
            continue
        data = json.loads(manifest.read_text())
        if not isinstance(data, dict):
            msg = f"Unexpected Studio extension manifest: {manifest}"
            raise TypeError(msg)
        identity = f"{data.get('publisher')}.{data.get('name')}".lower()
        if identity in {"frenck.spook", "keesschollaart.vscode-home-assistant"}:
            msg = f"Studio already contains {identity}: {extension}"
            raise ValueError(msg)


def _destination(rootfs: Path, version: str) -> Path:
    """Keep the built-in inside the supplied filesystem."""
    target = rootfs / Path(BUILTINS).relative_to("rootfs") / f"frenck.spook-{version}"
    for parent in target.parents:
        if parent.is_symlink():
            msg = f"Unexpected symlink in Studio extension path: {parent}"
            raise ValueError(msg)
        if parent == rootfs:
            break
    return target


def verify_installed(tag: str, rootfs: Path) -> None:
    """Read back the built-in from an extracted Studio image without running it."""
    release.verify_record(tag)
    release.verify(tag)
    version = release.editor_version(tag)
    if version is None:
        msg = f"Expected a stable or beta Spook release, got {tag}"
        raise ValueError(msg)
    target = _destination(rootfs, version)
    verify_bundle(target, release.DIST / release.EXTENSION)
    _check_builtins(target.parent, installed=target)


def bundle(app: Path, version: str) -> None:
    """Use the app's COPY rootfs step instead of the Marketplace install loop."""
    if app.is_symlink():
        msg = f"Unexpected symlink in Studio extension path: {app}"
        raise ValueError(msg)
    target = _destination(app / "rootfs", version)
    vsix = release.DIST / release.EXTENSION
    with ZipFile(vsix) as archive:
        release.verify_extension_paths(archive)
        _check_builtins(target.parent)
        target.mkdir(parents=True)
        for entry in archive.infolist():
            if entry.is_dir() or not entry.filename.startswith("extension/"):
                continue
            path = target / entry.filename.removeprefix("extension/")
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, path.open("xb") as output:
                shutil.copyfileobj(source, output)
    verify_bundle(target, vsix)


def stage(tag: str, archive: Path, output: Path) -> None:
    """Create a new local build context without touching either installed app."""
    release.verify_record(tag)
    release.verify(tag)
    version = release.editor_version(tag)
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
    parser.add_argument(
        "--verify-installed",
        action="store_true",
        help="Compare an extracted Studio root filesystem with the verified VSIX",
    )
    parser.add_argument(
        "source",
        type=Path,
        help="Pinned source archive, or extracted root filesystem with --verify-installed",
    )
    parser.add_argument("output", type=Path, nargs="?")
    args = parser.parse_args()
    if args.verify_installed:
        if args.output is not None:
            parser.error("--verify-installed takes no output directory")
        verify_installed(args.tag, args.source)
    elif args.output is None:
        parser.error("Staging a preview requires an output directory")
    else:
        stage(args.tag, args.source, args.output)

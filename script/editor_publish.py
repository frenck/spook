"""Publish an already signed stable release without replacing existing assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import time
from typing import TYPE_CHECKING

from script import editor_package

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

RELEASES = "repos/{owner}/{repo}/releases"


def assets(tag: str, folder: Path) -> dict[str, Path]:
    """Require the packages, source archives, record and their signature bundles."""
    if not editor_package.stable_version(tag):
        msg = "Expected a stable release tag"
        raise ValueError(msg)
    files = {}
    for artifact in (
        editor_package.INTEGRATION,
        editor_package.EXTENSION,
        f"{tag}.zip",
        f"{tag}.tar.gz",
        editor_package.RECORD,
    ):
        for name in (artifact, artifact + ".sigstore.json"):
            path = folder / name
            if not path.is_file() or not path.stat().st_size:
                msg = f"Missing or empty signed release file: {name}"
                raise ValueError(msg)
            files[name] = path
    return files


def fingerprint(tag: str, folder: Path) -> str:
    """Bind the publishing job to all the bytes handed off by the signing job."""
    hashes = {
        name: editor_package.digest(path) for name, path in assets(tag, folder).items()
    }
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()


def verified(
    release_id: int, tag: str, files: dict[str, Path], github: Callable[..., bytes]
) -> set[str]:
    """Download and compare existing files on the release named by the event."""
    endpoint = f"{RELEASES}/{release_id}"
    release = json.loads(github(endpoint))
    if release["id"] != release_id or release["tag_name"] != tag:
        msg = "GitHub release no longer matches this event"
        raise ValueError(msg)
    found: set[str] = set()
    for asset in release["assets"]:
        name = asset["name"]
        if name not in files:
            continue
        if name in found or asset["state"] != "uploaded":
            msg = f"Ambiguous or incomplete release asset: {name}"
            raise ValueError(msg)
        content = github(
            f"{RELEASES}/assets/{int(asset['id'])}",
            "--header",
            "Accept: application/octet-stream",
        )
        if content != files[name].read_bytes():
            msg = f"Existing release asset differs from the signed copy: {name}"
            raise ValueError(msg)
        found.add(name)
    return found


def publish(
    release_id: int, tag: str, folder: Path, github: Callable[..., bytes]
) -> None:
    """Check all existing assets before uploading any missing ones, then read back."""
    files = assets(tag, folder)
    endpoint = f"{RELEASES}/{release_id}"

    existing = verified(release_id, tag, files, github)
    if existing == files.keys():
        return
    for name, path in files.items():
        if name not in existing:
            github(
                f"https://uploads.github.com/{endpoint}/assets?name={name}",
                "--method",
                "POST",
                "--header",
                "Content-Type: application/octet-stream",
                "--input",
                str(path),
            )
    missing = files.keys() - verified(release_id, tag, files, github)
    if missing:
        msg = f"Missing published release assets: {', '.join(sorted(missing))}"
        raise ValueError(msg)


def github_api(*arguments: str) -> bytes:
    """Use the release job's authenticated GitHub CLI."""
    gh = shutil.which("gh")
    if not gh:
        msg = "GitHub CLI is required"
        raise RuntimeError(msg)
    return subprocess.run(  # noqa: S603
        [gh, "api", *arguments], check=True, stdout=subprocess.PIPE
    ).stdout


def _marketplace_version(entry: object, version: str) -> bool:
    """Match the stable universal VSIX in the public gallery response."""
    # Marketplace omits the target for a package built without --target.
    if (
        not isinstance(entry, dict)
        or entry.get("version") != version
        or entry.get("targetPlatform", "universal") != "universal"
    ):
        return False
    properties = entry.get("properties", [])
    return isinstance(properties, list) and all(
        isinstance(prop, dict)
        and (
            prop.get("key") != "Microsoft.VisualStudio.Code.PreRelease"
            or prop.get("value") == "false"
        )
        for prop in properties
    )


def registry_has_version(registry: str, version: str, metadata: object) -> bool:
    """Verify the public listing for the exact stable extension version."""
    if not isinstance(metadata, dict):
        return False
    if registry == "open-vsx":
        return (
            metadata.get("namespace") == "frenck"
            and metadata.get("name") == "spook"
            and metadata.get("version") == version
            and metadata.get("targetPlatform") == "universal"
            and metadata.get("downloadable", True) is True
            and metadata.get("preRelease", False) is False
        )
    publisher = metadata.get("publisher")
    versions = metadata.get("versions")
    return (
        registry == "marketplace"
        and isinstance(publisher, dict)
        and publisher.get("publisherName") == "frenck"
        and metadata.get("extensionName") == "spook"
        and isinstance(versions, list)
        and any(_marketplace_version(entry, version) for entry in versions)
    )


def verify_registry(registry: str, tag: str) -> None:
    """Allow time for indexing after a successful upload. Never retry a write."""
    version = editor_package.stable_version(tag)
    if not version or registry not in {"marketplace", "open-vsx"}:
        msg = "Expected a stable tag and a supported registry"
        raise ValueError(msg)
    client, extension = (
        ("vsce", "frenck.spook")
        if registry == "marketplace"
        else ("ovsx", f"frenck.spook@{version}")
    )
    tool = editor_package.EDITOR / "node_modules" / ".bin" / client
    lookup_errors = (
        subprocess.SubprocessError,
        json.JSONDecodeError,
        UnicodeDecodeError,
    )
    for delay in (0, 5, 10, 20, 30, 45):
        if delay:
            time.sleep(delay)
        try:
            result = subprocess.run(  # noqa: S603
                [str(tool), "show", extension, "--json"],
                check=True,
                capture_output=True,
                timeout=20,
            )
            metadata = json.loads(result.stdout)
        except lookup_errors:
            continue
        if registry_has_version(registry, version, metadata):
            return
    msg = f"Could not confirm frenck.spook {version} on {registry}. Check the listing before retrying."
    raise RuntimeError(msg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--release-id", type=int)
    parser.add_argument("--expected")
    parser.add_argument("--verify-registry", choices=("marketplace", "open-vsx"))
    args = parser.parse_args()
    editor_package.verify(args.tag)
    editor_package.verify_record(args.tag)
    signed = fingerprint(args.tag, editor_package.DIST)
    if args.verify_registry:
        if args.release_id is not None or args.expected is not None:
            parser.error("Registry verification cannot publish a release")
        verify_registry(args.verify_registry, args.tag)
    elif args.release_id is None and args.expected is None:
        sys.stdout.write(signed + "\n")
    elif not args.release_id or signed != args.expected:
        parser.error("Expected the original release ID and signed files")
    else:
        publish(args.release_id, args.tag, editor_package.DIST, github_api)

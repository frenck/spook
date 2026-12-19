"""Publish an already signed stable release without replacing existing assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--release-id", type=int)
    parser.add_argument("--expected")
    args = parser.parse_args()
    editor_package.verify(args.tag)
    editor_package.verify_record(args.tag)
    signed = fingerprint(args.tag, editor_package.DIST)
    if args.release_id is None and args.expected is None:
        sys.stdout.write(signed + "\n")
    elif not args.release_id or signed != args.expected:
        parser.error("Expected the original release ID and signed files")
    else:
        publish(args.release_id, args.tag, editor_package.DIST, github_api)

"""Publish an already signed release without replacing existing assets."""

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
    if not editor_package.release_version(tag):
        msg = "Expected a stable or beta release tag"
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
    """Match the universal VSIX in the public gallery response."""
    # Marketplace omits the target for a package built without --target.
    if (
        not isinstance(entry, dict)
        or entry.get("version") != version
        or entry.get("targetPlatform", "universal") != "universal"
    ):
        return False
    properties = entry.get("properties", [])
    if not isinstance(properties, list) or not all(
        isinstance(prop, dict) for prop in properties
    ):
        return False
    markers = [
        prop.get("value")
        for prop in properties
        if prop.get("key") == "Microsoft.VisualStudio.Code.PreRelease"
    ]
    return markers in ([], ["false"])


def registry_has_version(registry: str, version: str, metadata: object) -> bool:
    """Verify the public listing for the exact extension version and channel."""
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


class RegistryUnavailableError(RuntimeError):
    """The public download is temporarily unavailable, not evidence of absence."""


def _stable_version(registry: str, tag: str) -> str:
    """Return the version a registry gets. A beta never goes to one."""
    version = editor_package.stable_version(tag)
    if not version or registry not in {"marketplace", "open-vsx"}:
        msg = "Expected a stable tag and a supported registry"
        raise ValueError(msg)
    return version


def registry_matches(registry: str, tag: str) -> bool:
    """Return False only for a missing version. A different VSIX is a conflict."""
    version = _stable_version(registry, tag)
    url = (
        "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/"
        f"frenck/vsextensions/spook/{version}/vspackage"
        if registry == "marketplace"
        else f"https://open-vsx.org/api/frenck/spook/{version}/file/frenck.spook-{version}.vsix"
    )
    curl = shutil.which("curl")
    if not curl:
        msg = "curl is required to verify the registry package"
        raise RuntimeError(msg)
    package = editor_package.DIST / editor_package.EXTENSION
    result = subprocess.run(  # noqa: S603
        [
            curl,
            "--disable",
            "--silent",
            "--show-error",
            "--location",
            "--proto",
            "=https",
            "--compressed",
            "--max-time",
            "40",
            "--max-filesize",
            str(max(package.stat().st_size * 2, 1024 * 1024)),
            "--write-out",
            "\n%{num_redirects}:%{http_code}",
            url,
        ],
        check=True,
        capture_output=True,
        timeout=45,
    )
    body, separator, trailer = result.stdout.rpartition(b"\n")
    if separator and trailer == b"0:404":
        return False
    # A missing CDN object after a redirect does not mean the version is free.
    redirects, _, status = trailer.partition(b":")
    if status in {b"408", b"429", b"500", b"502", b"503", b"504", b"404"}:
        msg = f"VSIX download unavailable on {registry} (HTTP {status.decode()})"
        raise RegistryUnavailableError(msg)
    if not separator or not redirects.isdigit() or status != b"200":
        msg = f"Could not check the VSIX on {registry}"
        raise RuntimeError(msg)
    if body != package.read_bytes():
        msg = f"Different VSIX already published for {version} on {registry}"
        raise RuntimeError(msg)
    return True


def verify_registry(registry: str, tag: str) -> None:
    """Allow time for indexing after a successful upload. Never retry a write."""
    version = _stable_version(registry, tag)
    client, extension = (
        ("vsce", "frenck.spook")
        if registry == "marketplace"
        else ("ovsx", f"frenck.spook@{version}")
    )
    tool = editor_package.EDITOR / "node_modules" / ".bin" / client
    lookup_errors = (
        RegistryUnavailableError,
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
            if registry_has_version(
                registry,
                version,
                metadata,
            ) and registry_matches(registry, tag):
                return
        except lookup_errors:
            continue
    msg = f"Could not confirm frenck.spook {version} on {registry}. Check the listing before retrying."
    raise RuntimeError(msg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--release-id", type=int)
    parser.add_argument("--expected")
    registry_args = parser.add_mutually_exclusive_group()
    registry_args.add_argument("--verify-registry", choices=("marketplace", "open-vsx"))
    registry_args.add_argument("--check-registry", choices=("marketplace", "open-vsx"))
    args = parser.parse_args()
    editor_package.verify(args.tag)
    editor_package.verify_record(args.tag)
    signed = fingerprint(args.tag, editor_package.DIST)
    if args.verify_registry or args.check_registry:
        if args.release_id is not None or args.expected is not None:
            parser.error("Registry verification cannot publish a release")
        if args.check_registry:
            present = registry_matches(args.check_registry, args.tag)
            sys.stdout.write("true\n" if present else "false\n")
        else:
            verify_registry(args.verify_registry, args.tag)
    elif args.release_id is None and args.expected is None:
        sys.stdout.write(signed + "\n")
    elif not args.release_id or signed != args.expected:
        parser.error("Expected the original release ID and signed files")
    else:
        publish(args.release_id, args.tag, editor_package.DIST, github_api)

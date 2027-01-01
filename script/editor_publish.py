"""Publish an already signed release without replacing existing assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import time
from typing import TYPE_CHECKING, Any

from script import editor_package

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

REPOSITORY = "repos/{owner}/{repo}"
RELEASES = f"{REPOSITORY}/releases"
REGISTRIES = ("marketplace", "open-vsx")

# What curl says when a download is larger than --max-filesize.
CURL_FILE_TOO_LARGE = 63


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


def current_release(
    release_id: int, tag: str, github: Callable[..., bytes], *, held: bool = False
) -> dict[str, Any]:
    """Return the release, unless a maintainer withdrew or changed it.

    The event that started the workflow says what the release was back then,
    also on a retry days later. With `held`, a stable release may still be the
    pre-release that `hold` made of it.
    """
    release = json.loads(github(f"{RELEASES}/{release_id}"))
    if release["id"] != release_id or release["tag_name"] != tag:
        msg = "GitHub release no longer matches this event"
        raise ValueError(msg)
    if release["draft"]:
        msg = f"{tag} was withdrawn: it is a draft now"
        raise ValueError(msg)
    if (
        release["prerelease"]
        and not held
        and editor_package.ships_stable_extension(tag)
    ):
        msg = f"{tag} is marked as a pre-release now"
        raise ValueError(msg)

    # The full ref: GitHub does not find an annotated tag by the short one.
    commit = github(
        f"{REPOSITORY}/commits/refs/tags/{tag}",
        "--header",
        "Accept: application/vnd.github.sha",
    )
    if commit.decode().strip() != editor_package.commit():
        msg = f"{tag} points at another commit now"
        raise ValueError(msg)
    return release


def _mark(
    release_id: int, tag: str, github: Callable[..., bytes], **fields: str
) -> None:
    """Change a release, and name its tag, so GitHub keeps that as it is."""
    changes = {"tag_name": tag, **fields}
    github(
        f"{RELEASES}/{release_id}",
        "--method",
        "PATCH",
        *(part for item in changes.items() for part in ("--field", "=".join(item))),
    )


def hold(release_id: int, tag: str, github: Callable[..., bytes]) -> None:
    """Make a stable release a pre-release until its files are there.

    Home Assistant offers a stable release the moment it is public, and then
    fails to install it while there is no zip to download yet.
    """
    if not editor_package.ships_stable_extension(tag):
        return
    release = current_release(release_id, tag, github, held=True)
    # Running the whole workflow again must not take back what people have.
    # An upload that was cut off is listed too, but nobody can download it.
    names = {
        asset["name"] for asset in release["assets"] if asset["state"] == "uploaded"
    }
    if release["prerelease"] or editor_package.INTEGRATION in names:
        return
    _mark(release_id, tag, github, prerelease="true")


def verified(
    release_id: int, tag: str, files: dict[str, Path], github: Callable[..., bytes]
) -> set[str]:
    """Download and compare existing files on the release named by the event."""
    release = current_release(release_id, tag, github, held=True)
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
    """Check all existing assets before uploading any missing ones, then read back.

    Only with every file in place, a stable release stops being a pre-release.
    """
    files = assets(tag, folder)
    existing = verified(release_id, tag, files, github)
    if existing == files.keys():
        # It was complete before this run. A pre-release can then be one that a
        # maintainer took back, and only they can say it may go out again.
        current_release(release_id, tag, github)

    for name, path in files.items():
        if name in existing:
            continue
        current_release(release_id, tag, github, held=True)
        github(
            f"https://uploads.github.com/{RELEASES}/{release_id}/assets?name={name}",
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

    release = current_release(release_id, tag, github, held=True)
    if release["prerelease"] and editor_package.ships_stable_extension(tag):
        # With "legacy", GitHub picks the latest by version: a patch for an
        # older version does not take that place.
        _mark(release_id, tag, github, prerelease="false", make_latest="legacy")
    current_release(release_id, tag, github)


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


class RegistryConflictError(RuntimeError):
    """A registry already has another VSIX for this version."""


def _stable_version(registry: str, tag: str) -> str:
    """Return the version a registry gets. A beta never goes to one."""
    version = editor_package.stable_version(tag)
    if not version or registry not in REGISTRIES:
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
    conflict = f"Different VSIX already published for {version} on {registry}"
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
        check=False,
        capture_output=True,
        timeout=45,
    )
    if result.returncode == CURL_FILE_TOO_LARGE:
        raise RegistryConflictError(conflict)
    result.check_returncode()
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
        raise RegistryConflictError(conflict)
    return True


def check_registries(tag: str) -> dict[str, bool]:
    """Say which registries have this VSIX, and stop when any has another one.

    People would get different code under the same version, depending on where
    their editor looks. A registry that does not answer proves nothing: it is
    left out, and does not hold up the other one.
    """
    present = {}
    for registry in REGISTRIES:
        try:
            present[registry] = registry_matches(registry, tag)
        except RegistryConflictError:
            raise
        except (RuntimeError, subprocess.SubprocessError) as err:
            sys.stderr.write(f"No answer from {registry}: {err}\n")
    return present


def already_published(
    registry: str, release_id: int, tag: str, github: Callable[..., bytes]
) -> bool:
    """Say whether a registry has this VSIX, and stop when no upload may follow."""
    present = check_registries(tag)
    if registry not in present:
        msg = f"Cannot upload to {registry} without knowing what is there"
        raise RegistryUnavailableError(msg)
    # Last, as the downloads take a while and the upload is next.
    current_release(release_id, tag, github)
    return present[registry]


def verify_registry(
    registry: str, release_id: int, tag: str, github: Callable[..., bytes]
) -> None:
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
                break
        except lookup_errors:
            continue
    else:
        msg = f"Could not confirm frenck.spook {version} on {registry}. Check the listing before retrying."
        raise RuntimeError(msg)
    current_release(release_id, tag, github)


def main() -> None:
    """Do one step of the release workflow."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--release-id", type=int)
    steps = parser.add_mutually_exclusive_group()
    steps.add_argument("--check-release", action="store_true")
    steps.add_argument("--hold", action="store_true")
    steps.add_argument("--publish", action="store_true")
    steps.add_argument("--check-registries", action="store_true")
    steps.add_argument("--check-registry", choices=REGISTRIES)
    steps.add_argument("--verify-registry", choices=REGISTRIES)
    args = parser.parse_args()
    release = (args.release_id, args.tag)

    # Also for a release of the integration alone, which has no pair to verify.
    if args.check_release:
        current_release(*release, github_api)
        return

    # Before anything is built, so there is no pair to verify either.
    if args.hold:
        hold(*release, github_api)
        return

    editor_package.verify(args.tag)
    editor_package.verify_record(args.tag)
    if args.publish:
        publish(*release, editor_package.DIST, github_api)
    elif args.check_registries:
        check_registries(args.tag)
    elif args.check_registry:
        present = already_published(args.check_registry, *release, github_api)
        sys.stdout.write("true\n" if present else "false\n")
    elif args.verify_registry:
        verify_registry(args.verify_registry, *release, github_api)
    else:
        sys.stdout.write(fingerprint(args.tag, editor_package.DIST) + "\n")


if __name__ == "__main__":
    main()

"""Publish a verified release pair without replacing assets on a retry."""

from __future__ import annotations

import itertools
import json
from pathlib import Path

import pytest

from script.editor_publish import fingerprint, publish

TAG = "v6.1.1"
RELEASE = "repos/{owner}/{repo}/releases/123"
ASSETS = "repos/{owner}/{repo}/releases/assets/"
UPLOAD = f"https://uploads.github.com/{RELEASE}/assets?name="
FILES = {
    name + suffix: (name + suffix).encode() + b"\x00\xff"
    for name in (
        "spook.zip",
        "spook.vsix",
        "release.json",
        f"{TAG}.tar.gz",
        f"{TAG}.zip",
    )
    for suffix in ("", ".sigstore.json")
}


class Release:
    """A release whose asset listing changes after each upload."""

    def __init__(self) -> None:
        """Start with an empty release."""
        self.release_id = 123
        self.tag = TAG
        self.assets: dict[str, bytes] = {}
        self.uploads: list[str] = []
        self.downloads: list[str] = []
        self.incomplete = ""
        self.corrupt = ""

    def describe(self) -> bytes:
        """List the current asset IDs and upload states."""
        return json.dumps(
            {
                "id": self.release_id,
                "tag_name": self.tag,
                "assets": [
                    {
                        "id": index,
                        "name": name,
                        "state": "starter" if name == self.incomplete else "uploaded",
                    }
                    for index, name in enumerate(self.assets, start=456)
                ],
            }
        ).encode()

    def github(self, endpoint: str, *args: str) -> bytes:
        """Serve the three expected GitHub API calls entirely in memory."""
        if endpoint == RELEASE:
            return self.describe()
        if endpoint.startswith(ASSETS):
            index = int(endpoint.removeprefix(ASSETS)) - 456
            assert 0 <= index < len(self.assets)
            name = list(self.assets)[index]
            self.downloads.append(name)
            return self.assets[name]
        assert endpoint.startswith(UPLOAD)
        assert ("--method", "POST") in itertools.pairwise(args)
        assert (
            "--header",
            "Content-Type: application/octet-stream",
        ) in itertools.pairwise(args)
        assert "--input" in args
        name = endpoint.removeprefix(UPLOAD)
        assert name in FILES
        assert name not in self.assets
        path = Path(args[args.index("--input") + 1])
        self.uploads.append(name)
        self.assets[name] = b"corrupt" if name == self.corrupt else path.read_bytes()
        return b"{}"


@pytest.fixture(name="release")
def fixture_release(tmp_path: Path) -> Release:
    """Prepare distinct package, record and signature bytes."""
    for name, data in FILES.items():
        (tmp_path / name).write_bytes(data)
    return Release()


@pytest.mark.parametrize(
    "existing",
    [
        (),
        ("spook.zip", "release.json.sigstore.json"),
        tuple(FILES),
    ],
    ids=["empty", "partial", "complete"],
)
def test_publish(tmp_path: Path, release: Release, existing: tuple[str, ...]) -> None:
    """Only add missing files and verify every published asset."""
    release.assets.update({name: FILES[name] for name in existing})
    publish(123, TAG, tmp_path, release.github)
    assert set(release.uploads) == FILES.keys() - set(existing)
    assert release.assets == FILES
    assert set(release.downloads) == FILES.keys()


def test_unrelated(tmp_path: Path, release: Release) -> None:
    """An unrelated asset is neither downloaded nor replaced."""
    release.assets["notes.txt"] = b"notes"
    publish(123, TAG, tmp_path, release.github)
    assert release.assets == {**FILES, "notes.txt": b"notes"}
    assert "notes.txt" not in release.downloads


def test_retry(tmp_path: Path, release: Release) -> None:
    """A retry after interruption completes the same set without replacing anything."""
    uploaded_before_failure = 2

    def interrupt(endpoint: str, *args: str) -> bytes:
        if (
            endpoint.startswith(UPLOAD)
            and len(release.uploads) == uploaded_before_failure
        ):
            raise ConnectionError
        return release.github(endpoint, *args)

    with pytest.raises(ConnectionError):
        publish(123, TAG, tmp_path, interrupt)
    assert len(release.assets) == uploaded_before_failure
    publish(123, TAG, tmp_path, release.github)
    assert release.assets == FILES
    assert sorted(release.uploads) == sorted(FILES)


@pytest.mark.parametrize("name", FILES)
def test_conflict(tmp_path: Path, release: Release, name: str) -> None:
    """A conflict anywhere stops publication before the first upload."""
    release.assets[name] = b"other release"
    with pytest.raises(ValueError, match=r"\S"):
        publish(123, TAG, tmp_path, release.github)
    assert not release.uploads


@pytest.mark.parametrize(("release_id", "tag"), [(124, TAG), (123, "v6.1.2")])
def test_wrong_release(
    tmp_path: Path, release: Release, release_id: int, tag: str
) -> None:
    """The selected release must match both the event ID and tag."""
    release.release_id = release_id
    release.tag = tag
    with pytest.raises(ValueError, match=r"\S"):
        publish(123, TAG, tmp_path, release.github)
    assert not release.uploads


def test_corrupt_upload(tmp_path: Path, release: Release) -> None:
    """A successful upload response alone cannot establish publication."""
    release.corrupt = "spook.vsix.sigstore.json"
    with pytest.raises(ValueError, match=r"\S"):
        publish(123, TAG, tmp_path, release.github)
    assert release.corrupt in release.uploads


def test_incomplete(tmp_path: Path, release: Release) -> None:
    """An unfinished upload is unsafe to reuse even if its contents match."""
    release.incomplete = "spook.vsix"
    release.assets[release.incomplete] = FILES[release.incomplete]
    with pytest.raises(ValueError, match=r"\S"):
        publish(123, TAG, tmp_path, release.github)
    assert not release.uploads


@pytest.mark.usefixtures("release")
@pytest.mark.parametrize("name", FILES)
def test_fingerprint(tmp_path: Path, name: str) -> None:
    """Bind every input and signature bundle to the signing job's output."""
    original = fingerprint(TAG, tmp_path)
    path = tmp_path / name
    path.write_bytes(b"changed")
    assert fingerprint(TAG, tmp_path) != original
    path.write_bytes(b"")
    with pytest.raises(ValueError, match="Missing or empty"):
        fingerprint(TAG, tmp_path)
    path.unlink()
    with pytest.raises(ValueError, match="Missing or empty"):
        fingerprint(TAG, tmp_path)

"""Publish a verified release pair without replacing assets on a retry."""

from __future__ import annotations

import ast
import hashlib
import itertools
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest
import yaml

from script import editor_publish
from script.editor_publish import fingerprint, publish, registry_has_version

TAG = "v6.1.1"
RELEASE = "repos/{owner}/{repo}/releases/123"
ASSETS = "repos/{owner}/{repo}/releases/assets/"
COMMITS = "repos/{owner}/{repo}/commits/"
COMMIT = "a" * 40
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


VERSION = "6.1.1"
MARKETPLACE = {
    "publisher": {"publisherName": "frenck"},
    "extensionName": "spook",
    "versions": [{"version": "6.1.10"}, {"version": VERSION}],
}
OPEN_VSX = {
    "namespace": "frenck",
    "name": "spook",
    "version": VERSION,
    "targetPlatform": "universal",
}
PREVIEW = {"key": "Microsoft.VisualStudio.Code.PreRelease", "value": "true"}


class Release:  # pylint: disable=too-many-instance-attributes
    """A release whose asset listing changes after each upload."""

    def __init__(self) -> None:
        """Start with an empty release."""
        self.release_id = 123
        self.tag = TAG
        self.draft = False
        self.prerelease = False
        self.commit = COMMIT
        self.assets: dict[str, bytes] = {}
        self.uploads: list[str] = []
        self.downloads: list[str] = []
        self.changes: list[dict[str, str]] = []
        self.incomplete = ""
        self.corrupt = ""

    def describe(self) -> bytes:
        """List the current asset IDs and upload states."""
        return json.dumps(
            {
                "id": self.release_id,
                "tag_name": self.tag,
                "draft": self.draft,
                "prerelease": self.prerelease,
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

    def change(self, *args: str) -> None:
        """Take a change, and lose the tag when that is not sent along."""
        assert args[:2] == ("--method", "PATCH")
        assert set(args[2::2]) == {"--field"}
        fields = dict(field.split("=", 1) for field in args[3::2])
        self.changes.append(fields)
        self.tag = fields.get("tag_name", "")
        self.prerelease = {"true": True, "false": False}[fields["prerelease"]]

    def github(self, endpoint: str, *args: str) -> bytes:
        """Serve the five expected GitHub API calls entirely in memory."""
        if endpoint == RELEASE:
            if args:
                self.change(*args)
            return self.describe()
        if endpoint.startswith(COMMITS):
            assert args == ("--header", "Accept: application/vnd.github.sha")
            # GitHub answers 422 to tags/<tag>, when that tag is annotated.
            if endpoint != f"{COMMITS}refs/tags/{self.tag}":
                raise subprocess.CalledProcessError(1, "gh")
            return self.commit.encode()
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
def fixture_release(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Release:
    """Prepare distinct package, record and signature bytes."""
    monkeypatch.setattr(editor_publish.editor_package, "commit", lambda: COMMIT)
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


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("draft", True, "withdrawn"),
        ("commit", "b" * 40, "another commit"),
    ],
)
def test_changed_release(
    tmp_path: Path, release: Release, field: str, value: object, reason: str
) -> None:
    """A release that changed after the event gets nothing, also not on a retry."""
    release.assets["spook.zip"] = FILES["spook.zip"]
    setattr(release, field, value)
    with pytest.raises(ValueError, match=reason):
        publish(123, TAG, tmp_path, release.github)
    assert not release.uploads


def test_hold(tmp_path: Path, release: Release) -> None:
    """A stable release is only offered once every file is there."""
    editor_publish.hold(123, TAG, release.github)
    assert release.prerelease
    with pytest.raises(ValueError, match="pre-release"):
        editor_publish.current_release(123, TAG, release.github)

    def github(endpoint: str, *args: str) -> bytes:
        # Nobody gets to see it before the last file is in and read back.
        if endpoint == RELEASE and args:
            assert release.assets == FILES
            assert set(release.downloads) == FILES.keys()
        else:
            assert release.prerelease == (len(release.changes) == 1)
        return release.github(endpoint, *args)

    publish(123, TAG, tmp_path, github)
    assert release.changes == [
        {"tag_name": TAG, "prerelease": "true"},
        {"tag_name": TAG, "prerelease": "false", "make_latest": "legacy"},
    ]
    assert editor_publish.current_release(123, TAG, release.github)


def test_failed_release_stays_held(tmp_path: Path, release: Release) -> None:
    """A release without all its files is not offered to anybody."""
    editor_publish.hold(123, TAG, release.github)
    release.corrupt = "spook.zip"
    with pytest.raises(ValueError, match="differs"):
        publish(123, TAG, tmp_path, release.github)
    assert release.prerelease


def test_hold_leaves_finished_release(release: Release) -> None:
    """Running the whole workflow again does not take back a release."""
    release.assets.update(FILES)
    editor_publish.hold(123, TAG, release.github)
    assert not release.prerelease
    assert not release.changes


def test_hold_with_interrupted_upload(release: Release) -> None:
    """A zip that did not arrive completely cannot be installed."""
    release.incomplete = "spook.zip"
    release.assets["spook.zip"] = FILES["spook.zip"]
    editor_publish.hold(123, TAG, release.github)
    assert release.prerelease


def test_retry_leaves_release_taken_back(tmp_path: Path, release: Release) -> None:
    """A finished release a maintainer took back is not offered again."""
    editor_publish.hold(123, TAG, release.github)
    publish(123, TAG, tmp_path, release.github)
    release.changes.clear()
    release.prerelease = True
    with pytest.raises(ValueError, match="pre-release"):
        publish(123, TAG, tmp_path, release.github)
    assert release.prerelease
    assert not release.changes


def test_retry_releases_held_release(tmp_path: Path, release: Release) -> None:
    """A retry that adds the missing files still makes the release public."""
    editor_publish.hold(123, TAG, release.github)
    release.assets["spook.zip"] = FILES["spook.zip"]
    publish(123, TAG, tmp_path, release.github)
    assert not release.prerelease


def test_hold_withdrawn_release(release: Release) -> None:
    """A release that is a draft by now is not touched."""
    release.draft = True
    with pytest.raises(ValueError, match="withdrawn"):
        editor_publish.hold(123, TAG, release.github)
    assert not release.changes


@pytest.mark.parametrize("tag", ["v6.2.0.beta1", "6.2.0", "v6.2.0.rc1"])
def test_hold_only_stable(release: Release, tag: str) -> None:
    """Nothing makes these a normal release again, so they are left alone."""
    release.tag = tag
    editor_publish.hold(123, tag, release.github)
    assert not release.changes


def test_beta_stays_prerelease(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, release: Release
) -> None:
    """Publishing the files of a beta does not offer it to everybody."""
    release.tag = tag = "v6.2.0.beta1"
    release.prerelease = True
    release.assets.update(FILES)
    files = {name: tmp_path / name for name in FILES}
    monkeypatch.setattr(editor_publish, "assets", Mock(return_value=files))
    publish(123, tag, tmp_path, release.github)
    assert release.prerelease
    assert not release.changes


def test_hold_before_building() -> None:
    """Hold first, and only show the release on the website once it is public."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    assert "needs" not in jobs["hold"]
    assert jobs["hold"]["continue-on-error"] is True
    assert jobs["hold"]["steps"][-1]["run"].endswith("--hold\n")
    assert jobs["frontends"]["needs"] == "hold"
    assert set(jobs["website"]["needs"]) == {"prerelease", "release"}


@pytest.mark.usefixtures("release")
def test_deleted_release(tmp_path: Path) -> None:
    """GitHub no longer knows a release or a tag that was deleted."""
    github = Mock(side_effect=subprocess.CalledProcessError(1, "gh"))
    with pytest.raises(subprocess.CalledProcessError):
        publish(123, TAG, tmp_path, github)
    github.assert_called_once_with(RELEASE)


@pytest.mark.parametrize("prerelease", [True, False])
def test_beta_release(release: Release, *, prerelease: bool) -> None:
    """A beta goes to GitHub only, whether or not it is marked as a pre-release."""
    release.tag = "v6.2.0.beta1"
    release.prerelease = prerelease
    assert editor_publish.current_release(123, release.tag, release.github)


@pytest.mark.parametrize("tag", ["6.2.0", "v6.2.0.rc1", "v6.2.1.beta1"])
def test_integration_release(release: Release, tag: str) -> None:
    """A release of the integration alone may be a pre-release, but not withdrawn."""
    release.tag = tag
    release.prerelease = True
    assert editor_publish.current_release(123, tag, release.github)
    release.draft = True
    with pytest.raises(ValueError, match="withdrawn"):
        editor_publish.current_release(123, tag, release.github)


@pytest.mark.parametrize("uploaded", range(len(FILES)))
def test_withdrawn_while_publishing(
    tmp_path: Path, release: Release, uploaded: int
) -> None:
    """Stop at the first file after a maintainer withdraws the release."""

    def github(endpoint: str, *args: str) -> bytes:
        # Without any upload yet: while it reads what is already there.
        if endpoint.startswith(ASSETS) and not uploaded:
            release.draft = True
        reply = release.github(endpoint, *args)
        if uploaded and len(release.uploads) == uploaded:
            release.draft = True
        return reply

    release.assets["spook.zip"] = FILES["spook.zip"]
    with pytest.raises(ValueError, match="withdrawn"):
        publish(123, TAG, tmp_path, github)
    assert len(release.uploads) == uploaded


def test_withdrawn_during_readback(tmp_path: Path, release: Release) -> None:
    """A complete release that was withdrawn meanwhile does not count as published."""
    release.assets.update(FILES)

    def github(endpoint: str, *args: str) -> bytes:
        reply = release.github(endpoint, *args)
        release.draft = len(release.downloads) == 2 * len(FILES)
        return reply

    with pytest.raises(ValueError, match="withdrawn"):
        publish(123, TAG, tmp_path, github)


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


def test_registry_has_version() -> None:
    """Find the exact stable release even when Marketplace lists a newer one first."""
    assert registry_has_version("marketplace", VERSION, MARKETPLACE)
    assert registry_has_version("open-vsx", VERSION, OPEN_VSX)
    assert registry_has_version(
        "marketplace",
        VERSION,
        {
            **MARKETPLACE,
            "versions": [
                {"version": "6.1.10", "properties": [PREVIEW]},
                {"version": VERSION, "targetPlatform": "linux-x64"},
                {"version": VERSION, "targetPlatform": "universal", "properties": []},
            ],
        },
    )


@pytest.mark.parametrize(
    "change",
    [
        {"publisher": {"publisherName": "other"}},
        {"publisher": None},
        {"extensionName": "other"},
        {"versions": [{"version": "6.1.10"}]},
        {"versions": [{"version": TAG}]},
        {"versions": [{"version": VERSION, "targetPlatform": "web"}]},
        {"versions": [{"version": VERSION, "targetPlatform": ["universal"]}]},
        {"versions": [{"version": VERSION, "properties": [PREVIEW]}]},
        {"versions": []},
        {"versions": {"version": VERSION}},
        {"versions": [None, {}, VERSION]},
    ],
)
def test_marketplace_mismatch(change: dict[str, object]) -> None:
    """A different extension, preview or malformed listing cannot confirm release."""
    assert not registry_has_version("marketplace", VERSION, {**MARKETPLACE, **change})


@pytest.mark.parametrize(
    "change",
    [
        {"namespace": "other"},
        {"name": "other"},
        {"version": "6.1.10"},
        {"version": TAG},
        {"version": None},
        {"version": [VERSION]},
        {"preRelease": True},
        {"targetPlatform": "win32-x64"},
        {"targetPlatform": None},
        {"downloadable": False},
        {"downloadable": "true"},
    ],
)
def test_open_vsx_mismatch(change: dict[str, object]) -> None:
    """Open VSX must identify the stable release of frenck.spook itself."""
    assert not registry_has_version("open-vsx", VERSION, {**OPEN_VSX, **change})


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
@pytest.mark.parametrize("metadata", [None, [], {}, "frenck.spook"])
def test_malformed_registry_response(registry: str, metadata: object) -> None:
    """Empty and non-object responses give no evidence of publication."""
    assert not registry_has_version(registry, VERSION, metadata)


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (b"package\n0:200", True),
        (b"missing\n0:404", False),
        (b"missing\n1:404", None),
        (b"package\n2:200", True),
        (b"changed\n0:200", None),
        (b"package\n0:503", None),
        (b"forbidden\n0:403", None),
        (b"404", None),
    ],
)
def test_registry_matches(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    registry: str,
    response: bytes,
    expected: object,
) -> None:
    """Only a missing version permits upload and only identical bytes permit reuse."""
    (tmp_path / "spook.vsix").write_bytes(b"package")
    monkeypatch.setattr(editor_publish.editor_package, "DIST", tmp_path)
    monkeypatch.setattr(editor_publish.shutil, "which", lambda name: f"/bin/{name}")
    run = Mock(return_value=Mock(stdout=response, returncode=0))
    monkeypatch.setattr(editor_publish.subprocess, "run", run)
    if expected is None:
        with pytest.raises(RuntimeError, match=r"\S"):
            editor_publish.registry_matches(registry, TAG)
    else:
        assert editor_publish.registry_matches(registry, TAG) is expected
    run.assert_called_once()
    command = run.call_args.args[0]
    assert Path(command[0]).name == "curl"
    assert "--write-out" in command
    assert (
        command[command.index("--write-out") + 1] == "\n%{num_redirects}:%{http_code}"
    )
    if registry == "marketplace":
        assert command[-1] == (
            "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/"
            "frenck/vsextensions/spook/6.1.1/vspackage"
        )
    else:
        assert command[-1] == (
            "https://open-vsx.org/api/frenck/spook/6.1.1/file/frenck.spook-6.1.1.vsix"
        )


def curl_replies(
    monkeypatch: pytest.MonkeyPatch,
    folder: Path,
    replies: dict[str, tuple[int, bytes]],
) -> None:
    """Answer each registry with an exit code of curl and what it printed."""
    (folder / "spook.vsix").write_bytes(b"package")
    monkeypatch.setattr(editor_publish.editor_package, "DIST", folder)
    monkeypatch.setattr(editor_publish.shutil, "which", lambda name: f"/bin/{name}")

    def run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        open_vsx = command[-1].startswith("https://open-vsx.org/")
        registry = "open-vsx" if open_vsx else "marketplace"
        code, output = replies[registry]
        return subprocess.CompletedProcess(command, code, output, b"")

    monkeypatch.setattr(editor_publish.subprocess, "run", run)


FREE = (0, b"missing\n0:404")
SAME = (0, b"package\n0:200")


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
@pytest.mark.parametrize("conflict", [(0, b"changed\n0:200"), (63, b"")])
def test_conflict_stops_both_registries(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    release: Release,
    registry: str,
    conflict: tuple[int, bytes],
) -> None:
    """Another VSIX on one registry, of any size, keeps the upload off both."""
    replies = {"marketplace": FREE, "open-vsx": FREE, registry: conflict}
    curl_replies(monkeypatch, tmp_path, replies)
    with pytest.raises(editor_publish.RegistryConflictError, match=f"on {registry}"):
        editor_publish.check_registries(TAG)
    for upload in ("marketplace", "open-vsx"):
        with pytest.raises(
            editor_publish.RegistryConflictError, match=f"on {registry}"
        ):
            editor_publish.already_published(upload, 123, TAG, release.github)


@pytest.mark.parametrize(
    ("registry", "other"),
    [("marketplace", "open-vsx"), ("open-vsx", "marketplace")],
)
@pytest.mark.parametrize(
    "outage",
    [(0, b"busy\n0:503"), (0, b"forbidden\n0:403"), (28, b""), (56, b"cut off\n0:404")],
)
def test_outage_stops_one_registry(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    release: Release,
    *,
    registry: str,
    other: str,
    outage: tuple[int, bytes],
) -> None:
    """A registry that does not answer only holds up its own upload."""
    for reply, present in ((FREE, False), (SAME, True)):
        curl_replies(monkeypatch, tmp_path, {registry: reply, other: outage})
        assert editor_publish.check_registries(TAG) == {registry: present}
        assert (
            editor_publish.already_published(registry, 123, TAG, release.github)
            is present
        )
        with pytest.raises(editor_publish.RegistryUnavailableError, match=other):
            editor_publish.already_published(other, 123, TAG, release.github)


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
@pytest.mark.parametrize(
    ("field", "value"), [("draft", True), ("prerelease", True), ("commit", "b" * 40)]
)
def test_changed_release_stops_registries(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    release: Release,
    *,
    registry: str,
    field: str,
    value: object,
) -> None:
    """A retry does not upload a release that changed since the first attempt."""
    curl_replies(monkeypatch, tmp_path, {"marketplace": FREE, "open-vsx": FREE})
    assert not editor_publish.already_published(registry, 123, TAG, release.github)
    setattr(release, field, value)
    with pytest.raises(ValueError, match=TAG):
        editor_publish.already_published(registry, 123, TAG, release.github)


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
def test_withdrawn_during_download(
    monkeypatch: pytest.MonkeyPatch, release: Release, registry: str
) -> None:
    """Look at the release after the slow downloads, right before the upload."""

    def withdraw(_tag: str) -> dict[str, bool]:
        release.draft = True
        return {"marketplace": False, "open-vsx": False}

    monkeypatch.setattr(editor_publish, "check_registries", withdraw)
    with pytest.raises(ValueError, match="withdrawn"):
        editor_publish.already_published(registry, 123, TAG, release.github)


@pytest.mark.parametrize(
    ("registry", "client", "identifier", "response"),
    [
        ("open-vsx", "ovsx", "frenck.spook@6.1.1", OPEN_VSX),
        ("marketplace", "vsce", "frenck.spook", MARKETPLACE),
    ],
)
def test_registry_indexing(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    monkeypatch: pytest.MonkeyPatch,
    release: Release,
    *,
    registry: str,
    client: str,
    identifier: str,
    response: object,
) -> None:
    """Only anonymous metadata lookups repeat while publication propagates."""
    wait = Mock()
    run = Mock(
        side_effect=[
            subprocess.TimeoutExpired(client, 20),
            Mock(stdout=b"undefined"),
            Mock(stdout=b"{}"),
            Mock(stdout=json.dumps(response).encode()),
        ]
    )
    monkeypatch.setattr(editor_publish.time, "sleep", wait)
    monkeypatch.setattr(editor_publish.subprocess, "run", run)
    matches = Mock(return_value=True)
    monkeypatch.setattr(editor_publish, "registry_matches", matches)
    editor_publish.verify_registry(registry, 123, TAG, release.github)
    matches.assert_called_once_with(registry, TAG)
    assert [item.args for item in wait.call_args_list] == [(5,), (10,), (20,)]
    assert run.call_count == wait.call_count + 1
    for call in run.call_args_list:
        command = call.args[0]
        assert Path(command[0]).name == client
        assert command[1:] == ["show", identifier, "--json"]
        assert call.kwargs["timeout"] > 0


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
@pytest.mark.parametrize(
    ("download", "retry"),
    [
        (b"pending\n0:404", True),
        (b"pending\n1:404", True),
        (b"busy\n0:503", True),
        (b"forbidden\n0:403", False),
        (b"wrong package\n0:200", False),
    ],
)
def test_registry_readback(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    release: Release,
    *,
    registry: str,
    download: bytes,
    retry: bool,
) -> None:
    """Retry temporary download failures but stop on a conflict or denial."""
    (tmp_path / "spook.vsix").write_bytes(b"package")
    monkeypatch.setattr(editor_publish.editor_package, "DIST", tmp_path)
    monkeypatch.setattr(editor_publish.shutil, "which", lambda name: f"/bin/{name}")
    metadata = MARKETPLACE if registry == "marketplace" else OPEN_VSX
    listing = Mock(stdout=json.dumps(metadata).encode())
    run = Mock(
        side_effect=[
            listing,
            Mock(stdout=download, returncode=0),
            listing,
            Mock(stdout=b"package\n0:200", returncode=0),
        ]
    )
    wait = Mock()
    monkeypatch.setattr(editor_publish.time, "sleep", wait)
    monkeypatch.setattr(editor_publish.subprocess, "run", run)
    if retry:
        editor_publish.verify_registry(registry, 123, TAG, release.github)
        wait.assert_called_once_with(5)
    else:
        with pytest.raises(RuntimeError, match=r"Different VSIX|Could not check"):
            editor_publish.verify_registry(registry, 123, TAG, release.github)
        wait.assert_not_called()
    assert [call.args[0][1] for call in run.call_args_list] == ["show", "--disable"] * (
        2 if retry else 1
    )


@pytest.mark.parametrize(
    ("registry", "listing"), [("marketplace", MARKETPLACE), ("open-vsx", OPEN_VSX)]
)
def test_listing_of_withdrawn_release(
    monkeypatch: pytest.MonkeyPatch, release: Release, registry: str, listing: object
) -> None:
    """A retry cannot call a release verified that was withdrawn since the upload."""
    reply = Mock(stdout=json.dumps(listing).encode())
    monkeypatch.setattr(editor_publish.subprocess, "run", Mock(return_value=reply))
    monkeypatch.setattr(editor_publish, "registry_matches", Mock(return_value=True))
    editor_publish.verify_registry(registry, 123, TAG, release.github)
    release.draft = True
    with pytest.raises(ValueError, match="withdrawn"):
        editor_publish.verify_registry(registry, 123, TAG, release.github)


def test_registry_missing(monkeypatch: pytest.MonkeyPatch, release: Release) -> None:
    """An unavailable listing never turns into a successful verification."""
    run = Mock(side_effect=subprocess.CalledProcessError(1, "show"))
    monkeypatch.setattr(editor_publish.time, "sleep", Mock())
    monkeypatch.setattr(editor_publish.subprocess, "run", run)
    with pytest.raises(RuntimeError, match="Could not confirm"):
        editor_publish.verify_registry("marketplace", 123, TAG, release.github)
    attempts = 6
    assert run.call_count == attempts


@pytest.mark.parametrize("filename", ["editor_package.py", "editor_publish.py"])
def test_runner_python_syntax(filename: str) -> None:
    """Signing and publication run on system Python outside the project environment."""
    source = Path(editor_publish.__file__).with_name(filename)
    ast.parse(
        source.read_text(encoding="utf-8"),
        filename=filename,
        feature_version=(3, 11),
    )


def test_studio_release_preview() -> None:
    """Stage the actual stable pair with the tested host before signing."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    editor = jobs["editor"]
    assert "editor" in jobs["sign"]["needs"]
    assert not editor.get("continue-on-error")
    steps = editor["steps"]
    pair = next(step for step in steps if step.get("id") == "pair")
    suite = next(step for step in steps if "activation/ci.sh" in step.get("run", ""))
    preview = next(step for step in steps if "studio/preview.sh" in step.get("run", ""))
    assert steps.index(pair) < steps.index(suite) < steps.index(preview)
    assert not preview.get("continue-on-error")
    assert preview["if"] == "matrix.host == 'stable'"
    assert preview["env"]["RELEASE_TAG"] == "${{ github.event.release.tag_name }}"
    assert 'export SPOOK_CODE_SERVER_ROOT="$RUNNER_TEMP/code-server"' in preview["run"]
    assert 'studio/preview.sh "$RELEASE_TAG" ' in preview["run"]


def test_stable_release_checkout(tmp_path: Path) -> None:
    """Only hand off packages from the event commit with unchanged sources."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    steps = yaml.safe_load(workflow.read_text())["jobs"]["frontends"]["steps"]
    before, after = [
        i
        for i, step in enumerate(steps)
        if "git status --porcelain" in step.get("run", "")
    ]
    build = next(
        i
        for i, step in enumerate(steps)
        if "npm run build:release" in step.get("run", "")
    )
    package = next(i for i, step in enumerate(steps) if step.get("id") == "packages")
    upload = next(
        i
        for i, step in enumerate(steps)
        if step.get("with", {}).get("name") == "packages"
    )
    assert before < build < package < after < upload
    assert steps[before] == steps[after]
    assert steps[before]["if"] == "steps.tag.outputs.paired == 'true'"
    script = steps[before]["run"]
    # Isolate Git from the caller's index, hooks and user configuration.
    env = {"HOME": str(tmp_path), "GIT_CONFIG_NOSYSTEM": "1"}

    def run(command: str, sha: str = "") -> int:
        return subprocess.run(  # noqa: S603 - Local fixture and checked-in workflow.
            ["/bin/bash", "-e", "-c", command],
            cwd=tmp_path,
            env={**env, "GITHUB_SHA": sha},
            check=False,
        ).returncode

    (tmp_path / ".gitignore").write_text("dist/\n")
    source = tmp_path / "source"
    source.write_text("original")
    assert (
        run(
            "git init -q && git add . && "
            "git -c user.name=Fixture -c user.email=test@example.invalid commit -qm fixture && "
            "git rev-parse HEAD > dist-sha"
        )
        == 0
    )
    record = tmp_path / "dist-sha"
    sha = record.read_text().strip()
    record.unlink()
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist/test.vsix").write_bytes(b"built")
    assert run(script, sha) == 0
    assert run(script, "0" * 40) != 0
    source.write_text("changed")
    assert run(script, sha) != 0
    assert run("git add source") == 0
    assert run(script, sha) != 0
    assert run("git restore --staged --worktree source") == 0
    (tmp_path / "new-source").touch()
    assert run(script, sha) != 0


def test_release_host_matrix() -> None:
    """Require both hosts to exercise the exact release record used by signing."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    build, editor, sign = (jobs[name] for name in ("frontends", "editor", "sign"))
    assert editor["strategy"]["matrix"]["host"] == ["stable", "minimum"]
    assert not editor["strategy"]["fail-fast"]
    assert editor["needs"] == "frontends"
    assert set(sign["needs"]) == {"frontends", "editor"}
    assert sign["if"] == editor["if"] == "needs.frontends.outputs.paired == 'true'"
    assert build["outputs"]["record"] == "${{ steps.packages.outputs.record }}"
    packages = next(step for step in build["steps"] if step.get("id") == "packages")
    assert "record=$(sha256sum vscode/dist/release.json" in packages["run"]
    suite = next(s for s in editor["steps"] if "activation/ci.sh" in s.get("run", ""))
    assert "if" not in suite
    assert not suite.get("continue-on-error")
    assert suite["env"]["EDITOR_HOST"] == "${{ matrix.host }}"
    assert 'ci.sh "$EDITOR_HOST"' in suite["run"]
    for job, key in ((editor, "EXPECTED_RECORD"), (sign, "TESTED_RECORD")):
        step = next(s for s in job["steps"] if key in s.get("env", {}))
        assert "if" not in step
        assert not step.get("continue-on-error")
        assert step["env"][key] == "${{ needs.frontends.outputs.record }}"
        assert "sha256sum vscode/dist/release.json" in step["run"]
        assert f'= "${key}"' in step["run"]


def test_pull_request_handoff() -> None:
    """Test a pull request with the files of a release, and nothing else."""
    workflows = Path(__file__).parents[1] / ".github/workflows"
    pull_request, release = (
        yaml.safe_load((workflows / name).read_text())["jobs"]
        for name in ("frontend.yaml", "release.yaml")
    )

    def handoff(job: dict[str, Any]) -> dict[str, Any]:
        """Return which packages a job uploads, and for how long."""
        [packages] = [
            step["with"]
            for step in job["steps"]
            if step.get("with", {}).get("name") == "packages"
        ]
        return packages

    assert handoff(pull_request["package"]) == handoff(release["frontends"])
    # Its own runner, that builds nothing and downloads nothing else.
    [tests] = [
        job for job in pull_request.values() if "activation/ci.sh" in json.dumps(job)
    ]
    assert tests["needs"] == "package"
    assert [
        step["with"]
        for step in tests["steps"]
        if step.get("uses", "").startswith("actions/download-artifact@")
    ] == [{"name": "packages", "path": "vscode/dist/"}]
    commands = "\n".join(step.get("run", "") for step in tests["steps"])
    assert "npm run build" not in commands
    assert "editor_package.py v" not in commands


def test_source_archives_verified_before_signing() -> None:
    """Verify both downloaded source archives before Sigstore signs them."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    steps = yaml.safe_load(workflow.read_text())["jobs"]["sign"]["steps"]
    verify = next(step for step in steps if "--verify-archives" in step.get("run", ""))
    sign = next(step for step in steps if step.get("uses", "").startswith("sigstore/"))
    assert steps.index(verify) < steps.index(sign)
    assert "if" not in verify
    assert not verify.get("continue-on-error")
    assert verify["env"]["RELEASE_TAG"] == "${{ github.event.release.tag_name }}"
    script = verify["run"].replace("${RELEASE_TAG}", "$RELEASE_TAG")
    command = 'python3 script/editor_package.py --verify-archives "$RELEASE_TAG"'
    assert command in script.splitlines()
    assert (
        script.index("for ext in zip tar.gz; do")
        < script.index('--output "vscode/dist/$RELEASE_TAG.${ext}"')
        < script.index("done")
        < script.index(command)
    )


def test_registry_authentication() -> None:
    """Each registry job can only reach its own registry."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    marketplace, open_vsx = jobs["marketplace"], jobs["open-vsx"]
    assert marketplace["permissions"] == {"contents": "read", "id-token": "write"}
    assert open_vsx["permissions"] == {"contents": "read"}

    [upload] = [s for s in marketplace["steps"] if " publish " in s.get("run", "")]
    assert "/vsce publish --oidc --packagePath vscode/dist/spook.vsix" in upload["run"]
    assert "secrets." not in json.dumps(marketplace)

    # Only Open VSX needs a stored token, for the first publication.
    [upload] = [s for s in open_vsx["steps"] if " publish " in s.get("run", "")]
    assert "/ovsx publish --packagePath vscode/dist/spook.vsix" in upload["run"]
    assert [s for s in open_vsx["steps"] if "secrets." in json.dumps(s)] == [upload]
    assert upload["env"] == {"OVSX_PAT": "${{ secrets.OVSX_PAT }}"}


def test_marketplace_identity() -> None:
    """Sigstore needs an identity too, which the Marketplace must not accept.

    The Trusted Publishing policy names this environment, so its name has to
    stay the same, and no other job can have it.
    """
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    environments = {
        name: job["environment"] for name, job in jobs.items() if "environment" in job
    }
    assert environments == {"marketplace": "marketplace"}


def test_publishing_jobs_verify_first() -> None:
    """No job writes before its files are the ones that both test jobs checked."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    writes = {
        "release": "--publish",
        "marketplace": "/vsce publish ",
        "open-vsx": "/ovsx publish ",
    }
    for name, command in writes.items():
        assert {"frontends", "sign"} <= set(jobs[name]["needs"])
        steps = jobs[name]["steps"]
        verify = next(s for s in steps if "TESTED_RECORD" in s.get("env", {}))
        write = next(s for s in steps if command in s.get("run", ""))
        assert steps.index(verify) < steps.index(write)
        assert "if" not in verify
        assert not verify.get("continue-on-error")
        assert verify["env"] == {
            "RELEASE_TAG": "${{ github.event.release.tag_name }}",
            "SIGNED": "${{ needs.sign.outputs.signed }}",
            "TESTED_RECORD": "${{ needs.frontends.outputs.record }}",
        }


@pytest.mark.parametrize(
    ("record", "signed", "accepted"),
    [
        (b"tested", "signed", True),
        (b"replaced", "signed", False),
        (b"tested", "other", False),
        (b"tested", "", False),
    ],
)
def test_verify_signed_assets(
    tmp_path: Path, record: bytes, signed: str, *, accepted: bool
) -> None:
    """Refuse a record that changed while signing, even with a matching fingerprint."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    steps = yaml.safe_load(workflow.read_text())["jobs"]["release"]["steps"]
    script = next(s["run"] for s in steps if "TESTED_RECORD" in s.get("env", {}))
    dist = tmp_path / "vscode/dist"
    dist.mkdir(parents=True)
    (dist / "release.json").write_bytes(record)
    result = subprocess.run(  # noqa: S603 - Run the checked-in step with a stub publisher.
        ["/bin/bash", "-e", "-c", "python3() { echo signed; }\n" + script],
        cwd=tmp_path,
        env={
            "PATH": os.environ["PATH"],
            "RELEASE_TAG": TAG,
            "SIGNED": signed,
            "TESTED_RECORD": hashlib.sha256(b"tested").hexdigest(),
        },
        check=False,
    )
    assert (result.returncode == 0) == accepted


def test_integration_only_guard() -> None:
    """Look at the release before Sigstore, which uploads to it by itself."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    steps = yaml.safe_load(workflow.read_text())["jobs"]["prerelease"]["steps"]
    guard = next(s for s in steps if "--check-release" in s.get("run", ""))
    write = next(s for s in steps if s.get("uses", "").startswith("sigstore/"))
    assert steps.index(guard) + 1 == steps.index(write)
    assert "if" not in guard
    assert not guard.get("continue-on-error")
    assert guard["env"]["RELEASE_ID"] == "${{ github.event.release.id }}"


def test_one_check_before_both_uploads() -> None:
    """Runners can get different answers, so one of them decides for both uploads."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    check = jobs["check-registries"]
    assert check["permissions"] == {"contents": "read"}
    assert "release" in check["needs"]
    step = check["steps"][-1]
    assert "--check-registries" in step["run"]
    assert not step.get("continue-on-error")
    for registry in ("marketplace", "open-vsx"):
        assert "check-registries" in jobs[registry]["needs"]
        # A condition of its own could start an upload after a failed check.
        assert "if" not in jobs[registry]


def test_retry_window() -> None:
    """A failed job can be tried again for a week, without building again."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    days = [
        step["with"]["retention-days"]
        for job in jobs.values()
        for step in job["steps"]
        if step.get("uses", "").startswith("actions/upload-artifact@")
    ]
    assert days == [7, 7]


@pytest.mark.parametrize("job", ["marketplace", "open-vsx"])
def test_registry_upload_guard(job: str) -> None:
    """Check the release and both registries right before the upload."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    registry = yaml.safe_load(workflow.read_text())["jobs"][job]
    assert registry["env"]["REGISTRY"] == job
    steps = registry["steps"]
    existing = next(step for step in steps if step.get("id") == "existing")
    assert '--release-id "$RELEASE_ID" --check-registry "$REGISTRY"' in existing["run"]
    assert existing["env"]["RELEASE_ID"] == "${{ github.event.release.id }}"
    assert "secrets." not in json.dumps(existing)
    assert "if" not in existing
    assert not existing.get("continue-on-error")
    upload = steps[steps.index(existing) + 1]
    assert " publish " in upload["run"]
    assert upload["if"] == "steps.existing.outputs.present == 'false'"


@pytest.mark.parametrize("reply", ["true", "false", "", "unexpected", "true\nfalse"])
def test_registry_preflight_output(tmp_path: Path, reply: str) -> None:
    """Fail before the upload decision if the check gives an ambiguous answer."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    steps = yaml.safe_load(workflow.read_text())["jobs"]["marketplace"]["steps"]
    script = next(step["run"] for step in steps if step.get("id") == "existing")
    output = tmp_path / "output"
    result = subprocess.run(  # noqa: S603 - Run the checked-in step with a stub publisher.
        [
            "/bin/bash",
            "-eo",
            "pipefail",
            "-c",
            'python3() { echo "$REPLY"; }\n' + script,
        ],
        cwd=tmp_path,
        env={"REPLY": reply, "GITHUB_OUTPUT": str(output)},
        check=False,
    )
    if reply in {"true", "false"}:
        assert result.returncode == 0
        assert output.read_text() == f"present={reply}\n"
    else:
        assert result.returncode != 0
        assert not output.exists()


def test_registry_verification_retry() -> None:
    """A listing timeout can be retried without repeating an upload or exposing a PAT."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    uploads = [jobs["marketplace"], jobs["open-vsx"]]
    verify = jobs["verify-registries"]
    assert set(verify["needs"]) == {"frontends", "sign", "marketplace", "open-vsx"}
    # Even a failed upload can leave the package publicly available.
    assert verify["if"] == (
        "!cancelled() && needs.sign.result == 'success' && "
        "needs.marketplace.result != 'skipped'"
    )
    # So neither upload can be skipped without the other.
    assert uploads[0]["needs"] == uploads[1]["needs"]
    assert verify["permissions"] == {"contents": "read"}
    assert not verify["strategy"]["fail-fast"]
    assert set(verify["strategy"]["matrix"]["registry"]) == {"marketplace", "open-vsx"}
    assert "secrets." not in json.dumps(verify)
    assert "--verify-registry" not in json.dumps(uploads)
    commands = [step["run"] for step in verify["steps"] if "run" in step]
    assert all(" publish " not in command for command in commands)
    check = next(
        step for step in verify["steps"] if "--verify-registry" in step.get("run", "")
    )
    assert check["env"]["REGISTRY"] == "${{ matrix.registry }}"
    assert check["env"]["RELEASE_TAG"] == "${{ github.event.release.tag_name }}"
    assert check["env"]["RELEASE_ID"] == "${{ github.event.release.id }}"
    assert not check.get("continue-on-error")
    assert any(
        'test "$actual" = "$SIGNED"' in command
        for command in commands[: commands.index(check["run"])]
    )


@pytest.mark.parametrize(
    ("changes", "outcome", "exit_code"),
    [
        ({}, "Distribution verified", 0),
        (
            {
                "STABLE": "false",
                "MARKETPLACE": "skipped",
                "OPEN_VSX": "skipped",
                "LISTINGS": "skipped",
            },
            "Beta verified",
            0,
        ),
        *[
            ({job: "failure"}, "Distribution incomplete", 1)
            for job in (
                "BUILD",
                "EDITOR",
                "SIGN",
                "RELEASE",
                "MARKETPLACE",
                "OPEN_VSX",
                "LISTINGS",
            )
        ],
        ({"LISTINGS": "skipped"}, "Distribution incomplete", 1),
        ({"STABLE": "false"}, "Distribution incomplete", 1),
        (
            {
                "STABLE": "false",
                "RELEASE": "failure",
                "MARKETPLACE": "skipped",
                "OPEN_VSX": "skipped",
                "LISTINGS": "skipped",
            },
            "Distribution incomplete",
            1,
        ),
    ],
)
def test_distribution_report(
    tmp_path: Path, changes: dict[str, str], outcome: str, exit_code: int
) -> None:
    """Only confirmed releases can report success, including GitHub-only betas."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    report = yaml.safe_load(workflow.read_text())["jobs"]["report"]["steps"][0]
    summary = tmp_path / "summary.md"
    result = subprocess.run(  # noqa: S603 - Run the checked-in report with a synthetic environment.
        ["/bin/bash", "-eo", "pipefail", "-c", report["run"]],
        cwd=tmp_path,
        env={
            "RELEASE_TAG": TAG,
            "RELEASE_URL": f"https://github.com/frenck/spook/releases/tag/{TAG}",
            "GITHUB_STEP_SUMMARY": str(summary),
            "GITHUB_SHA": "a" * 40,
            "BUILD": "success",
            "EDITOR": "success",
            "SIGN": "success",
            "RELEASE": "success",
            "MARKETPLACE": "success",
            "OPEN_VSX": "success",
            "LISTINGS": "success",
            "STABLE": "true",
            **changes,
        },
        check=False,
    )
    assert result.returncode == exit_code
    text = summary.read_text()
    assert outcome in text
    assert ("Distribution verified" in text) == (outcome == "Distribution verified")


def test_report_inputs() -> None:
    """Use the same tag classification for registry uploads and reporting."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    report = jobs["report"]
    gates = {
        "BUILD": "frontends",
        "EDITOR": "editor",
        "SIGN": "sign",
        "RELEASE": "release",
        "MARKETPLACE": "marketplace",
        "OPEN_VSX": "open-vsx",
        "LISTINGS": "verify-registries",
    }
    assert set(report["needs"]) == set(gates.values())
    assert report["permissions"] == {}
    assert report["if"] == "always() && needs.frontends.outputs.paired == 'true'"
    env = report["steps"][0]["env"]
    for name, job in gates.items():
        assert env[name] == "${{ needs." + job + ".result }}"
    assert env["STABLE"] == "${{ needs.frontends.outputs.stable }}"
    check = jobs["check-registries"]
    assert check["if"] == "needs.frontends.outputs.stable == 'true'"
    assert jobs["frontends"]["outputs"]["stable"] == "${{ steps.tag.outputs.stable }}"


@pytest.mark.parametrize("registry", ["marketplace", "open-vsx"])
def test_registry_rejects_beta(registry: str) -> None:
    """Reject preview tags before querying either registry."""
    with pytest.raises(ValueError, match="stable tag"):
        editor_publish.registry_matches(registry, "v6.2.0.beta1")
    with pytest.raises(ValueError, match="stable tag"):
        editor_publish.verify_registry(registry, 123, "v6.2.0.beta1", Mock())


@pytest.mark.parametrize(
    ("arguments", "called"),
    [
        ([], "fingerprint"),
        (["--check-release"], "current_release"),
        (["--hold"], "hold"),
        (["--publish"], "publish"),
        (["--check-registries"], "check_registries"),
        (["--check-registry", "open-vsx"], "already_published"),
        (["--verify-registry", "open-vsx"], "verify_registry"),
    ],
)
def test_command(
    monkeypatch: pytest.MonkeyPatch, arguments: list[str], called: str
) -> None:
    """Each step verifies the pair and does one thing, without needless hashing."""
    steps = Mock()
    steps.fingerprint.return_value = "signed"
    for name in (
        "fingerprint",
        "current_release",
        "hold",
        "publish",
        "check_registries",
        "already_published",
        "verify_registry",
    ):
        monkeypatch.setattr(editor_publish, name, getattr(steps, name))
    for name in ("verify", "verify_record"):
        monkeypatch.setattr(editor_publish.editor_package, name, getattr(steps, name))
    monkeypatch.setattr(sys, "argv", ["step", TAG, "--release-id", "123", *arguments])
    editor_publish.main()
    # A release of the integration alone has no pair, and neither has one that
    # still has to be built.
    pair = [] if called in ("current_release", "hold") else ["verify", "verify_record"]
    assert [call[0] for call in steps.method_calls] == [*pair, called]


@pytest.mark.parametrize(
    ("tag", "preview", "paired"),
    [
        ("v6.2.0.beta1", "true", "true"),
        ("v6.2.0.beta1", "false", "true"),
        ("v6.2.0", "false", "true"),
        ("v6.2.0.rc1", "true", "false"),
        ("v6.2.1.beta1", "true", "false"),
        ("v6.2.0", "true", None),
        # Only the integration, as these always did.
        ("6.2.0", "false", "false"),
        ("6.2.0", "true", "false"),
        ("V6.2.0", "false", "false"),
    ],
)
def test_release_channel(
    tmp_path: Path, tag: str, preview: str, paired: str | None
) -> None:
    """Run the workflow classifier and prevent accidental stable publication."""
    root = Path(__file__).parents[1]
    workflow = yaml.safe_load((root / ".github/workflows/release.yaml").read_text())
    steps = workflow["jobs"]["frontends"]["steps"]
    command = next(step["run"] for step in steps if step.get("id") == "tag")
    output = tmp_path / "output"
    result = subprocess.run(  # noqa: S603 - Checked-in workflow with fixture tags.
        ["/bin/bash", "-e", "-c", command],
        cwd=root,
        env={
            "PATH": str(Path(sys.executable).parent),
            "RELEASE_TAG": tag,
            "PRERELEASE": preview,
            "GITHUB_OUTPUT": str(output),
        },
        check=False,
    )
    if paired is None:
        assert result.returncode != 0
        assert not output.exists()
    else:
        assert result.returncode == 0
        assert f"paired={paired}" in output.read_text().splitlines()
        stable = "true" if tag == "v6.2.0" else "false"
        assert f"stable={stable}" in output.read_text().splitlines()

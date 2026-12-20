"""Publish a verified release pair without replacing assets on a retry."""

from __future__ import annotations

import ast
import itertools
import json
import subprocess
from unittest.mock import Mock
from pathlib import Path

import pytest
import yaml

from script import editor_publish
from script.editor_publish import fingerprint, publish, registry_has_version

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


@pytest.mark.parametrize(
    ("registry", "client", "identifier", "response"),
    [
        ("open-vsx", "ovsx", "frenck.spook@6.1.1", OPEN_VSX),
        ("marketplace", "vsce", "frenck.spook", MARKETPLACE),
    ],
)
def test_registry_indexing(
    monkeypatch: pytest.MonkeyPatch,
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
    editor_publish.verify_registry(registry, TAG)
    assert [item.args for item in wait.call_args_list] == [(5,), (10,), (20,)]
    assert run.call_count == wait.call_count + 1
    for call in run.call_args_list:
        command = call.args[0]
        assert Path(command[0]).name == client
        assert command[1:] == ["show", identifier, "--json"]
        assert call.kwargs["timeout"] > 0


def test_registry_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    """An unavailable listing never turns into a successful verification."""
    run = Mock(side_effect=subprocess.CalledProcessError(1, "show"))
    monkeypatch.setattr(editor_publish.time, "sleep", Mock())
    monkeypatch.setattr(editor_publish.subprocess, "run", run)
    with pytest.raises(RuntimeError, match="Could not confirm"):
        editor_publish.verify_registry("marketplace", TAG)
    attempts = 6
    assert run.call_count == attempts


@pytest.mark.parametrize("filename", ["editor_package.py", "editor_publish.py"])
def test_runner_python_syntax(filename: str) -> None:
    """Signing and publication run on system Python outside the project environment."""
    source = Path(editor_publish.__file__).with_name(filename)
    ast.parse(source.read_text(), filename=filename, feature_version=(3, 11))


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


def test_release_host_matrix() -> None:
    """Require both hosts to exercise the exact release record used by signing."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    build, editor, sign = (jobs[name] for name in ("frontends", "editor", "sign"))
    assert editor["strategy"]["matrix"]["host"] == ["stable", "minimum"]
    assert not editor["strategy"]["fail-fast"]
    assert editor["needs"] == "frontends"
    assert set(sign["needs"]) == {"frontends", "editor"}
    assert sign["if"] == editor["if"] == "needs.frontends.outputs.stable == 'true'"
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


def test_registry_verification_retry() -> None:
    """A listing timeout can be retried without repeating an upload or exposing a PAT."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    upload = jobs["registries"]
    verify = jobs["verify-registries"]
    assert set(verify["needs"]) == {"registries", "sign"}
    assert "if" not in verify
    assert verify["permissions"] == {"contents": "read"}
    assert verify["strategy"] == upload["strategy"]
    assert set(verify["strategy"]["matrix"]["registry"]) == {"marketplace", "open-vsx"}
    assert "secrets." not in json.dumps(verify)
    assert "--verify-registry" not in json.dumps(upload)
    commands = [step["run"] for step in verify["steps"] if "run" in step]
    assert all(" publish " not in command for command in commands)
    check = next(
        step for step in verify["steps"] if "--verify-registry" in step.get("run", "")
    )
    assert check["env"]["REGISTRY"] == "${{ matrix.registry }}"
    assert check["env"]["RELEASE_TAG"] == "${{ github.event.release.tag_name }}"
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
            {"PUBLISH_EDITORS": "false", "UPLOAD": "skipped", "LISTINGS": "skipped"},
            "Registry publication disabled",
            0,
        ),
        *[
            ({job: "failure"}, "Distribution incomplete", 1)
            for job in ("BUILD", "EDITOR", "SIGN", "RELEASE", "UPLOAD", "LISTINGS")
        ],
        ({"LISTINGS": "skipped"}, "Distribution incomplete", 1),
        ({"PUBLISH_EDITORS": "false"}, "Distribution incomplete", 1),
        (
            {
                "PUBLISH_EDITORS": "false",
                "RELEASE": "failure",
                "UPLOAD": "skipped",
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
    """Only confirmed releases can report success, even with registries disabled."""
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
            "UPLOAD": "success",
            "LISTINGS": "success",
            "PUBLISH_EDITORS": "true",
            **changes,
        },
        check=False,
    )
    assert result.returncode == exit_code
    text = summary.read_text()
    assert outcome in text
    assert ("Distribution verified" in text) == (outcome == "Distribution verified")


def test_report_inputs() -> None:
    """Collect every stable gate and use the same publication choice as the build."""
    workflow = Path(__file__).parents[1] / ".github/workflows/release.yaml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    report = jobs["report"]
    gates = {
        "BUILD": "frontends",
        "EDITOR": "editor",
        "SIGN": "sign",
        "RELEASE": "release",
        "UPLOAD": "registries",
        "LISTINGS": "verify-registries",
    }
    assert set(report["needs"]) == set(gates.values())
    assert report["permissions"] == {}
    assert report["if"] == "always() && needs.frontends.outputs.stable == 'true'"
    env = report["steps"][0]["env"]
    for name, job in gates.items():
        assert env[name] == "${{ needs." + job + ".result }}"
    assert env["PUBLISH_EDITORS"] == "${{ needs.frontends.outputs.publish }}"
    assert "needs.frontends.outputs.publish == 'true'" in jobs["registries"]["if"]
    assert "vars.SPOOK_PUBLISH_EDITORS == 'true'" in jobs["registries"]["if"]
    build = jobs["frontends"]
    setting = build["outputs"]["publish"]
    assert setting == "${{ steps.tag.outputs.publish }}"
    assert any(
        step.get("env", {}).get("SPOOK_PUBLISH_EDITORS") == setting
        for step in build["steps"]
    )

"""Tests for the nightly check of the discovery catalog against its upstream.

GitHub is a fake here: a few dictionaries that answer what the script asks.
The real thing runs in `.github/workflows/discovery-catalog.yaml`.
"""

# The fake answers every call the same way, whatever repository it is for.
# pylint: disable=unused-argument
from __future__ import annotations

import copy
import datetime as dt
import email.message
import hashlib
import http.client
import importlib.util
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Self
import urllib.error

import pytest

from custom_components.spook.discovery.entries import CATALOG_PATH

if TYPE_CHECKING:
    from collections.abc import Callable
    from types import ModuleType

    from freezegun.api import FrozenDateTimeFactory

ROOT = Path(__file__).parents[2]
TODAY = dt.date(2026, 12, 1)
REPOSITORY = "meshtastic/home-assistant"
FOLDER = "custom_components/meshtastic/"

# As many lines as the real one has where the evidence cites it: the
# Bluetooth rule of the real entry points at manifest.json:13-18.
MANIFEST = (
    json.dumps({"domain": "meshtastic", "config_flow": True}, indent=2) + "\n" * 20
).encode()
FLOW = b"".join(f"line {number}\n".encode() for number in range(1, 601))


def _script() -> ModuleType:
    """Return the script the workflow runs."""
    path = ROOT / "script" / "check_discovery_catalog.py"
    spec = importlib.util.spec_from_file_location("check_discovery_catalog", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up by module name while they are made.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


script = _script()


class FakeGitHub(script.GitHub):
    """GitHub as a few dictionaries, and a list of what was written."""

    def __init__(self) -> None:
        """Start with an upstream where everything is in order."""
        super().__init__(None)
        self.api_answers: dict[str, Any] = {
            f"repos/{REPOSITORY}": {"archived": False},
            f"repos/{REPOSITORY}/releases/latest": {
                "tag_name": "v0.8.0",
                "published_at": "2026-11-25T21:00:01Z",
            },
        }
        self.files: dict[tuple[str, str, str], bytes] = {
            (REPOSITORY, "v0.8.0", FOLDER + "manifest.json"): MANIFEST,
            (REPOSITORY, "v0.8.0", FOLDER + "config_flow.py"): FLOW,
        }
        self.issues: list[dict[str, Any]] = []
        self.written: list[tuple[str, Any]] = []

    def api(self, path: str) -> Any:
        """Answer from the dictionary."""
        return copy.deepcopy(self.api_answers.get(path))

    def raw(self, repository: str, ref: str, path: str) -> bytes | None:
        """Answer from the dictionary."""
        return self.files.get((repository, ref, path))

    def filed_issues(self, repository: str) -> list[dict[str, Any]]:  # noqa: ARG002
        """Return the issues filed so far."""
        return self.issues

    def create_issue(self, repository: str, title: str, body: str) -> Any:  # noqa: ARG002
        """Remember the issue."""
        self.written.append(("create", (title, body)))
        return {"number": 42}

    def update_issue(
        self,
        repository: str,  # noqa: ARG002
        number: int,
        title: str,
        body: str,
    ) -> None:
        """Remember the update."""
        self.written.append(("update", (number, title, body)))


def _sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _entry() -> dict[str, Any]:
    """Return the meshtastic entry, reviewed at the fake's latest release."""
    entry = json.loads((CATALOG_PATH / "meshtastic.json").read_text(encoding="utf-8"))
    entry["reviewed"].update(
        ref="v0.8.0",
        manifest_sha256=_sha(MANIFEST),
        config_flow_sha256=_sha(FLOW),
    )
    return entry


def _upstream(**changes: Any) -> Any:
    """Return the Marketplace and Home Assistant as the check reads them."""
    upstream = {
        "marketplace": {REPOSITORY},
        "removed": set(),
        "core_domains": {"wled", "zeroconf"},
        "core_zeroconf": {"_http._tcp.local.": [{"domain": "x", "name": "x*"}]},
    }
    upstream.update(changes)
    return script.Upstream(**upstream)


def _check(
    github: FakeGitHub | None = None,
    entry: dict[str, Any] | None = None,
    upstream: Any = None,
) -> Any:
    return script.check_entry(
        github or FakeGitHub(),
        upstream or _upstream(),
        entry or _entry(),
        TODAY,
    )


def _released(github: FakeGitHub, flow: bytes) -> None:
    """Let upstream release v0.9.0 with another config flow."""
    github.api_answers[f"repos/{REPOSITORY}/releases/latest"] = {
        "tag_name": "v0.9.0",
        "published_at": "2026-11-30T10:00:00Z",
    }
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = MANIFEST
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "config_flow.py")] = flow


def test_a_current_entry_is_quiet() -> None:
    """Reviewed at the latest release, all still there: nothing to say."""
    result = _check()

    assert result.problems == []
    assert result.change is None


def test_the_real_entries_cite_only_files_they_hashed() -> None:
    """Every file the evidence of a real entry points at has a hash to watch."""
    for path in sorted(CATALOG_PATH.glob("*.json")):
        entry = json.loads(path.read_text(encoding="utf-8"))
        hashes = script.recorded_hashes(entry)

        assert script.citations(entry), f"{path.name} cites no lines"
        for citation in script.citations(entry):
            assert citation.file in hashes, f"{path.name}: {citation.file}"


def test_evidence_is_read_the_way_reviewers_write_it() -> None:
    """Ranges, lists and "and": the last line cited is the one that has to exist."""
    entry = _entry()
    entry["reviewed"]["evidence"] = (
        "config_flow.py:180 and 2198-2279, 12; manifest.json:32-34"
    )
    entry["rules"] = [
        {"evidence": "helpers/zeroconf.py:7 and app Zeroconf.kt"},
        {"evidence": "discovery.yml:12, not Meshtastic._http._tcp.local."},
        {"evidence": "the firmware says so (loom internal/ssdp/device_test.go:12)"},
    ]

    assert script.citations(entry) == [
        script.Citation("config_flow.py", 2279),
        script.Citation("manifest.json", 34),
        script.Citation("helpers/zeroconf.py", 7),
        script.Citation("discovery.yml", 12),
    ]


def test_a_changed_flow_is_a_change_with_its_diff() -> None:
    """Upstream released with another flow: one change, the diff, the new hashes."""
    github = FakeGitHub()
    new_flow = FLOW.replace(b"line 476\n", b"line 476, but stricter\n")
    _released(github, new_flow)

    result = _check(github)

    assert result.problems == []
    change = result.change
    assert (change.old_ref, change.new_ref) == ("v0.8.0", "v0.9.0")
    assert list(change.diffs) == ["config_flow.py"]
    assert "+line 476, but stricter" in change.diffs["config_flow.py"]
    assert change.hashes["config_flow.py"] == _sha(new_flow)


def test_a_file_gone_upstream_is_a_change() -> None:
    """A config flow that moved away is something to read again too."""
    github = FakeGitHub()
    _released(github, FLOW)
    del github.files[(REPOSITORY, "v0.9.0", FOLDER + "config_flow.py")]

    change = _check(github).change

    assert change.hashes["config_flow.py"] == "gone"
    assert "-line 1" in change.diffs["config_flow.py"]


def test_other_cited_files_are_watched_too() -> None:
    """A helper the evidence cites is hashed and compared like the flow."""
    github = FakeGitHub()
    helper = b"def is_meshtastic(name):\n    return True\n"
    github.files[(REPOSITORY, "v0.8.0", FOLDER + "helpers.py")] = helper
    entry = _entry()
    entry["reviewed"]["other_files_sha256"] = {"helpers.py": _sha(helper)}
    entry["rules"][0]["evidence"] = "helpers.py:2"

    assert _check(github, entry).change is None

    _released(github, FLOW)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "helpers.py")] = b"changed\n"

    assert list(_check(github, entry).change.diffs) == ["helpers.py"]


def _manifest(**changes: Any) -> bytes:
    """Return the manifest of the fake, with keys changed or added."""
    manifest = {"domain": "meshtastic", "config_flow": True, **changes}
    return (json.dumps(manifest, indent=2) + "\n" * 20).encode()


@pytest.mark.parametrize(
    "manifest",
    [
        pytest.param(_manifest(version="0.9.0"), id="version"),
        pytest.param(_manifest(codeowners=["@someone"]), id="codeowners"),
        pytest.param(
            _manifest(categories=["hub"], connectivity=["network"]),
            id="categories and connectivity",
        ),
        pytest.param(
            _manifest(
                documentation="https://example.com/docs",
                issue_tracker="https://example.com/issues",
            ),
            id="documentation and issue tracker",
        ),
        pytest.param(
            json.dumps({"config_flow": True, "domain": "meshtastic"}).encode(),
            id="the same content, written another way",
        ),
    ],
)
def test_a_manifest_that_changed_harmlessly_is_quiet(manifest: bytes) -> None:
    """A release that only says something else about the integration: no issue."""
    github = FakeGitHub()
    _released(github, FLOW)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = manifest

    result = _check(github)

    assert result.problems == []
    assert result.change is None


@pytest.mark.parametrize(
    "manifest",
    [
        pytest.param(_manifest(requirements=["meshtastic==2.8.0"]), id="requirements"),
        pytest.param(_manifest(zeroconf=["_meshtastic._tcp.local."]), id="a matcher"),
        pytest.param(_manifest(domain="meshtastic_2"), id="the domain"),
        pytest.param(_manifest(something_new=True), id="a key it does not know"),
        pytest.param(_manifest(something_new=None), id="a key set to null"),
        pytest.param(_manifest(config_flow=1), id="true that became 1"),
        pytest.param(
            _manifest(version="0.9.0", requirements=["meshtastic==2.8.0"]),
            id="the version and requirements",
        ),
        pytest.param(b"{ not json", id="a manifest that does not parse"),
    ],
)
def test_a_manifest_change_that_can_matter_is_a_change(manifest: bytes) -> None:
    """Anything but the harmless keys is read again, a library bump too."""
    github = FakeGitHub()
    _released(github, FLOW)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = manifest

    change = _check(github).change

    assert list(change.diffs) == ["manifest.json"]
    assert change.hashes["manifest.json"] == _sha(manifest)


def test_a_harmless_manifest_change_next_to_another_change_stays_in() -> None:
    """The issue opens for the flow, with the manifest's diff and its new hash."""
    github = FakeGitHub()
    manifest = _manifest(version="0.9.0")
    new_flow = FLOW.replace(b"line 476\n", b"line 476, but stricter\n")
    _released(github, new_flow)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = manifest

    change = _check(github).change

    assert list(change.diffs) == ["manifest.json", "config_flow.py"]
    assert '+  "version": "0.9.0"' in change.diffs["manifest.json"]
    assert change.hashes["manifest.json"] == _sha(manifest)
    assert change.hashes["config_flow.py"] == _sha(new_flow)


def test_an_integration_in_the_root_of_its_repository() -> None:
    """The Marketplace's `content_in_root`: no `custom_components` folder."""
    github = FakeGitHub()
    github.files = {
        (REPOSITORY, "v0.8.0", "hacs.json"): b'{"content_in_root": true}',
        (REPOSITORY, "v0.8.0", "manifest.json"): MANIFEST,
        (REPOSITORY, "v0.8.0", "config_flow.py"): FLOW,
    }

    result = _check(github)

    assert result.problems == []
    assert result.change is None


@pytest.mark.parametrize(
    ("breaks", "problem"),
    [
        (
            lambda world: (
                _released(world.github, FLOW),
                world.github.files.pop(
                    (REPOSITORY, "v0.9.0", FOLDER + "config_flow.py")
                ),
            ),
            "config_flow.py is not there at v0.9.0",
        ),
        (
            lambda world: world.upstream.marketplace.clear(),
            "is not in the Marketplace's catalog",
        ),
        (
            lambda world: world.upstream.removed.add(REPOSITORY),
            "was removed from the Marketplace",
        ),
        (
            lambda world: world.github.api_answers[f"repos/{REPOSITORY}"].update(
                archived=True
            ),
            "is archived",
        ),
        (
            lambda world: world.github.api_answers.pop(f"repos/{REPOSITORY}"),
            "is gone from GitHub",
        ),
        (
            lambda world: world.github.api_answers.pop(
                f"repos/{REPOSITORY}/releases/latest"
            ),
            "has no release",
        ),
        (
            lambda world: world.github.api_answers[
                f"repos/{REPOSITORY}/releases/latest"
            ].update(published_at="2025-11-30T10:00:00Z"),
            "has not released since v0.8.0 on 2025-11-30",
        ),
        (
            lambda world: world.upstream.core_domains.add("meshtastic"),
            "Home Assistant has a built-in integration named meshtastic",
        ),
        (
            lambda world: world.upstream.core_zeroconf.update(
                {"_meshtastic._tcp.local.": [{"domain": "radio"}]}
            ),
            "_meshtastic._tcp.local. is taken whole by radio",
        ),
        (
            lambda world: world.upstream.core_zeroconf.update(
                {"_meshtastic._tcp.local.": [{"domain": "radio", "name": "*"}]}
            ),
            "_meshtastic._tcp.local. is taken whole by radio",
        ),
        (
            lambda world: world.upstream.core_zeroconf.update(
                {"_Meshtastic._tcp.local.": [{"domain": "radio", "properties": {}}]}
            ),
            "_meshtastic._tcp.local. is taken whole by radio",
        ),
        (
            lambda world: world.entry["reviewed"].update(config_flow_sha256="0" * 64),
            "config_flow.py at v0.8.0 is not the file that was reviewed",
        ),
        (
            lambda world: world.entry["reviewed"].update(ref="v0.7.0"),
            "manifest.json is not there at the reviewed v0.7.0",
        ),
        (
            lambda world: world.entry["reviewed"].update(evidence="config_flow.py:601"),
            "the evidence cites config_flow.py:601, it has 600 lines at v0.8.0",
        ),
        (
            lambda world: world.entry["rules"][0].update(evidence="const.py:3"),
            "the evidence cites const.py, the review has no hash for it",
        ),
        (
            lambda world: (
                _released(world.github, FLOW),
                world.github.files.update(
                    {
                        (REPOSITORY, "v0.9.0", FOLDER + "manifest.json"): (
                            b'{"domain": "meshtastic"}'
                        )
                    }
                ),
            ),
            "v0.9.0 has no config flow",
        ),
    ],
    ids=[
        "config flow deleted upstream",
        "not in the Marketplace",
        "removed from the Marketplace",
        "archived",
        "gone",
        "never released",
        "no release in a year",
        "built in now",
        "service type taken by Home Assistant",
        "taken by a name that matches every name",
        "taken in other capitals, with empty properties",
        "reviewed file is another file",
        "reviewed release is gone",
        "evidence past the end of the file",
        "evidence in a file without a hash",
        "no config flow",
    ],
)
def test_below_the_trust_bar(
    breaks: Callable[[SimpleNamespace], Any], problem: str
) -> None:
    """Every part of the trust bar, broken on its own, is a problem."""
    world = SimpleNamespace(github=FakeGitHub(), entry=_entry(), upstream=_upstream())
    breaks(world)

    problems = _check(world.github, world.entry, world.upstream).problems

    assert any(problem in found for found in problems), problems


def _change() -> Any:
    github = FakeGitHub()
    _released(github, FLOW.replace(b"line 2\n", b"line two\n"))
    return _check(github).change


def test_the_issue_says_what_to_do() -> None:
    """Title, markers, compare link, the hashes to paste, and the diff."""
    change = _change()
    body = script.issue_body(change, "frenck/spook")

    assert script.issue_title(change) == (
        "Discovery: re-review meshtastic, upstream changed between v0.8.0 and v0.9.0"
    )
    assert body.startswith("<!-- discovery-review: meshtastic -->\n")
    assert f"<!-- discovery-change: meshtastic v0.9.0 {change.digest} -->" in body
    assert (
        "https://github.com/meshtastic/home-assistant/compare/v0.8.0...v0.9.0" in body
    )
    assert f'"config_flow_sha256": "{change.hashes["config_flow.py"]}"' in body
    assert "+line two" in body


def test_a_diff_too_long_for_an_issue_points_at_the_compare_link() -> None:
    """GitHub turns away a long body; the issue goes out without the diff."""
    change = _change()
    change.diffs = {f"file_{number}.py": "x" * 19_000 for number in range(4)}

    body = script.issue_body(change, "frenck/spook")

    assert len(body) < script.BODY_LIMIT
    assert "the compare link has it" in body


def test_a_new_change_opens_an_issue() -> None:
    """Nothing filed yet: one issue, labelled."""
    github = FakeGitHub()
    change = _change()

    line = script.file_issue(github, "frenck/spook", change, [], dry_run=False)

    assert line == "meshtastic: opened #42"
    assert len(github.written) == 1
    kind, (title, _body) = github.written[0]
    assert kind == "create"
    assert title == script.issue_title(change)


@pytest.mark.parametrize("state", ["open", "closed"])
def test_the_same_change_is_never_filed_twice(state: str) -> None:
    """Open or closed, an issue for this exact change is the answer already."""
    github = FakeGitHub()
    change = _change()
    filed = [
        {
            "number": 7,
            "state": state,
            "body": script.issue_body(change, "frenck/spook"),
        }
    ]

    line = script.file_issue(github, "frenck/spook", change, filed, dry_run=False)

    assert line == "meshtastic: #7 has this change already"
    assert not github.written


def test_an_open_issue_moves_on_when_upstream_does() -> None:
    """A newer release while the issue is open: the same issue, the new diff."""
    github = FakeGitHub()
    older = _change()
    filed = [
        {"number": 7, "state": "open", "body": script.issue_body(older, "frenck/spook")}
    ]
    newer = _change()
    newer.new_ref = "v0.9.1"

    line = script.file_issue(github, "frenck/spook", newer, filed, dry_run=False)

    assert line == "meshtastic: moved #7 on to v0.9.1"
    assert len(github.written) == 1
    kind, (number, title, _body) = github.written[0]
    assert (kind, number) == ("update", 7)
    assert "v0.9.1" in title


def test_a_closed_issue_for_an_older_change_does_not_stop_a_new_one() -> None:
    """Re-reviewed and closed, then upstream changed again: a new issue."""
    github = FakeGitHub()
    older = _change()
    filed = [
        {
            "number": 7,
            "state": "closed",
            "body": script.issue_body(older, "frenck/spook"),
        }
    ]
    newer = _change()
    newer.new_ref = "v0.9.1"

    line = script.file_issue(github, "frenck/spook", newer, filed, dry_run=False)

    assert line == "meshtastic: opened #42"


def test_a_dry_run_writes_nothing() -> None:
    """Without `--file-issues`, it only says what it would do."""
    github = FakeGitHub()

    line = script.file_issue(github, "frenck/spook", _change(), [], dry_run=True)

    assert line == "meshtastic: would open an issue"
    assert not github.written


def test_the_run_fails_below_the_trust_bar(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """A problem fails the run with an error annotation; a change alone does not."""
    # The run reads the clock itself; the fake releases are from late 2026.
    freezer.move_to(TODAY.isoformat())
    github = FakeGitHub()
    _released(github, FLOW.replace(b"line 2\n", b"line two\n"))
    monkeypatch.setattr(script, "GitHub", lambda _token: github)
    monkeypatch.setattr(script, "read_upstream", lambda _github: _upstream())
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    catalog = tmp_path / "catalog"
    catalog.mkdir()
    (catalog / "meshtastic.json").write_text(json.dumps(_entry()), encoding="utf-8")

    assert script.main(["--catalog", str(catalog)]) == 0
    assert "meshtastic: would open an issue" in summary.read_text(encoding="utf-8")

    github.api_answers[f"repos/{REPOSITORY}"]["archived"] = True

    assert script.main(["--catalog", str(catalog)]) == 1
    assert (
        "::error title=Discovery catalog: meshtastic::meshtastic/home-assistant is archived"
        in capsys.readouterr().out
    )


def test_home_assistant_is_read_from_its_generated_file() -> None:
    """The zeroconf table comes out of core's generated file without running it."""
    source = b'"""Generated."""\n\nHOMEKIT = {}\n\nZEROCONF = {"_a._tcp.local.": [{"domain": "a"}]}\n'

    assert script.generated_value(source, "ZEROCONF") == {
        "_a._tcp.local.": [{"domain": "a"}]
    }
    with pytest.raises(script.GitHubError):
        script.generated_value(source, "BLUETOOTH")


def test_a_marker_in_the_diff_does_not_count() -> None:
    """Upstream writes the diff; a marker in it never stops an issue."""
    github = FakeGitHub()
    change = _change()
    forged = script.CHANGE_MARKER.format(
        domain=change.domain, ref=change.new_ref, digest=change.digest
    )
    filed = [
        {
            "number": 7,
            "state": "closed",
            "body": f"{script.MARKER.format(domain='other')}\nsomething\n{forged}",
        }
    ]

    line = script.file_issue(github, "frenck/spook", change, filed, dry_run=False)

    assert line == "meshtastic: opened #42"


def test_the_diff_cannot_close_its_code_block() -> None:
    """A fence in upstream's code gets a longer fence around it."""
    change = _change()
    change.diffs = {"config_flow.py": "+```\n+</details>\n+``````\n"}

    body = script.issue_body(change, "frenck/spook")

    assert "```````diff\n+```\n+</details>\n+``````\n```````" in body


def test_a_tag_with_odd_characters_is_not_filed() -> None:
    """Upstream picks the tag name; one that could break the issue is a problem."""
    github = FakeGitHub()
    github.api_answers[f"repos/{REPOSITORY}/releases/latest"]["tag_name"] = (
        "v1 -->[x](https://example.com)"
    )

    result = _check(github)

    assert result.change is None
    assert any(
        "released a tag Spook will not file" in found for found in result.problems
    )


def test_other_files_never_replace_the_two_every_review_reads() -> None:
    """A second hash for the flow under other files does not hide a stale one."""
    entry = _entry()
    entry["reviewed"]["config_flow_sha256"] = "0" * 64
    entry["reviewed"]["other_files_sha256"] = {"config_flow.py": _sha(FLOW)}

    assert script.recorded_hashes(entry)["config_flow.py"] == "0" * 64
    assert "config_flow.py at v0.8.0 is not the file that was reviewed" in (
        _check(entry=entry).problems
    )


def test_a_removal_list_that_moved_stops_the_run() -> None:
    """Without the removal lists, nothing removed would pass; the run fails instead."""
    github = FakeGitHub()
    github.files[("hacs/default", "master", "integration")] = b"[]"
    github.files[("hacs/default", "master", "removed")] = b"[]"
    github.files[("hacs/default", "master", "critical")] = b"[]"

    with pytest.raises(script.GitHubError, match="blacklist list"):
        script.read_upstream(github)


def test_a_file_without_a_last_newline_still_closes_its_code_block() -> None:
    """The closing fence never ends up on the last line of the diff."""
    diff = script.unified_diff("config_flow.py", b"old", b"new ```")

    assert diff.endswith("+new ```\n")


def test_a_moved_issue_keeps_the_changes_it_had() -> None:
    """Upstream pulls the newer release: the older change is still known."""
    github = FakeGitHub()
    older = _change()
    newer = _change()
    newer.new_ref = "v0.9.1"
    filed = [
        {"number": 7, "state": "open", "body": script.issue_body(older, "frenck/spook")}
    ]

    script.file_issue(github, "frenck/spook", newer, filed, dry_run=False)
    assert len(github.written) == 1
    _kind, (_number, _title, moved) = github.written[0]
    filed[0]["body"] = moved

    assert script.markers(filed[0])[1:] == [
        script.CHANGE_MARKER.format(domain="meshtastic", ref=ref, digest=change.digest)
        for ref, change in (("v0.9.0", older), ("v0.9.1", newer))
    ]
    line = script.file_issue(github, "frenck/spook", older, filed, dry_run=False)
    assert line == "meshtastic: #7 has this change already"


@pytest.mark.parametrize("method", ["POST", "PATCH"])
def test_a_write_that_finds_nothing_failed(
    monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    """A 404 on a read is "not there"; on a write it is an error."""

    def not_found(request: Any, **_kwargs: Any) -> Any:
        raise script.urllib.error.HTTPError(
            request.full_url, 404, "Not Found", {}, None
        )

    monkeypatch.setattr(script.urllib.request, "urlopen", not_found)
    github = script.GitHub("token")

    assert github.api("repos/frenck/gone") is None
    with pytest.raises(script.GitHubError, match="404"):
        github._request(  # noqa: SLF001  # pylint: disable=protected-access
            f"{script.API}/repos/frenck/spook/issues", method=method, body={}
        )


def test_a_hacs_json_that_is_not_an_object_is_no_setting() -> None:
    """A list or a string in `hacs.json` leaves the integration where it usually is."""
    github = FakeGitHub()
    github.files[(REPOSITORY, "v0.8.0", "hacs.json")] = b'["content_in_root"]'

    assert script.integration_path(github, REPOSITORY, "v0.8.0", "meshtastic") == FOLDER


def test_upstream_text_stays_on_one_annotation_line(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """A domain with a line break in it cannot start a workflow command of its own."""
    github = FakeGitHub()
    _released(github, FLOW)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = json.dumps(
        {"domain": "x\n::stop-commands::token", "config_flow": True}
    ).encode()
    result = _check(github)

    script._report_problems([result], [])  # noqa: SLF001  # pylint: disable=protected-access

    output = capsys.readouterr().out
    assert not any(line.startswith("::stop-commands") for line in output.splitlines())
    assert script.annotation("50%\r\n::x") == "50%25%0D%0A::x"


def test_upstream_text_is_code_in_the_summary() -> None:
    """A link in upstream text is shown, never something to select."""
    github = FakeGitHub()
    _released(github, FLOW)
    github.files[(REPOSITORY, "v0.9.0", FOLDER + "manifest.json")] = json.dumps(
        {"domain": "[Review needed](https://example.com) `x`", "config_flow": True}
    ).encode()
    report: list[str] = []

    script._report_problems([_check(github)], report)  # noqa: SLF001  # pylint: disable=protected-access

    expected = (
        "- meshtastic: **below the trust bar**, `` v0.9.0 is for the domain "
        "'[Review needed](https://example.com) `x`' ``"
    )
    assert report == [expected]


def _busy(code: int, retry_after: str | None = None) -> Exception:
    """Return how GitHub answers when it turns a request away."""
    headers = email.message.Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError("https://example.com", code, "busy", headers, None)


class _Answer:
    """What `urlopen` hands back: a response to read, once."""

    def __init__(self, body: bytes) -> None:
        self._body = body

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self) -> bytes:
        """Return the body."""
        return self._body


@pytest.fixture(name="answers")
def answers_fixture(monkeypatch: pytest.MonkeyPatch) -> tuple[list[Any], list[float]]:
    """Have GitHub answer from a list, and keep the waits instead of waiting."""
    queue: list[Any] = []
    waits: list[float] = []

    def _urlopen(*_: Any, **__: Any) -> _Answer:
        answer = queue.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return _Answer(answer)

    monkeypatch.setattr(script.urllib.request, "urlopen", _urlopen)
    monkeypatch.setattr(script.time, "sleep", waits.append)
    return queue, waits


def test_a_read_github_turns_away_is_asked_again(
    answers: tuple[list[Any], list[float]],
) -> None:
    """Too many requests, a server error, a dropped connection: asked again."""
    queue, waits = answers
    queue.extend(
        [
            _busy(429),
            _busy(502),
            http.client.RemoteDisconnected("closed"),
            b"there",
        ]
    )

    assert script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md") == b"there"
    assert waits == [5, 10, 20]


def test_a_read_waits_as_long_as_github_asks_up_to_a_minute(
    answers: tuple[list[Any], list[float]],
) -> None:
    """GitHub says how long in seconds: that long, but never past a minute."""
    queue, waits = answers
    queue.extend([_busy(429, "7"), _busy(429, "3600"), b"there"])

    assert script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md") == b"there"
    assert waits == [7, 60]


def test_a_read_still_turned_away_after_three_more_tries_fails(
    answers: tuple[list[Any], list[float]],
) -> None:
    """GitHub keeps turning it away: the check says so, after three more tries."""
    queue, waits = answers
    queue.extend([_busy(429)] * 4)

    with pytest.raises(script.GitHubError, match="429"):
        script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md")
    assert waits == [5, 10, 20]


@pytest.mark.parametrize(
    "dropped",
    [
        urllib.error.URLError("no route"),
        TimeoutError(),
        http.client.IncompleteRead(b"half"),
    ],
    ids=["unreachable", "timed out", "cut off halfway"],
)
def test_a_read_whose_connection_failed_is_asked_again(
    answers: tuple[list[Any], list[float]], dropped: Exception
) -> None:
    """No answer, or half of one: asked again."""
    queue, waits = answers
    queue.extend([dropped, b"there"])

    assert script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md") == b"there"
    assert waits == [5]


def test_a_403_with_a_time_to_come_back_is_asked_again(
    answers: tuple[list[Any], list[float]],
) -> None:
    """GitHub's secondary rate limit: a 403 that says when to come back."""
    queue, waits = answers
    queue.extend([_busy(403, "30"), b"there"])

    assert script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md") == b"there"
    assert waits == [30]


def test_a_file_that_is_not_there_is_not_asked_for_again(
    answers: tuple[list[Any], list[float]],
) -> None:
    """Not found is an answer, not GitHub being busy."""
    queue, waits = answers
    queue.append(_busy(404))

    assert script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md") is None
    assert waits == []


def test_another_error_is_not_asked_for_again(
    answers: tuple[list[Any], list[float]],
) -> None:
    """A refusal that is not about being busy fails right away."""
    queue, waits = answers
    queue.append(_busy(403))

    with pytest.raises(script.GitHubError, match="403"):
        script.GitHub(None).raw(REPOSITORY, "v0.9.0", "README.md")
    assert waits == []


def test_a_write_github_turns_away_is_not_sent_again(
    answers: tuple[list[Any], list[float]],
) -> None:
    """A second one could file a second issue: a write fails right away."""
    queue, waits = answers
    queue.extend([_busy(502), b"{}"])

    with pytest.raises(script.GitHubError, match="502"):
        script.GitHub("token").create_issue(REPOSITORY, "title", "body")
    assert waits == []


def test_a_write_whose_connection_failed_says_so(
    answers: tuple[list[Any], list[float]],
) -> None:
    """Not sent again, and said as the check says what went wrong."""
    queue, waits = answers
    queue.append(urllib.error.URLError("no route"))

    with pytest.raises(script.GitHubError, match="no route"):
        script.GitHub("token").create_issue(REPOSITORY, "title", "body")
    assert waits == []

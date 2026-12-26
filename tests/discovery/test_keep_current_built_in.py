"""Tests for the nightly check of an entry Home Assistant has built in.

No repository of its own: the review was read in Home Assistant's, at a
release, and the check reads it there.
"""

from __future__ import annotations

import json
from typing import Any

from .test_keep_current import TODAY, FakeGitHub, _sha, _upstream, script

CORE = "home-assistant/core"
FOLDER = "homeassistant/components/gree_infrared/"
MANIFEST = b'{\n  "domain": "gree_infrared",\n  "config_flow": true\n}\n'
FLOW = b"".join(f"line {number}\n".encode() for number in range(1, 141))
CLIMATE = b"".join(f"line {number}\n".encode() for number in range(1, 301))


def _github() -> FakeGitHub:
    """Return GitHub with Home Assistant 2026.12.0 as its latest release."""
    github = FakeGitHub()
    github.api_answers = {
        f"repos/{CORE}": {"archived": False},
        f"repos/{CORE}/releases/latest": {
            "tag_name": "2026.12.0",
            "published_at": "2026-12-02T19:00:00Z",
        },
    }
    github.files = {
        (CORE, "2026.12.0", FOLDER + "manifest.json"): MANIFEST,
        (CORE, "2026.12.0", FOLDER + "config_flow.py"): FLOW,
        (CORE, "2026.12.0", FOLDER + "climate.py"): CLIMATE,
    }
    return github


def _entry(**reviewed: Any) -> dict[str, Any]:
    """Return a built-in entry, reviewed at Home Assistant 2026.12.0."""
    return {
        "schema_version": 2,
        "domain": "gree_infrared",
        "name": "Gree Infrared",
        "device": "Air conditioner that speaks Gree's protocol",
        "reviewed": {
            "ref": "2026.12.0",
            "manifest_sha256": _sha(MANIFEST),
            "config_flow_sha256": _sha(FLOW),
            "other_files_sha256": {"climate.py": _sha(CLIMATE)},
            "date": "2026-12-03",
            "by": "frenck",
            "evidence": "config_flow.py:102-103 aborts without an emitter, "
            "climate.py:294 decodes received frames",
            **reviewed,
        },
        "rules": [
            {
                "protocol": "infrared",
                "kind": "F",
                "match": {"decoders": ["GreeAcCommand"]},
                "evidence": "GreeAcCommand accepts 40 SmartIR climate files",
            }
        ],
    }


def _check(
    github: FakeGitHub, upstream: Any = None, entry: dict[str, Any] | None = None
) -> Any:
    return script.check_entry(
        github,
        upstream or _upstream(core_domains={"gree_infrared", "infrared"}),
        entry or _entry(),
        TODAY,
    )


def test_a_current_built_in_entry_is_quiet() -> None:
    """Read in Home Assistant's repository, at its release: nothing to say."""
    result = _check(_github())

    assert result.problems == []
    assert result.change is None


def test_a_built_in_entry_needs_no_marketplace() -> None:
    """Nothing to install, so the Marketplace's catalog is not asked."""
    result = _check(
        _github(), _upstream(marketplace=set(), core_domains={"gree_infrared"})
    )

    assert result.problems == []


def test_home_assistant_without_it_is_below_the_bar() -> None:
    """Removed from Home Assistant's development branch: the entry comes out."""
    result = _check(_github(), _upstream(core_domains={"infrared"}))

    assert result.problems == [
        "Home Assistant's development branch no longer has gree_infrared"
    ]


def test_a_new_release_of_home_assistant_with_another_decoder_is_a_change() -> None:
    """A cited file that changed is something to read again, with its diff."""
    github = _github()
    github.api_answers[f"repos/{CORE}/releases/latest"] = {
        "tag_name": "2027.1.0",
        "published_at": "2027-01-06T19:00:00Z",
    }
    climate = CLIMATE.replace(b"line 294\n", b"line 294, another decoder\n")
    github.files[(CORE, "2027.1.0", FOLDER + "manifest.json")] = MANIFEST
    github.files[(CORE, "2027.1.0", FOLDER + "config_flow.py")] = FLOW
    github.files[(CORE, "2027.1.0", FOLDER + "climate.py")] = climate

    change = _check(github).change

    assert change.repository == CORE
    assert (change.old_ref, change.new_ref) == ("2026.12.0", "2027.1.0")
    assert list(change.diffs) == ["climate.py"]
    assert "+line 294, another decoder" in change.diffs["climate.py"]


def test_a_new_release_of_home_assistant_with_new_codeowners_is_quiet() -> None:
    """Home Assistant's manifest changes for the people, not the device: no issue."""
    github = _github()
    github.api_answers[f"repos/{CORE}/releases/latest"] = {
        "tag_name": "2027.1.0",
        "published_at": "2027-01-06T19:00:00Z",
    }
    manifest = json.loads(MANIFEST)
    manifest["codeowners"] = ["@someone"]
    github.files[(CORE, "2027.1.0", FOLDER + "manifest.json")] = json.dumps(
        manifest
    ).encode()
    github.files[(CORE, "2027.1.0", FOLDER + "config_flow.py")] = FLOW
    github.files[(CORE, "2027.1.0", FOLDER + "climate.py")] = CLIMATE

    result = _check(github)

    assert result.problems == []
    assert result.change is None

    manifest["requirements"] = ["infrared-protocols==2.0.0"]
    github.files[(CORE, "2027.1.0", FOLDER + "manifest.json")] = json.dumps(
        manifest
    ).encode()

    assert list(_check(github).change.diffs) == ["manifest.json"]


def test_a_review_of_a_branch_is_below_the_bar() -> None:
    """A branch moves on: the review has to read a release, which stays put."""
    github = _github()
    for (repository, _, path), content in list(github.files.items()):
        github.files[(repository, "dev", path)] = content

    result = _check(github, entry=_entry(ref="dev"))

    assert result.problems == ["the review reads dev, not a release of Home Assistant"]


def _library(version: str) -> bytes:
    """Return Home Assistant's infrared manifest, pinning a library version."""
    requirement = f"infrared-protocols=={version}"
    return json.dumps({"domain": "infrared", "requirements": [requirement]}).encode()


def _address_entry() -> dict[str, Any]:
    """Return the entry with a rule that reads a code table."""
    entry = _entry()
    entry["rules"] = [
        {
            "protocol": "infrared",
            "kind": "A",
            "match": {
                "decoder": "NECCommand",
                "address": "0x7C87",
                "codes": ["nad.amplifier.NADAmplifierCode"],
            },
            "commands": 2,
            "evidence": "NEC 0x7C87, 3 of 3 files NAD",
        }
    ]
    return entry


def _new_release(github: FakeGitHub, library: str) -> None:
    """Have Home Assistant release 2027.1.0, the files the same, the library not."""
    github.api_answers[f"repos/{CORE}/releases/latest"] = {
        "tag_name": "2027.1.0",
        "published_at": "2027-01-06T19:00:00Z",
    }
    for path, content in (
        ("manifest.json", MANIFEST),
        ("config_flow.py", FLOW),
        ("climate.py", CLIMATE),
    ):
        github.files[(CORE, "2027.1.0", FOLDER + path)] = content
    github.files[(CORE, "2026.12.0", script.INFRARED_MANIFEST)] = _library("10.8.0")
    github.files[(CORE, "2027.1.0", script.INFRARED_MANIFEST)] = _library(library)


def test_a_new_library_is_a_change_for_a_rule_that_reads_code_tables() -> None:
    """A table can change without a line of the integration changing."""
    github = _github()
    _new_release(github, "11.0.0")

    change = _check(github, entry=_address_entry()).change

    assert change.diffs == {
        "infrared-protocols": "-infrared-protocols==10.8.0\n"
        "+infrared-protocols==11.0.0\n"
    }
    # Something to read again, not a file to record a hash of.
    assert '"infrared-protocols":' not in script.issue_body(change, "frenck/spook")


def test_the_same_library_is_no_change() -> None:
    """A new release of Home Assistant with the library it had: nothing to read."""
    github = _github()
    _new_release(github, "10.8.0")

    assert _check(github, entry=_address_entry()).change is None


def test_a_new_library_is_no_change_for_a_frame_rule() -> None:
    """A frame rule takes what the integration's own decoder takes: its files say."""
    github = _github()
    _new_release(github, "11.0.0")

    assert _check(github).change is None


def test_a_release_without_the_library_pinned_is_a_problem() -> None:
    """No pin to compare: something to look at, not a change to "None"."""
    github = _github()
    _new_release(github, "11.0.0")
    del github.files[(CORE, "2027.1.0", script.INFRARED_MANIFEST)]

    result = _check(github, entry=_address_entry())

    assert result.change is None
    assert result.problems == ["Home Assistant 2027.1.0 pins no infrared-protocols"]

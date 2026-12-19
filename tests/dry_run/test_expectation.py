"""Check the evidence needed for a dry run to establish an action request."""

from typing import Any

import pytest

from custom_components.spook.dry_run.expectation import check_expectation

_EXPECT = {
    "action": "light.turn_on",
    "target": {"entity_id": "light.hall"},
    "data": {"brightness_pct": 1},
}
_QUIET = {"no_actions": True}
_CALL = {
    "path": "action/0",
    "call": "light.turn_on",
    "entities": {"light.hall": "already"},
    "data": {"brightness_pct": 1, "other": 2},
}


def test_any_call_can_match() -> None:
    """Match only the requested fields, with numbers distinct from booleans."""
    first = {**_CALL, "data": {"brightness_pct": True}}
    answer = {"ends": "finished", "steps": [first]}
    assert check_expectation(answer, _EXPECT)["status"] == "failed"
    answer["steps"].append({**_CALL, "path": "action/1"})
    result = check_expectation(answer, _EXPECT)
    assert result["status"] == "passed"
    assert result["path"] == "action/1"


def test_no_actions_checks_requests() -> None:
    """Count even a redundant call preceding a step the walk could not predict."""
    answer = {"ends": "cannot_tell", "steps": [_CALL], "changes_nothing": True}
    assert check_expectation(answer, _QUIET)["status"] == "failed"
    assert check_expectation(answer, _EXPECT)["status"] == "passed"


@pytest.mark.parametrize(
    "extra",
    [
        {"ends": "cannot_tell"},
        {"steps": [{**_CALL, "data": "unknown: missing input"}]},
        {"steps": [{**_CALL, "random": True}]},
        {"steps": [{"call": "light.turn_on", "path": "action/0"}]},
        {"assume": {"not_found": ["sensor.missing"]}},
        {"trigger": {"not_given": ["to_state"]}},
    ],
)
def test_incomplete_evidence(extra: dict[str, Any]) -> None:
    """Avoid inferring a request or its absence from incomplete evidence."""
    answer = {"ends": "finished", "steps": [], **extra}
    for expect in (_EXPECT, _QUIET):
        assert check_expectation(answer, expect)["status"] == "inconclusive"


def test_incomplete_targets() -> None:
    """A truncated list only establishes inclusion."""
    row = {**_CALL, "more_entities": 10}
    answer = {"steps": [row], "ends": "finished"}
    assert check_expectation(answer, _EXPECT)["status"] == "passed"
    row["entities"] = {"light.other": "already"}
    assert check_expectation(answer, _EXPECT)["status"] == "inconclusive"


def test_condition_error() -> None:
    """Keep broken nested conditions from passing a check for silence."""
    answer = {
        "ends": "condition_failed",
        "conditions": {
            "checked": [{"path": "condition/0", "parts": [{"error": "private"}]}]
        },
        "steps": [],
    }
    result = check_expectation(answer, _QUIET)
    assert result["status"] == "error"
    assert result["path"] == "condition/0"
    assert "private" not in result["message"]


def test_private_data() -> None:
    """Never include the unexpected text of an action in a mismatch."""
    answer = {
        "steps": [{**_CALL, "data": {"brightness_pct": "private"}}],
        "ends": "finished",
    }
    result = check_expectation(answer, _EXPECT)
    assert result["status"] == "failed"
    assert "private" not in result["message"]

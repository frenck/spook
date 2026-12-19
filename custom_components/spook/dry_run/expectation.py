"""Check an expected action request against one dry run of the connected home."""

from __future__ import annotations

from typing import Any

from .walk import CONDITION_FAILED, ERROR, FINISHED, STOPPED


def _result(status: str, message: str, path: str | None = None) -> dict[str, str]:
    result = {"status": status, "message": message}
    if path:
        result["path"] = path
    return result


def _broken(row: dict[str, Any]) -> bool:
    """Reject broken conditions even if they prevented every call."""
    return (
        any(key in row for key in ("error", "template_errors", "not_found", "invalid"))
        or any(_broken(check) for check in row.get("checked", []))
        or any(_broken(part) for part in row.get("parts", []))
    )


def _difference(data: dict[str, Any], expected: dict[str, Any]) -> str | None:
    for key, wanted in expected.items():
        if key not in data:
            return f"Expected {key} = {wanted}, but this field was absent."
        actual = data[key]
        # JSON numbers compare by value. In Python, True also equals 1.
        if actual != wanted or isinstance(actual, bool) != isinstance(wanted, bool):
            shown = actual if isinstance(actual, (float, int)) else "a different value"
            return f"Expected {key} = {wanted}, predicted {shown}."
    return None


def _check_action(
    rows: list[dict[str, Any]], expect: dict[str, Any], *, complete: bool
) -> dict[str, str]:
    """One matching request suffices. Absence needs the whole walk."""
    action = expect["action"]
    target = expect.get("target", {}).get("entity_id")
    mismatch = None
    for row in rows:
        if row.get("call") != action:
            continue
        if target and target not in row.get("entities", {}):
            if row.get("more_entities"):
                complete = False
            continue
        if difference := _difference(row.get("data", {}), expect.get("data", {})):
            mismatch = _result("failed", difference, row["path"])
            continue
        return _result("passed", f"Found the expected {action} request.", row["path"])

    if not complete:
        return _result("inconclusive", "Spook could not check every possible request.")
    destination = f" for {target}" if target else ""
    return mismatch or _result("failed", f"No {action} request{destination} was found.")


def check_expectation(answer: dict[str, Any], expect: dict[str, Any]) -> dict[str, str]:
    """Judge requests independently of whether a device would change state."""
    rows = answer["steps"]
    checks = answer.get("conditions", {}).get("checked", [])
    broken = next((row for row in [*checks, *rows] if _broken(row)), None)
    if answer["ends"] == ERROR or broken:
        path = broken.get("path") if broken else answer.get("at")
        return _result("error", "Fix the dry run error before checking this.", path)
    if answer.get("assume", {}).get("not_found") or answer.get("trigger", {}).get(
        "not_given"
    ):
        return _result("inconclusive", "Some inputs were missing from this dry run.")

    # A row still being prepared when the walk stopped is not a request.
    complete = answer["ends"] in (FINISHED, CONDITION_FAILED, STOPPED)
    calls = []
    for row in rows:
        if "call" not in row:
            continue
        if row.get("random") or not isinstance(row.get("data", {}), dict):
            complete = False
            continue
        if "entities" not in row and "verdict" not in row:
            complete = False
            continue
        calls.append(row)

    if not expect.get("no_actions"):
        return _check_action(calls, expect, complete=complete)
    if calls:
        first = calls[0]
        return _result(
            "failed", f"Expected no actions, predicted {first['call']}.", first["path"]
        )
    if not complete:
        return _result("inconclusive", "Spook could not rule out an action request.")
    return _result("passed", "No action requests were predicted.")

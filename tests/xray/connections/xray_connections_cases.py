"""Answer a case of `tests/xray/connections/xray_connections_cases.json` with the backend.

Shared by `test_xray_connections.py` and `script/xray_connections_cases.py`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from custom_components.spook.xray.connections import GoneError, answer
from custom_components.spook.xray.connections.reading import read

CASES = Path(__file__).parent / "xray_connections_cases.json"

# What the backend says of the whole home that the panel's readers never
# did: a line's age and who leans on it, and the scope's ends and busiest
# line. Their own tests pin them.
_HOME_ONLY_BACKEND = ("home_ends", "busiest")
_HOME_LINE_ONLY_BACKEND = ("measured", "behind")


def load_cases() -> dict[str, Any]:
    """Return every case."""
    return json.loads(CASES.read_text(encoding="utf-8"))


def answer_case(
    cases: dict[str, Any], case: dict[str, Any], *, compare: bool = True
) -> dict[str, Any] | None:
    """Return what the backend answers for a case, as JSON says it.

    With `compare`, without what the recorded answers of the whole home
    never had.
    """
    reading = read(cases["overviews"][case["overview"]], cases["links"][case["links"]])
    scope = case["scope"]
    try:
        found = answer(
            reading,
            floor=scope["id"] if scope["kind"] == "floor" else None,
            area=scope["id"] if scope["kind"] == "area" else None,
        )
    except GoneError:
        return None
    found = json.loads(json.dumps(found))
    return _without_home_only(scope, found) if compare else found


def recorded(case: dict[str, Any]) -> dict[str, Any] | None:
    """Return a case's recorded answer, the way `answer_case` compares it.

    A case answered again by the script has what the backend says of the
    whole home too.
    """
    return _without_home_only(case["scope"], json.loads(json.dumps(case["answer"])))


def _without_home_only(
    scope: dict[str, Any], found: dict[str, Any] | None
) -> dict[str, Any] | None:
    """Return an answer without what the panel's readers never said."""
    if found is None or scope["kind"] != "home":
        return found

    for key in _HOME_ONLY_BACKEND:
        found.pop(key, None)
    for line in found["lines"]:
        for key in _HOME_LINE_ONLY_BACKEND:
            line.pop(key, None)
    return found

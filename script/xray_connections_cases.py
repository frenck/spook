"""Keep `tests/xray/connections/xray_connections_cases.json`: what X-ray's Connections answer.

Every case is an overview and a links answer, a scope (the whole home, a
floor or a room), and what `spook/xray/connections` answers for it. The
backend's tests read it, and the panel's tests draw from it.

    uv run python script/xray_connections_cases.py fold DIR

adds what the panel's tests ask to the file, answered by the backend: one
case per distinct overview, links and scope, each overview and links
answer stored once. A case already there stays, also one no test asks any
more: the backend's tests still hold it to it. Record DIR first, from
`frontend/`:

    XRAY_RECORD=DIR npx vitest run --project panel

A test that asks for a home no case has fails until the cases are folded:
record and fold again until none does. The cases started as what the
panel's own readers answered, before the backend took over.

    uv run python script/xray_connections_cases.py write

answers every case again with the backend, for a change that is meant.
Show what it changed in the pull request.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CASES = ROOT / "tests" / "xray" / "connections" / "xray_connections_cases.json"


def _key(value: Any) -> str:
    """Return a short, stable name for a JSON value."""
    text = json.dumps(value, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def _save(cases: dict[str, Any]) -> None:
    """Write the cases, one entry per line: a changed case is one changed line."""
    parts = []
    for section in ("cases", "links", "overviews"):
        entries = ",\n".join(
            f"  {json.dumps(key)}: "
            + json.dumps(value, sort_keys=True, separators=(",", ":"))
            for key, value in sorted(cases[section].items())
        )
        parts.append(f" {json.dumps(section)}: {{\n{entries}\n }}")
    CASES.write_text("{\n" + ",\n".join(parts) + "\n}\n", encoding="utf-8")
    size = CASES.stat().st_size
    print(  # noqa: T201
        f"{len(cases['cases'])} cases, {len(cases['overviews'])} overviews, "
        f"{len(cases['links'])} links answers: {size / 1024:.0f} KB"
    )


def fold(folder: Path) -> None:
    """Add what the tests asked to the cases file, answered by the backend.

    A case already there stays as it is: `write` answers those again.
    """
    overviews: dict[str, Any] = {}
    links: dict[str, Any] = {}
    cases: dict[str, Any] = {}
    for path in sorted(folder.glob("*.jsonl")):
        # Only a newline ends a case: `JSON.stringify` leaves a line
        # separator in a name as it is, which `splitlines` would cut at.
        for line in path.read_text(encoding="utf-8").split("\n"):
            if not line:
                continue
            recorded = json.loads(line)
            overview_key = _key(recorded["overview"])
            links_key = _key(recorded["links"])
            overviews[overview_key] = recorded["overview"]
            links[links_key] = recorded["links"]
            key = _key([overview_key, links_key, recorded["scope"]])
            cases[key] = {
                "overview": overview_key,
                "links": links_key,
                "scope": recorded["scope"],
            }
    if not cases:
        sys.exit(f"Nothing was recorded in {folder}: the cases stay as they are.")

    known = (
        json.loads(CASES.read_text(encoding="utf-8"))
        if CASES.exists()
        else {"overviews": {}, "links": {}, "cases": {}}
    )
    known["overviews"] |= overviews
    known["links"] |= links
    known["cases"] = cases | known["cases"]
    _answer(known)


def _answer(cases: dict[str, Any], *, again: bool = False) -> None:
    """Have the backend answer every case not answered yet, and save them."""
    sys.path.insert(0, str(ROOT))
    # The tests are not a package on the path until the line above.
    from tests.xray.connections.xray_connections_cases import answer_case  # noqa: PLC0415 # pylint: disable=import-outside-toplevel

    for case in cases["cases"].values():
        if again or "answer" not in case:
            case["answer"] = answer_case(cases, case, compare=False)
    _save(cases)


def write() -> None:
    """Answer every case again with the backend."""
    _answer(json.loads(CASES.read_text(encoding="utf-8")), again=True)


def main() -> None:
    """Fold or write, as asked."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    folding = commands.add_parser("fold", help="fold what the tests asked in")
    folding.add_argument("folder", type=Path)
    commands.add_parser("write", help="answer every case with the backend")
    args = parser.parse_args()
    if args.command == "fold":
        fold(args.folder)
    else:
        write()


if __name__ == "__main__":
    main()

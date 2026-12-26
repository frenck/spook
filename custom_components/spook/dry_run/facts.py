"""Spook - Your homie. What a walk says, as facts the editor words itself.

The editor speaks the language of whoever reads it, so nothing in here is a
sentence. A reason is its code with what it is about. A value is itself, and
next to it which parts of it are not known, and why: "unknown" can be a value
too, so it never stands in for one.
"""

from __future__ import annotations

from itertools import islice
from math import isfinite
from typing import Any, Final

from .plain import plain
from .why import NotSaid, Why

# How much of one value an answer holds. A template can make megabytes, and
# nobody reads those in a line of a tab.
_TEXT: Final = 1000
_ITEMS: Final = 100
_DEPTH: Final = 12


def reason(because: Why) -> dict[str, Any]:
    """Return a reason as its code, and the facts it was made of."""
    return {
        "code": because.code,
        "facts": {
            name: reason(fact) if isinstance(fact, Why) else value(fact)["value"]
            for name, fact in because.facts.items()
        },
    }


def value(found: Any) -> dict[str, Any]:
    """Return a value as JSON holds it, and what of it is not known.

    `unknown` says where in the value, by its keys, and why. There the value
    is null. `cut` says there was more of it than an answer holds.
    """
    held = _Held()
    said: dict[str, Any] = {"value": held.part(plain(found), [])}
    if held.unknown:
        said["unknown"] = held.unknown
    if held.cut:
        said["cut"] = True
    return said


# pylint: disable-next=too-few-public-methods
class _Held:
    """Goes through one value, and keeps what an answer holds of it."""

    def __init__(self) -> None:
        """Start with all of it known, and none of it left out."""
        self.unknown: list[dict[str, Any]] = []
        self.cut = False

    def part(self, found: Any, at: list[str | int]) -> Any:
        """Return one part of the value, `at` these keys of it."""
        if isinstance(found, NotSaid):
            self.unknown.append({"at": at, "why": reason(found.why)})
            return None
        if isinstance(found, (dict, list)):
            return self._parts(found, at)
        if isinstance(found, float) and not isfinite(found):
            # JSON has no way to write these, and null would be no value.
            return str(found)
        if isinstance(found, str) and len(found) > _TEXT:
            self.cut = True
            return found[:_TEXT]
        return found

    def _parts(self, found: dict[str, Any] | list[Any], at: list[str | int]) -> Any:
        """Return a mapping or a list, as much of it as an answer holds."""
        if found and len(at) >= _DEPTH:
            self.cut = True
            return type(found)()

        self.cut |= len(found) > _ITEMS
        if isinstance(found, dict):
            return {
                key: self.part(inner, [*at, key])
                for key, inner in islice(found.items(), _ITEMS)
            }
        return [
            self.part(inner, [*at, index]) for index, inner in enumerate(found[:_ITEMS])
        ]


def codes_in(found: Any) -> set[str]:
    """Return the code of every reason in a part of an answer, all the way down."""
    if isinstance(found, Why):
        return {found.code}.union(*map(codes_in, found.facts.values()))
    if isinstance(found, NotSaid):
        return codes_in(found.why)
    if isinstance(found, dict):
        return set().union(*map(codes_in, found.values()))
    if isinstance(found, (list, tuple)):
        return set().union(*map(codes_in, found))
    return set()

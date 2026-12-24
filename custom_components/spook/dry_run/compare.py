"""Spook - Your homie. What two versions do differently, at the same moment.

Both walked the same house, at the same time, with the same values pretended.
So whatever they do differently is because of how they are written.

This holds what they do against each other, not how they are written. A step
around a call that is new, or a condition that changed but still holds, does
nothing different with these values. And the steps are matched by what they
are, in the order of the run. Their number says little: one step added at the
top moves all of them.

It goes as far as both walks do. Where one of them cannot tell, nothing after
it says anything about the other, so there it ends.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from difflib import SequenceMatcher
import json
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import CONF_ALIAS, CONF_DESCRIPTION, CONF_ID
from homeassistant.helpers import config_validation as cv

from .facts import reason, value
from .waits import as_written
from .walk import CANNOT_TELL
from .why import NotSaid, Why

if TYPE_CHECKING:
    from collections.abc import Iterator

    from .walk import Walk

# What the row of a step says it does, by the name of that in an answer.
_DOES: Final = {
    "action": "call",
    "conversation": "conversation_response",
    "data": "data",
    "delay": "delay",
    "effect": "entities",
    "event": "event",
    "stop": "stop",
    "timeout": "timeout",
    "verdict": "verdict",
    "wait": "waits",
}
# A step with one of these does something. The others only decide, or set a
# variable, and show in what comes after.
_ACTS: Final = ("call", "conversation_response", "delay", "event", "stop", "waits")

# The walk stops at the conditions of an option, like action/1/choose/0. The
# step is the one with the options.
_CONDITIONS_OF_AN_OPTION: Final = re.compile(r"/choose/\d+$")

# What every run is given, so both versions read the same one.
_GIVEN: Final = frozenset({"context", "this", "trigger", "wait"})

# What is about a step, and not what it does. A step has another number in
# another version, and a name does nothing.
_LEFT_OUT: Final = frozenset({CONF_ALIAS, CONF_DESCRIPTION, CONF_ID, "note"})


@dataclass(slots=True)
class Side:
    """One version: how it is written, what it does, and how that ends."""

    validated: dict[str, Any]
    walk: Walk
    answer: dict[str, Any]


@dataclass(slots=True)
class _Did:
    """One thing a version does, on its way through."""

    path: str
    row: dict[str, Any]
    #: What says that a step in the other version is this one: the strictest
    #: first, the loosest last.
    is_like: tuple[str, ...]
    #: What a wait waits for, as it is written.
    waits_for: str
    #: The conditions of its options, as they are written.
    options: list[str]
    #: Whether the walk stopped here, and cannot tell what comes next.
    stops: bool = False


@dataclass(slots=True)
class Compared:
    """What is different, how far that was looked at, and what is not sure."""

    differences: list[dict[str, Any]] = field(default_factory=list)
    #: The step in each version where the comparison ends, when it does early.
    until: dict[str, str | None] | None = None
    #: What may be different: one of the two is not known.
    not_known: list[dict[str, Any]] = field(default_factory=list)

    def answer(self) -> dict[str, Any]:
        """Return it, with whether both do the same: null when Spook cannot tell."""
        # A loop comes by the same step in every round.
        self.differences = _each_once(self.differences)
        self.not_known = _each_once(self.not_known)
        same: bool | None = not self.differences
        if same and (self.until is not None or self.not_known):
            same = None
        return {
            "same": same,
            "differences": self.differences,
            "not_known": self.not_known,
            "until": self.until,
        }


def _each_once(found: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return these with one for each step: all of what is different in it."""
    once: list[dict[str, Any]] = []
    for one in found:
        where = {key: value for key, value in one.items() if key != "different"}
        before = next((other for other in once if where.items() <= other.items()), None)
        if before is None:
            once.append(one)
        elif "different" in one:
            different = [*before["different"], *one["different"]]
            before["different"] = list(dict.fromkeys(different))
    return once


def compared(saved: Side, draft: Side) -> dict[str, Any]:
    """Return what the saved version and the draft do differently."""
    if _text(_without_names(saved.validated)) == _text(_without_names(draft.validated)):
        return {**Compared().answer(), "identical": True}

    found = Compared()
    holds = {"saved": _result(saved), "draft": _result(draft)}
    if None in holds.values():
        found.until = {
            name: "condition" if held is None else None for name, held in holds.items()
        }
        return found.answer()
    if holds["saved"] != holds["draft"]:
        found.differences.append({"what": "conditions", **holds})

    for one, other in _matched(_did(saved), _did(draft)):
        if (one and one.stops) or (other and other.stops):
            found.until = {
                "saved": one.path if one else None,
                "draft": other.path if other else None,
            }
            break
        _hold(found, one, other)
    else:
        _hold_the_ends(found, saved, draft)

    _put_moved_steps_together(found)
    return found.answer()


def _result(side: Side) -> bool | None:
    """Return what the conditions at the top say. Skipped or none, they hold."""
    if side.answer.get("ends") == CANNOT_TELL and not side.answer["at"].startswith(
        ("action", "sequence")
    ):
        return None
    return side.answer.get("conditions", {}).get("result", True)


def _did(side: Side) -> list[_Did]:
    """Return what a version does, in the order of the run."""
    # Also where only a script that runs beside the rest cannot be told.
    stop = next(iter(side.walk.stops), None)
    rows = side.walk.steps if stop is None else side.walk.steps[: stop.after]
    did = [_one(side, row["path"], row) for row in rows if "skipped" not in row]

    if stop is not None:
        path = _CONDITIONS_OF_AN_OPTION.sub("", stop.at)
        if not did or did[-1].path != path:
            did.append(_one(side, path, {}))
        did[-1].stops = True
    return did


def _one(side: Side, path: str, row: dict[str, Any]) -> _Did:
    """Return one step, with what tells it from the others."""
    written = _without_names(as_written(side.walk.walked[path]))
    kind = cv.determine_script_action(side.walk.walked[path])
    about = {
        key: written[key]
        for key in ("action", "event", "target", "if", "scene", "entity_id")
        if key in written
    }
    return _Did(
        path,
        row,
        (
            _text([kind, written, _outcome(row)]),
            _text([kind, written]),
            _text([kind, about]),
            _text([kind, written.get("action"), written.get("event")]),
        ),
        _text([written.get("wait_template"), written.get("wait_for_trigger")]),
        [_text(option["conditions"]) for option in written.get("choose") or ()],
    )


def _without_names(written: Any) -> Any:
    """Return a part of a configuration without what does nothing."""
    if isinstance(written, dict):
        return {
            key: _without_names(inner)
            for key, inner in as_written(written).items()
            if key not in _LEFT_OUT
        }
    if isinstance(written, list):
        return [_without_names(inner) for inner in written]
    return written


def _text(written: Any) -> str:
    """Return a part of a configuration as text, to hold against another."""
    return json.dumps(as_written(written), sort_keys=True, default=str)


def _matched(
    saved: list[_Did], draft: list[_Did], strictness: int = 0
) -> Iterator[tuple[_Did | None, _Did | None]]:
    """Return the steps of both, side by side, in the order of the run.

    First what is written the same and does the same, then in between those
    what is written the same, and so on, down to the same kind of step. What
    is left is only in one of them.
    """
    if not saved or not draft or strictness == len(saved[0].is_like):
        yield from ((one, None) for one in saved)
        yield from ((None, other) for other in draft)
        return

    matcher = SequenceMatcher(
        None,
        [one.is_like[strictness] for one in saved],
        [other.is_like[strictness] for other in draft],
        autojunk=False,
    )
    from_saved = from_draft = 0
    for block in matcher.get_matching_blocks():
        yield from _matched(
            saved[from_saved : block.a], draft[from_draft : block.b], strictness + 1
        )
        for index in range(block.size):
            yield saved[block.a + index], draft[block.b + index]
        from_saved, from_draft = block.a + block.size, block.b + block.size


def _hold(found: Compared, one: _Did | None, other: _Did | None) -> None:
    """Hold one step against the same one in the other version."""
    if one is None or other is None:
        for name, only in (("saved", one), ("draft", other)):
            if only is not None and _acts(only.row):
                found.differences.append(
                    {"what": "only", "in": name, name: only.path, "like": only.is_like}
                )
        return

    paths = {"saved": one.path, "draft": other.path}
    if _went_another_way(one, other):
        found.differences.append({"what": "branch", **paths})
    different, not_known = _differ(one, other)
    if different:
        found.differences.append({"what": "step", **paths, "different": different})
    if not_known:
        found.not_known.append({"what": "step", **paths, "different": not_known})


def _differ(one: _Did, other: _Did) -> tuple[list[str], list[str]]:
    """Return what a step does otherwise, and what of that is not known."""
    different: list[str] = []
    not_known: list[str] = []
    for name, key in _DOES.items():
        before, after = one.row.get(key), other.row.get(key)
        if name == "effect" and set(before or ()) != set(after or ()):
            different.append("entities")
        elif not (_not_known(before) or _not_known(after)):
            if _known(before) != _known(after):
                different.append(name)
        elif not _is_the_same_unknown(one, other, key):
            not_known.append(name)

    both_wait = one.row.get("waits") and other.row.get("waits")
    if both_wait and one.waits_for != other.waits_for:
        different.append("wait")
    return different, not_known


def _is_the_same_unknown(one: _Did, other: _Did, key: str) -> bool:
    """Return whether what is not known is surely the same in both.

    The step is written the same, and reads the same thing: what started the
    run, or the home after a step that both of them took. Not a variable of
    the run: each version sets those in its own way.
    """
    if one.is_like[1] != other.is_like[1]:
        return False
    before, after = one.row.get(key), other.row.get(key)
    return _known(before) == _known(after) and _reads(before) <= _GIVEN


def _reads(found: Any) -> set[str]:
    """Return the names of the variables that make this not known."""
    if isinstance(found, NotSaid):
        return _reads(found.why)
    if isinstance(found, Why):
        names = set().union(*map(_reads, found.facts.values()))
        if found.code == "reads_unknown":
            names.add(found.facts["name"].partition(".")[0])
        return names
    if isinstance(found, dict):
        return set().union(*map(_reads, found.values()))
    if isinstance(found, list):
        return set().union(*map(_reads, found))
    return set()


def _went_another_way(one: _Did, other: _Did) -> bool:
    """Return whether a step took another branch in one version.

    An option is the same one by its number, or by its conditions: it has
    another number when somebody adds an option above it.
    """
    ways = [did.row.get("if", did.row.get("choose")) for did in (one, other)]
    if ways[0] == ways[1]:
        return False
    if not all(isinstance(way, int) for way in ways):
        return True
    return one.options[ways[0]] != other.options[ways[1]]


def _hold_the_ends(found: Compared, saved: Side, draft: Side) -> None:
    """Hold how both runs end against each other."""
    ends = []
    for side in (saved, draft):
        end = {
            key: _known(side.answer.get(key))
            for key in ("ends", "error", "stop", "response")
        }
        ends.append(end)
    if ends[0] == ends[1]:
        return
    if {"finished", "condition_failed"} == {end["ends"] for end in ends} and any(
        difference["what"] == "conditions" for difference in found.differences
    ):
        # Said already.
        return
    unsure = any(_not_known(side.answer.get("response")) for side in (saved, draft))
    (found.not_known if unsure else found.differences).append({"what": "end"})


def _put_moved_steps_together(found: Compared) -> None:
    """Say that a step moved, rather than that each has one the other lacks."""
    only = [
        difference for difference in found.differences if difference["what"] == "only"
    ]
    for one in only:
        if one["in"] != "saved":
            continue
        other = next(
            (
                other
                for other in only
                if other["in"] == "draft"
                and "moved" not in other
                and other["like"][0] == one["like"][0]
            ),
            None,
        )
        if other is None:
            continue
        other["moved"] = True
        one["what"] = "order"
        one["draft"] = other["draft"]
        del one["in"]

    found.differences = [
        {key: inner for key, inner in difference.items() if key != "like"}
        for difference in found.differences
        if "moved" not in difference
    ]


def _acts(row: dict[str, Any]) -> bool:
    """Return whether a step does something, or only decides."""
    return any(key in row for key in _ACTS)


def _outcome(row: dict[str, Any]) -> Any:
    """Return what a step does, to hold against that of another."""
    return {key: _known(row[key]) for key in _DOES.values() if key in row}


def _not_known(found: Any) -> bool:
    """Return whether a part of what a step does is not known."""
    if isinstance(found, (Why, NotSaid)):
        return True
    if isinstance(found, dict):
        return any(map(_not_known, found.values()))
    if isinstance(found, list):
        return any(map(_not_known, found))
    return False


def _known(found: Any) -> Any:
    """Return what a step does, with what is not known by its reason.

    Without the steps such a reason names: the same step has another number
    in the other version.
    """
    if isinstance(found, Why):
        return _without_steps(reason(found))
    if isinstance(found, NotSaid):
        return _without_steps(reason(found.why))
    if isinstance(found, dict):
        return {key: _known(inner) for key, inner in found.items()}
    if isinstance(found, list):
        return [_known(inner) for inner in found]
    return value(found)["value"]


def _without_steps(facts: dict[str, Any]) -> dict[str, Any]:
    """Return a reason without the steps it names, all the way down."""
    return {
        key: _without_steps(inner) if isinstance(inner, dict) else inner
        for key, inner in facts.items()
        if key != "step"
    }

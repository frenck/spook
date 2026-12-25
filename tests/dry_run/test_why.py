"""Tests for the reasons of a dry run: a code, its facts, its words."""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

from custom_components.spook import dry_run
from custom_components.spook.dry_run.why import (
    WORDS,
    NotSaid,
    Why,
    facts_of,
    in_words,
    not_said,
    why,
)

_SPOOK = Path(dry_run.__file__).parent.parent
_USES = [
    *sorted((_SPOOK / "dry_run").glob("*.py")),
    _SPOOK / "ectoplasms/spook/websocket/editor/runs/dry_run.py",
    _SPOOK / "writing/saved_version.py",
]


def test_a_reason_is_its_words() -> None:
    """Test an agent reads the sentence, and the code and facts are still there."""
    reason = why("fields_not_given", names=["brightness", "room"])

    assert reason == (
        "Fields not given: brightness, room. Templates read them as undefined, "
        "like a run without them."
    )
    assert reason.code == "fields_not_given"
    assert reason.facts == {"names": ["brightness", "room"]}


def test_a_code_nobody_wrote_down_cannot_be_used() -> None:
    """Test a reason without words fails, rather than being left out."""
    with pytest.raises(KeyError):
        why("because_i_say_so")
    with pytest.raises(KeyError):
        why("drawn_from")


def test_an_answer_in_words() -> None:
    """Test every reason in an answer is plain text for an agent."""
    answer = in_words({"why": why("drawn"), "data": [not_said(why("drawn")), 1]})

    assert answer == {
        "why": "it is drawn at random",
        "data": ["unknown: it is drawn at random", 1],
    }
    assert not isinstance(answer["why"], Why)
    assert not isinstance(answer["data"][0], NotSaid)


def _used() -> set[tuple[str, frozenset[str] | None]]:
    """Return every code the walk names, with the facts it gives there."""
    used: set[tuple[str, frozenset[str] | None]] = set()
    for module in _USES:
        for node in ast.walk(ast.parse(module.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and node.value in WORDS:
                used.add((node.value, None))
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "why"
                and isinstance(node.args[0], ast.Constant)
            ):
                facts = frozenset(word.arg or "" for word in node.keywords)
                used.add((node.args[0].value, facts))
    return used


def test_every_code_is_used_with_its_facts() -> None:
    """Test no code has words nobody says, or facts its words do not have."""
    used = _used()

    # The table itself names every code once: only what is outside it counts.
    outside = {
        node.value
        for module in _USES
        if module.name != "why.py"
        for node in ast.walk(ast.parse(module.read_text(encoding="utf-8")))
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    }
    # A repeat is walked now. Its code stays: whoever reads these knows it.
    assert set(WORDS) - outside <= {"home_assistant", "repeat_not_walked"}
    for code, facts in used:
        if facts is not None:
            assert facts == set(facts_of(code)), code

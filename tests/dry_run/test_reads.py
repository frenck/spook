"""Tests for the notes of what a walk really looked at."""

from __future__ import annotations

from collections.abc import Sized
from dataclasses import fields
from datetime import UTC, datetime

from jinja2 import Undefined

from homeassistant.core import State

from custom_components.spook.dry_run import reads
from custom_components.spook.dry_run.reads import Reads

# How many more there are than are kept.
MORE = 5
HALL = State("light.hall", "on", {"brightness": 40})


def test_only_what_is_read_while_taking_notes() -> None:
    """Test a look ahead is no read, and one read twice at a step is one."""
    notes = Reads()

    notes.state(HALL)
    assert not notes.found

    with notes.at("action/0"), notes.taking():
        notes.state(HALL)
        notes.state(HALL)
        with notes.at("action/1"):
            notes.state(HALL)
    notes.state(HALL)

    assert list(notes.found.values()) == [
        {"step": "action/0", "entity_id": "light.hall", "value": "on"},
        {"step": "action/1", "entity_id": "light.hall", "value": "on"},
    ]


def test_each_kind_of_read() -> None:
    """Test an attribute, there or not, the clock, and an entity that is gone."""
    notes = Reads()
    now = datetime(2026, 1, 1, tzinfo=UTC)

    with notes.taking():
        notes.attribute(HALL, "brightness")
        notes.attribute(HALL, "effect")
        notes.attributes(HALL)
        notes.missing("light.gone")
        notes.clock(now)
        notes.since(HALL, of_now=False)

    assert [
        {key: said for key, said in read.items() if key != "step"}
        for read in notes.found.values()
    ] == [
        {"entity_id": "light.hall", "attribute": "brightness", "value": 40},
        {"entity_id": "light.hall", "attribute": "effect", "missing": True},
        {"entity_id": "light.hall", "all_attributes": True},
        {"entity_id": "light.gone", "missing": True},
        {"clock": now},
        {"entity_id": "light.hall", "since": HALL.last_changed},
    ]


def test_what_has_no_name_is_not_noted() -> None:
    """Test an attribute asked for by a variable that holds nothing."""
    notes = Reads()

    with notes.taking():
        notes.attribute(HALL, Undefined())
        notes.missing(Undefined())

    assert not notes.found


def test_what_was_refused_is_noted_too() -> None:
    """Test a state that says nothing at another time is one to give a value."""
    notes = Reads()

    notes.state(HALL, of_now=True)

    assert [read["of_now"] for read in notes.found.values()] == [True]


def test_there_is_an_end_to_it() -> None:
    """Test a template over the whole home keeps a few, and forgets the rest."""
    notes = Reads()

    with notes.taking():
        for _twice in range(2):
            _read_lights(notes, reads.MOST)
        assert notes.more is False

        for _twice in range(2):
            _read_lights(notes, reads.MOST + MORE)
        assert notes.more is True

    assert [read["entity_id"] for read in notes.found.values()] == [
        f"light.x{number}" for number in range(reads.MOST)
    ]
    held = (getattr(notes, part.name) for part in fields(notes))
    assert sum(len(part) for part in held if isinstance(part, Sized)) == reads.MOST


def _read_lights(notes: Reads, count: int) -> None:
    """Read this many lights, always the same first ones."""
    for number in range(count):
        notes.state(State(f"light.x{number}", "on"))

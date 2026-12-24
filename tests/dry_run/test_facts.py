"""Tests for reasons and values as the editor gets them."""

from __future__ import annotations

from datetime import UTC, datetime

from custom_components.spook.dry_run.facts import codes_in, reason, value
from custom_components.spook.dry_run.unknown import Unknown
from custom_components.spook.dry_run.why import not_said, of_home_assistant, why


LONG = list(range(5000))


def test_a_reason_is_its_code_and_its_facts() -> None:
    """Test a reason inside a reason is one too, and no English comes along."""
    changes = why("step_changes", step="action/0")

    assert reason(why("reads_changed", entity_id="light.hall", because=changes)) == {
        "code": "reads_changed",
        "facts": {
            "entity_id": "light.hall",
            "because": {"code": "step_changes", "facts": {"step": "action/0"}},
        },
    }


def test_what_home_assistant_says_is_marked_and_cleaned() -> None:
    """Test its words go in as its words, without the value it choked on."""
    said = reason(of_home_assistant("could not convert string to float: 'hunter2'"))

    assert said["code"] == "home_assistant"
    assert "hunter2" not in said["facts"]["said"]


def test_a_value_says_what_of_it_is_not_known() -> None:
    """Test a value that says unknown is told from one that is not known."""
    trigger = Unknown("trigger", why("no_trigger_given"))
    no_trigger = {"code": "no_trigger_given", "facts": {}}
    reads = {
        "code": "reads_unknown",
        "facts": {"name": "trigger", "because": no_trigger},
    }

    assert value({"said": "unknown", "who": [1, trigger]}) == {
        "value": {"said": "unknown", "who": [1, None]},
        "unknown": [{"at": ["who", 1], "why": reads}],
    }
    assert value(not_said(why("drawn")))["value"] is None


def test_a_value_fits_in_an_answer() -> None:
    """Test a value a template made large is cut, and says so."""
    assert value("a" * 5000) == {"value": "a" * 1000, "cut": True}
    assert len(value(LONG)["value"]) < len(LONG)
    assert value(LONG)["cut"] is True

    deep: list[object] = []
    for _ in range(50):
        deep = [deep]
    assert value(deep)["cut"] is True


def test_a_value_is_what_json_can_hold() -> None:
    """Test a moment is text, and what JSON cannot write is no null."""
    assert value(datetime(2026, 1, 1, tzinfo=UTC)) == {
        "value": "2026-01-01T00:00:00+00:00"
    }
    assert value(float("nan")) == {"value": "nan"}


def test_every_reason_in_a_part_of_an_answer() -> None:
    """Test a reason is found however deep it is."""
    inner = why("reads_unknown", name="trigger", because=why("no_trigger_given"))

    assert codes_in({"a": [not_said(inner)], "b": 1}) == {
        "reads_unknown",
        "no_trigger_given",
    }

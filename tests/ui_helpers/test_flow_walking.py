"""Tests for walking a config or options flow with what a caller gave."""

# The filling in of one form is what decides what a hidden field does, and
# there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access
from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.ui_helpers import flow_walking

pytestmark = pytest.mark.skipif(
    flow_walking.add_visible_conditions_to_serialized_schema is None,
    reason="Home Assistant hides no field of a form before 2027.1",
)

CUSTOM_ONLY = {"field": "period", "value": "custom"}


def _fields(*extra: dict[str, Any]) -> list[dict[str, Any]]:
    """Return a form with a period, and a start shown for a custom one."""
    return [
        {"name": "period", "type": "string", "required": True, "default": "today"},
        {"name": "start", "type": "string", "required": True, "visible": CUSTOM_ONLY},
        *extra,
    ]


def test_a_hidden_field_is_not_asked_for() -> None:
    """Test a required field the form hides is not missing."""
    values, missing = flow_walking._fill(_fields(), {}, keep_current=False)

    assert values == {}
    assert missing == []


def test_a_shown_field_is_asked_for() -> None:
    """Test the same field, shown, is missing when not given."""
    values, missing = flow_walking._fill(
        _fields(), {"period": "custom"}, keep_current=False
    )

    assert values == {"period": "custom"}
    assert missing == ["start"]


def test_a_hidden_field_given_is_not_taken() -> None:
    """Test a field given while hidden is left out, so it shows as ignored.

    Home Assistant drops it before it checks the form, so it would not be
    saved. Sent along, it would count as taken.
    """
    values, missing = flow_walking._fill(
        _fields(), {"period": "today", "start": "{{ now() }}"}, keep_current=False
    )

    assert values == {"period": "today"}
    assert missing == []


def test_what_a_hidden_section_requires_is_not_asked_for() -> None:
    """Test a hidden section is skipped with all of its fields."""
    advanced = {
        "name": "advanced",
        "type": "expandable",
        "visible": CUSTOM_ONLY,
        "schema": [{"name": "token", "type": "string", "required": True}],
    }

    values, missing = flow_walking._fill(
        _fields(advanced), {"advanced": {}}, keep_current=False
    )

    assert values == {}
    assert missing == []


def test_a_hidden_field_in_a_shown_section_is_ignored() -> None:
    """Test a field given while hidden inside a section is said to be ignored.

    The section is taken, so without saying so the field would vanish
    without a word.
    """
    advanced = {
        "name": "advanced",
        "type": "expandable",
        "schema": [
            {"name": "port", "type": "integer"},
            {"name": "token", "type": "string", "visible": CUSTOM_ONLY},
        ],
    }
    fields = _fields(advanced)
    given = {"advanced": {"port": 80, "token": "secret"}}

    values, missing = flow_walking._fill(fields, given, keep_current=False)

    assert values == {"advanced": {"port": 80}}
    assert missing == []
    assert flow_walking._not_taken_in_sections(fields, given, values) == [
        "advanced.token"
    ]

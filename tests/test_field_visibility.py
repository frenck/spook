"""Tests for the action and trigger fields that hide each other.

A field with a `visible` condition leaves the editor while the condition does
not hold, and the editor then drops its value too. So a field may only hide
when Spook would refuse it, or do nothing with it.
"""

from __future__ import annotations

import importlib
import inspect
from itertools import combinations
from pathlib import Path
from typing import Any

import pytest
import yaml

from custom_components.spook.services import AbstractSpookServiceBase

SPOOK_ROOT = Path(__file__).parents[1] / "custom_components" / "spook"


def _descriptions(file_name: str) -> dict[str, Any]:
    """Return the descriptions in one of Spook's YAML files."""
    descriptions: dict[str, Any] = yaml.safe_load(
        (SPOOK_ROOT / file_name).read_text("utf-8")
    )
    return descriptions


SERVICES = _descriptions("services.yaml")
TRIGGERS = _descriptions("triggers.yaml")


def _conditions(description: dict[str, Any], field: str) -> list[dict[str, Any]]:
    """Return what has to hold for a field to show."""
    visible = description["fields"][field].get("visible", [])
    return visible if isinstance(visible, list) else [visible]


def _hides_for(description: dict[str, Any], field: str, other: str) -> bool:
    """Return whether a field hides once the other one is filled in."""
    return {"field": other, "operator": "not_exists"} in _conditions(description, field)


def _exclusive_fields() -> list[tuple[str, str, str]]:
    """Return every two fields of an action of which it takes only one."""
    found = set()
    for module_file in SPOOK_ROOT.glob("ectoplasms/*/services/*.py"):
        parts = module_file.relative_to(SPOOK_ROOT).with_suffix("").parts
        module = importlib.import_module(".".join(("custom_components.spook", *parts)))

        for _, service in inspect.getmembers(module, inspect.isclass):
            if service.__module__ != module.__name__ or not issubclass(
                service, AbstractSpookServiceBase
            ):
                continue

            schema = getattr(service, "schema", None)
            if not isinstance(schema, dict):
                continue

            groups: dict[str, list[str]] = {}
            for key in schema:
                if group := getattr(key, "group_of_exclusion", None):
                    groups.setdefault(group, []).append(str(key))

            action = f"{service.domain}_{service.service}"
            found.update(
                (action, *pair)
                for fields in groups.values()
                for pair in combinations(fields, 2)
            )
    return sorted(found)


EXCLUSIVE_FIELDS = _exclusive_fields()


def test_exclusive_fields_are_found() -> None:
    """The walk finds them, or the test below would pass on nothing."""
    assert ("repairs_snooze", "duration", "until") in EXCLUSIVE_FIELDS


@pytest.mark.parametrize(("action", "first", "second"), EXCLUSIVE_FIELDS)
def test_the_editor_offers_only_one_of_two_exclusive_fields(
    action: str, first: str, second: str
) -> None:
    """Of two fields an action does not take together, one hides."""
    description = SERVICES[action]

    # Not both ways: Home Assistant refuses fields that hide each other.
    assert _hides_for(description, first, second) != _hides_for(
        description, second, first
    )


def test_shift_hides_for_a_new_end() -> None:
    """The action refuses these two itself, outside its schema."""
    assert _hides_for(SERVICES["calendar_update_event"], "shift", "new_end")


@pytest.mark.parametrize(
    ("action", "field", "switch"),
    [
        ("backup_create_manual", "include_apps", "include_all_apps"),
        ("homeassistant_restart", "force", "safe_mode"),
    ],
)
def test_a_field_hides_while_a_switch_is_on(
    action: str, field: str, switch: str
) -> None:
    """A switch never touched has no value, and must not hide anything."""
    assert _conditions(SERVICES[action], field) == [
        {"field": switch, "operator": "not_eq", "value": True}
    ]


@pytest.mark.parametrize(
    ("field", "other"),
    [("not_from", "from"), ("not_to", "to"), ("attribute_changes", "attribute")],
)
def test_state_changed_hides_what_it_cannot_use(field: str, other: str) -> None:
    """The trigger refuses the first two, and ignores the last one."""
    assert _hides_for(TRIGGERS["state_changed"], field, other)


def test_blip_tolerance_shows_with_a_duration() -> None:
    """The trigger refuses a tolerance without a duration to be tolerant in."""
    assert _conditions(TRIGGERS["state_changed"], "blip_tolerance") == [
        {"field": "for", "operator": "exists"}
    ]

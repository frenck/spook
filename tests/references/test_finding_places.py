"""Tests for finding where in a configuration a finding is written."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.references.finding_places import Place, find_place


def _place(config: Any, *findings: str, kind: Any = None) -> Place | None:
    """Look a finding up in an automation."""
    return find_place(config, findings, kind, has_steps=True)


@pytest.mark.parametrize(
    ("config", "place"),
    [
        (
            {"triggers": [{"trigger": "state", "entity_id": "light.gone"}]},
            Place(("triggers", 0, "entity_id"), "light.gone"),
        ),
        (
            {"actions": [{"target": {"entity_id": ["light.hall", "light.gone"]}}]},
            Place(("actions", 0, "target", "entity_id", 1), "light.gone"),
        ),
        (
            {"entity_id": "light.hall, Light.Gone"},
            Place(("entity_id",), "Light.Gone"),
        ),
        (
            {"value_template": "{{ states.light.gone.state }}"},
            Place(("value_template",), "light.gone"),
        ),
        (
            {"data": {"entities": {"light.gone": "on"}}},
            Place(("data", "entities", "light.gone"), "light.gone"),
        ),
        ({"value_template": "{{ states('light.gone_too') }}"}, None),
        ({"value_template": "{{ states('my_light.gone') }}"}, None),
        ({"message": "The light.gone is no more"}, None),
        ({"entity_id": "light.hall"}, None),
    ],
)
def test_entity(config: dict[str, Any], place: Place | None) -> None:
    """An entity ID is found however Home Assistant takes one."""
    assert _place(config, "light.gone", kind="entity") == place


def test_entity_that_runs_first() -> None:
    """A switched off step, and a text for people, is not what was found."""
    config = {
        "alias": "light.gone",
        "description": "{{ states('light.gone') }}",
        "actions": [
            {"enabled": False, "entity_id": "light.gone"},
            {"data": {"enabled": False, "entity_id": "light.gone"}},
            {"entity_id": "light.gone"},
        ],
    }

    assert _place(config, "light.gone", kind="entity") == Place(
        ("actions", 1, "data", "entity_id"), "light.gone"
    )


def test_title() -> None:
    """A title is for people, unless it is a template."""
    assert _place({"title": "light.gone"}, "light.gone", kind="entity") is None

    template = "{{ states('light.gone') }}"
    assert _place({"title": template}, "light.gone", kind="entity") == Place(
        ("title",), "light.gone"
    )


def test_word_written_once() -> None:
    """An area has a place while nothing else is written like it."""
    area = {"target": {"area_id": "kitchen"}}

    assert _place([area], "kitchen", kind="area") == Place(
        (0, "target", "area_id"), "kitchen"
    )
    # Twice the same field is twice the finding.
    assert _place([area, {"area_id": ["kitchen"]}], "kitchen", kind="area") == Place(
        (0, "target", "area_id"), "kitchen"
    )
    # Either can be it.
    assert _place([{"message": "kitchen"}, area], "kitchen", kind="area") is None
    assert _place([{"value": "{{ kitchen }}"}, area], "kitchen", kind="area") is None
    # A key is not an area.
    assert _place({"kitchen": 1}, "kitchen", kind="area") is None


def test_attribute() -> None:
    """A finding about an attribute is at its entity, if that is there once."""
    template = "{{ state_attr('light.hall', 'glow') }}"

    for finding in ("light.hall:glow", 'light.hall[glow]:"on"'):
        assert _place({"value_template": template}, finding) == Place(
            ("value_template",), "light.hall"
        )

    assert (
        _place(
            [{"value_template": template}, {"entity_id": "light.hall"}],
            "light.hall:glow",
        )
        is None
    )


def test_dashboard_icon() -> None:
    """The icon of a view is found, the one of the sidebar is not in here."""
    config = {"views": [{"icon": "mdi:gone", "enabled": False}]}

    def place(finding: str) -> Place | None:
        return find_place(config, [finding], None, has_steps=False)

    assert place("mdi:gone in a view") == Place(("views", 0, "icon"), "mdi:gone")
    assert place("mdi:gone in the sidebar") is None


def test_next_finding() -> None:
    """The first finding with a place counts."""
    assert _place(
        {"entity_id": "light.gone"}, "light.unknown", "light.gone", kind="entity"
    ) == Place(("entity_id",), "light.gone")


def test_bounds() -> None:
    """No place is deeper or longer than an editor takes."""
    config: Any = "light.gone"
    for _ in range(64):
        config = [config]

    assert _place(config, "light.gone", kind="entity") == Place((0,) * 64, "light.gone")
    assert _place([config], "light.gone", kind="entity") is None
    assert _place({"action": "a" * 256}, "a" * 256) is None
    assert _place({"action": ""}, "") is None


def test_configuration_that_holds_itself() -> None:
    """A YAML alias can point back to where it is."""
    config: list[Any] = []
    config.extend([config, "light.gone"])

    assert _place(config, "light.gone", kind="entity") == Place((1,), "light.gone")

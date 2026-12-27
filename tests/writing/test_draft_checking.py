"""Tests for what Spook's draft check says about the templates of a draft."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from custom_components.spook.writing import draft_checking
from custom_components.spook.writing.draft_checking import (
    DRAFT_REPAIRS,
    REFERENCE_REPAIRS,
    DraftError,
    async_check_draft,
    async_unknown_references,
    templates_to_format,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# A step Home Assistant does not take: no delay is `soon`.
_HALFWAY = {
    "actions": [
        {"action": "light.turn_on", "target": {"entity_id": "light.gone"}},
        {"delay": "soon"},
    ]
}


def test_the_reference_repairs_are_draft_repairs() -> None:
    """Test the code editor asks no repair the draft check does not ask."""
    for domain, repairs in REFERENCE_REPAIRS.items():
        assert set(repairs) <= set(DRAFT_REPAIRS[domain])


async def test_unknown_references_of_a_draft_halfway_through(
    hass: HomeAssistant,
) -> None:
    """Test steps that do not validate yet still have their references read."""
    assert await async_unknown_references(hass, "automation", _HALFWAY) == {
        "entities": ["light.gone"]
    }


async def test_home_assistant_goes_on_between_the_repairs(
    hass: HomeAssistant,
) -> None:
    """Test each repair starts in a turn of its own, after what was waiting."""
    order: list[str] = []
    reading_for = draft_checking.reading_for

    def _reading_for(draft: Any) -> Any:
        order.append("repair")
        hass.loop.call_soon(order.append, "Home Assistant")
        return reading_for(draft)

    with patch.object(draft_checking, "reading_for", _reading_for):
        assert await async_unknown_references(hass, "automation", _HALFWAY)
        await hass.async_block_till_done()

    repairs = order.count("repair")
    assert repairs > 1
    assert order == ["repair", "Home Assistant"] * repairs


async def test_the_draft_check_still_wants_steps_that_validate(
    hass: HomeAssistant,
) -> None:
    """Test the draft check says the steps do not validate, rather than less."""
    with pytest.raises(DraftError, match="do not validate"):
        await async_check_draft(hass, "automation", _HALFWAY)


def test_lists_each_unformatted_template_once() -> None:
    """Test each template not in house style comes once, with its formatted text."""
    config = {
        "triggers": [{"trigger": "template", "value_template": "{{x>1}}"}],
        "conditions": [
            {"condition": "template", "value_template": "{{x>1}}"},
            {"condition": "template", "value_template": "{{ y }}"},
        ],
        "actions": [],
    }

    assert templates_to_format("automation", config) == [
        {"template": "{{x>1}}", "formatted": "{{ x > 1 }}"}
    ]


def test_leaves_what_is_shown_as_written_alone() -> None:
    """Test an alias and a description are text people read, not templates."""
    config = {
        "alias": "Lights {{on}}",
        "description": "Turns {{on}} the {{lights}}",
        "triggers": [],
        "actions": [],
    }

    assert not templates_to_format("automation", config)


def test_leaves_a_draft_made_from_a_blueprint_alone() -> None:
    """Test the inputs of a blueprint are the blueprint author's to write."""
    config = {"use_blueprint": {"path": "motion.yaml", "input": {"wait": "{{x>1}}"}}}

    assert not templates_to_format("automation", config)


def test_leaves_the_alias_of_a_step_alone() -> None:
    """Test the alias of a step is text people read too, not a template."""
    config = {
        "triggers": [],
        "actions": [{"alias": "Check {{x>1}}", "action": "light.turn_on"}],
    }

    assert not templates_to_format("automation", config)


def test_a_template_like_the_description_is_still_listed() -> None:
    """Test a real template is listed, even when the description reads the same."""
    config = {
        "description": "{{x>1}}",
        "triggers": [],
        "conditions": [{"condition": "template", "value_template": "{{x>1}}"}],
        "actions": [],
    }

    assert templates_to_format("automation", config) == [
        {"template": "{{x>1}}", "formatted": "{{ x > 1 }}"}
    ]


def test_leaves_a_scene_alone() -> None:
    """Test a scene sets its values as written: none of them is rendered."""
    config = {"entities": {"input_text.x": {"state": "{{x>1}}"}}}

    assert not templates_to_format("scene", config)


def test_lists_only_markdown_content_of_a_dashboard() -> None:
    """Test of a dashboard only the content of a markdown card is rendered."""
    config = {
        "views": [
            {
                "title": "{{x>1}}",
                "cards": [
                    {"type": "markdown", "content": "{{y>1}}"},
                    {"type": "entity", "name": "{{z>1}}"},
                ],
            }
        ]
    }

    assert templates_to_format("dashboard", config) == [
        {"template": "{{y>1}}", "formatted": "{{ y > 1 }}"}
    ]

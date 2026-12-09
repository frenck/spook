"""Tests for what Spook's draft check says about the templates of a draft."""

from __future__ import annotations

from custom_components.spook.writing.draft_checking import templates_to_format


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

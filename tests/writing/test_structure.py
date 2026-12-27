"""Editor structure follows the installed Home Assistant validators."""

from __future__ import annotations

from unittest.mock import patch

import probatio

from homeassistant.helpers import config_validation as cv

from custom_components.spook.writing.structure import editor_structure


def test_roots_and_actions() -> None:
    """Suggest modern YAML forms and keep sub-blocks in their own scope."""
    result = editor_structure()
    assert {"triggers", "conditions", "actions"} <= set(result["automation"])
    assert not {"hide_entity", "id", "trigger", "condition", "action"} & set(
        result["automation"]
    )
    assert {"sequence", "fields", "variables"} <= set(result["script"])
    assert {"count", "while", "until", "for_each", "sequence"} <= set(result["repeat"])
    assert {"conditions", "sequence"} <= set(result["choose"])
    assert {"name", "required", "selector"} <= set(result["field"])
    assert {"min", "max", "step"} <= set(result["selectors"]["number"])
    actions = result["actions"]
    assert "service" not in actions
    assert "service_template" not in actions
    assert {"data", "target", "response_variable"} <= set(actions["action"])
    assert "entity_id" not in actions["action"]
    assert "default" in actions["choose"]
    assert "timeout" in actions["wait_for_trigger"]
    assert "alias" in actions["condition"]
    assert all(key not in siblings for key, siblings in actions.items())


def test_registered_action() -> None:
    """A new action type is discoverable without a second catalog."""
    validator = probatio.Schema({"sample": str, "custom_field": int})
    with (
        patch.dict(cv.ACTIONS_MAP, {"sample": "example"}),
        patch.dict(cv.ACTION_TYPE_SCHEMAS, {"example": validator}),
    ):
        assert editor_structure()["actions"]["sample"] == ["custom_field"]

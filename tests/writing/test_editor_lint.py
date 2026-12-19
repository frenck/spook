"""Spook lint diagnostics on managed editor drafts."""

from __future__ import annotations

from copy import deepcopy
from typing import TYPE_CHECKING

from custom_components.spook.writing.editor_lint import editor_lint

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_legacy_fields(hass: HomeAssistant) -> None:
    """Report source keys and original list indices, leaving the draft intact."""
    config = {
        "trigger": [{"platform": "state", "entity_id": "light.hall"}],
        "action": [
            {"enabled": False, "service": "light.turn_off"},
            {"service": "light.turn_on", "data_template": {"kelvin": 3000}},
        ],
    }
    before = deepcopy(config)
    issues = editor_lint(hass, "automation", config)
    assert config == before
    assert {
        (item["code"], tuple(item["path"]), item["severity"]) for item in issues
    } == {
        ("top_level_renamed", ("trigger",), "info"),
        ("top_level_renamed", ("action",), "info"),
        ("trigger_platform", ("trigger", 0, "platform"), "info"),
        ("service_renamed", ("action", 1, "service"), "info"),
        ("template_keys", ("action", 1, "data_template"), "info"),
        ("light_mireds", ("action", 1, "data_template", "kelvin"), "warning"),
    }


async def test_script(hass: HomeAssistant) -> None:
    """Warnings point into nested steps without inventing list indices."""
    config = {
        "sequence": [
            {
                "if": [],
                "then": {"wait_template": "{{ false }}", "continue_on_timeout": True},
            }
        ]
    }
    [issue] = editor_lint(hass, "script", config)
    assert issue["code"] == "wait_without_timeout"
    assert issue["path"] == ["sequence", 0, "then", "continue_on_timeout"]
    assert "continue_on_timeout" in issue["message"]
    assert editor_lint(hass, "script", {"sequence": []}) == []


async def test_dashboard(hass: HomeAssistant) -> None:
    """The three dashboard action fields have separate fixes. Ignore custom cards."""
    tap = {"action": "call-service", "service": "light.turn_on", "service_data": {}}
    cards = [
        {"type": "custom:test", "tap_action": tap},
        {"type": "button", "tap_action": tap},
    ]
    issues = editor_lint(hass, "dashboard", {"views": [{"cards": cards}]})
    assert [issue["path"] for issue in issues] == [
        ["views", 0, "cards", 1, "tap_action", key] for key in tap
    ]

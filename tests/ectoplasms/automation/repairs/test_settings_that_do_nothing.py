"""Tests for the automation settings that do nothing repair."""

# pylint: disable=wrong-import-order,duplicate-code  # The repairs of one kind share a shape.
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.automation.repairs.settings_that_do_nothing import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_settings_that_do_nothing_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}
WAIT = {"wait_template": "{{ is_state('sun.sun', 'below_horizon') }}"}


def _automation(**config: Any) -> dict[str, Any]:
    """Return the haunted automation."""
    return {
        "automation": [
            {
                "id": "haunted",
                "alias": "Haunted",
                "triggers": [EVENT],
                "actions": [],
                **config,
            }
        ]
    }


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, **config: Any
) -> str | None:
    """Set up the haunted automation, inspect, and return the lines reported."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return issue.translation_placeholders["found"]


async def test_settings_that_do_nothing_are_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a max no mode reads, and a continue_on_timeout without a timeout."""
    assert await _found(
        hass,
        issue_registry,
        mode="restart",
        max=5,
        actions=[{**WAIT, "continue_on_timeout": True}],
    ) == ("- `max: 5`\n- `actions[0]`: `continue_on_timeout`")

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_settings_that_do_nothing"
    assert issue.translation_placeholders["automation"] == "Haunted"
    assert issue.translation_placeholders["edit"] == "/config/automation/edit/haunted"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/automation{REFERRAL}#settings-that-do-nothing"
    )


async def test_max_without_a_mode_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a max with the single mode Home Assistant gives by default is reported."""
    assert await _found(hass, issue_registry, max=3) == "- `max: 3`"


@pytest.mark.parametrize(
    "config",
    [
        {"mode": "queued", "max": 5, "max_exceeded": "silent"},
        {"mode": "parallel", "max": 5},
        # With single, it says how loud "Already running" is logged.
        {"mode": "single", "max_exceeded": "silent"},
        # Never read, but the motion light of Home Assistant has it. Issue #3474.
        {"mode": "restart", "max_exceeded": "silent"},
        {"actions": [{**WAIT, "timeout": 10, "continue_on_timeout": False}]},
        {"actions": [{**WAIT, "continue_on_timeout": True, "enabled": False}]},
        # It waits for as long as it takes, which is what it says. Issue #3474.
        {"actions": [{**WAIT, "continue_on_timeout": False}]},
        {"actions": [{**WAIT, "continue_on_timeout": "off"}]},
    ],
)
async def test_settings_that_count_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, config: dict[str, Any]
) -> None:
    """Test settings Home Assistant reads where they are, and disabled steps, are fine."""
    assert await _found(hass, issue_registry, **config) is None


BLUEPRINT = """
blueprint:
  name: Wait for the dark
  domain: automation
  input:
    mode:
      default: single
      selector:
        select:
          options: [single, restart, queued, parallel]
mode: !input mode
max: 3
triggers:
  - trigger: event
    event_type: haunt
actions:
  - wait_template: "{{ is_state('sun.sun', 'below_horizon') }}"
    continue_on_timeout: true
"""


async def test_what_is_the_blueprints_is_said_to_be(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, tmp_path: Path
) -> None:
    """Test a setting the blueprint has whatever is filled in is the blueprint's.

    The `max` only does nothing for the mode filled in. The blueprint has it
    for the modes that read it, so it is nobody's to change. Issue #3474.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "dark.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "use_blueprint": {
                        "path": "frenck/dark.yaml",
                        "input": {"mode": "restart"},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()

    await SpookRepair(hass).async_inspect()

    issues = {
        issue.translation_key: issue.translation_placeholders
        for (domain, issue_id), issue in issue_registry.issues.items()
        if domain == DOMAIN and issue_id.startswith(ISSUE)
    }
    assert {key: placeholders["found"] for key, placeholders in issues.items()} == {
        "automation_settings_that_do_nothing_blueprint": (
            "- `actions[0]`: `continue_on_timeout`"
        ),
    }
    assert (
        issues["automation_settings_that_do_nothing_blueprint"]["blueprint"]
        == "frenck/dark.yaml"
    )


@pytest.mark.parametrize("override", [{"mode": "restart"}, {"max": 5}])
async def test_what_the_automation_sets_over_a_mode_input_is_its_own(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    override: dict[str, Any],
) -> None:
    """Test a `max` or `mode` set over a blueprint with a mode input is reported."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "dark.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    found = await _found(
        hass,
        issue_registry,
        use_blueprint={"path": "frenck/dark.yaml", "input": {}},
        **override,
    )

    assert found == f"- `max: {override.get('max', 3)}`"


@pytest.mark.parametrize(
    ("filled_in", "expected"),
    [({"max": 5}, "- `max: 5`"), ({}, None)],
)
async def test_a_max_filled_in_through_an_input_is_the_automations(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    filled_in: dict[str, Any],
    expected: str | None,
) -> None:
    """Test a `max` left to an input is reported only when it was filled in."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "dark.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(MAX_INPUT, encoding="utf-8")

    assert (
        await _found(
            hass,
            issue_registry,
            use_blueprint={
                "path": "frenck/dark.yaml",
                "input": {"mode": "restart", **filled_in},
            },
        )
        == expected
    )


MAX_INPUT = """
blueprint:
  name: As many as you like
  domain: automation
  input:
    mode:
      default: queued
    max:
      default: 3
triggers:
  - trigger: event
    event_type: haunt
mode: !input mode
max: !input max
actions: []
"""

SINGLE = """
blueprint:
  name: One at a time
  domain: automation
mode: single
max: 3
triggers:
  - trigger: event
    event_type: haunt
actions: []
"""


@pytest.mark.parametrize(
    ("override", "expected"),
    [
        ({}, "automation_settings_that_do_nothing_blueprint"),
        ({"mode": "restart"}, "automation_settings_that_do_nothing"),
    ],
)
async def test_what_the_automation_sets_over_its_blueprint_is_its_own(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    override: dict[str, Any],
    expected: str,
) -> None:
    """Test a key the automation sets over the blueprint makes the finding its own.

    The blueprint's `max` does nothing with its own `mode`, and as much with
    the mode the automation sets over it. That one the automation can change.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "single.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(SINGLE, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "alias": "Haunted",
                    "use_blueprint": {"path": "frenck/single.yaml", "input": {}},
                    **override,
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    assert [
        (issue.translation_key, issue.translation_placeholders["found"])
        for (domain, issue_id), issue in issue_registry.issues.items()
        if domain == DOMAIN and issue_id.startswith(ISSUE)
    ] == [(expected, "- `max: 3`")]

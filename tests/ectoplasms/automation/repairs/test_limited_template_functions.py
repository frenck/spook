"""Tests for the automation functions limited templates cannot use repair."""

# pylint: disable=wrong-import-order,duplicate-code  # Mirrors test_state_compared_with_number by design.
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.automation.repairs.limited_template_functions import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_limited_template_functions_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}

# Rendered limited, looking up the home fails; rendered in full, it works.
REFUSED = "{{ states('input_text.mode') }}"
FIXED = "{{ 'haunt' }}"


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
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> set[str] | None:
    """Inspect, and return what is reported, or `None` without an issue."""
    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return {
        line.removeprefix("- `").removesuffix("`")
        for line in issue.translation_placeholders["limited_functions"].splitlines()
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def test_what_a_limited_template_may_not_use_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test each refused use in a limited template is reported, in short."""
    await _set_up(
        hass,
        trigger_variables={"mode": REFUSED},
        triggers=[
            {
                "trigger": "event",
                "event_type": "haunt",
                "event_data": {"at": "{{ now() }}"},
                "enabled": "{{ 'input_boolean.on' is is_state('on') }}",
            },
            {"trigger": "time", "at": "{{ states.input_datetime.wake.state }}"},
        ],
        actions=[
            {
                "if": [
                    {
                        "condition": "template",
                        "value_template": "{{ true }}",
                        "enabled": "{{ ['a.b'] | expand | count > 0 }}",
                    }
                ],
                "then": [],
            }
        ],
    )

    assert await _found(hass, issue_registry) == {
        "is is_state",
        "now()",
        "states()",
        "states.input_datetime.wake",
        "| expand",
    }

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_limited_template_functions"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "limited_functions": (
            "- `is is_state`\n"
            "- `now()`\n"
            "- `states()`\n"
            "- `states.input_datetime.wake`\n"
            "- `| expand`"
        ),
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/automation{REFERRAL}#functions-limited-templates-cannot-use"
    )


async def test_what_is_rendered_in_full_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a lookup where templates are rendered in full, or allowed ones, are fine."""
    await _set_up(
        hass,
        trigger_variables={"mode": FIXED, "n": "{{ '5' | int(0) + 1 }}"},
        triggers=[
            {**EVENT, "variables": {"a": REFUSED}},
            {"trigger": "template", "value_template": REFUSED},
        ],
        conditions=[REFUSED],
        actions=[
            {"variables": {"a": REFUSED}},
            {"event": "x", "event_data": {"a": "{{ now() }}"}},
            {"event": "x", "enabled": "{{ is_state('a.b', 'on') }}"},
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_disabled_trigger_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a trigger that is never set up is not reported."""
    await _set_up(
        hass,
        triggers=[
            EVENT,
            {"trigger": "event", "event_type": REFUSED, "enabled": False},
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed automation is reloaded."""
    await _set_up(hass, trigger_variables={"mode": REFUSED})
    assert await _found(hass, issue_registry) == {"states()"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(trigger_variables={"mode": FIXED}),
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_an_automation_that_failed_to_load_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a broken automation is not reported: Home Assistant says so itself."""
    assert await async_setup_component(
        hass,
        "automation",
        _automation(
            triggers=[{"trigger": "no_such_platform"}],
            trigger_variables={"mode": REFUSED},
        ),
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "unavailable"

    assert await _found(hass, issue_registry) is None


BLUEPRINT = """
blueprint:
  name: Haunted mode
  domain: automation
  input:
    mode:
      selector:
        template:
trigger_variables:
  mode: !input mode
triggers:
  - trigger: event
    event_type: haunt
actions: []
"""


@pytest.mark.parametrize(
    ("value", "expected"),
    [(FIXED, None), (REFUSED, "- `states()`")],
)
async def test_an_automation_on_a_blueprint_is_read_with_its_inputs(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    value: str,
    expected: str | None,
) -> None:
    """Test a blueprint's templates are the ones its inputs fill in."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "mode.yaml"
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
                        "path": "frenck/mode.yaml",
                        "input": {"mode": value},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    found = (
        None if issue is None else issue.translation_placeholders["limited_functions"]
    )
    assert found == expected


async def test_a_draft_is_checked_for_what_limited_templates_may_not_use(
    hass: HomeAssistant,
) -> None:
    """Test a draft automation is asked about its templates like a saved one.

    Its own conditions too: Home Assistant does not set up an automation
    that fails there, so a draft is the only place to find it.
    """
    hass.states.async_set("input_text.mode", "haunt")
    assert await draft_checking.async_check_draft(
        hass,
        "automation",
        {
            "trigger_variables": {"mode": REFUSED},
            "triggers": [EVENT],
            "conditions": [
                {
                    "condition": "template",
                    "value_template": "{{ true }}",
                    "enabled": "{{ now() is not none }}",
                }
            ],
            "actions": [],
        },
    ) == {"limited_functions": ["now()", "states()"]}

"""Tests for the automation states compared with numbers repair."""

# pylint: disable=wrong-import-order,duplicate-code  # Mirrors test_state_used_as_number by design.
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.automation.repairs.state_compared_with_number import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_state_compared_with_number_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}

# A state is text: compared with text, it can be equal.
COMPARED = "{{ states('sensor.temperature') == 20 }}"
FIXED = "{{ states('sensor.temperature') == '20' }}"


def _event(value: Any) -> dict[str, Any]:
    """Return a step firing an event with a value."""
    return {"event": "spooked", "event_data": {"value": value}}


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
        for line in issue.translation_placeholders["states_compared"].splitlines()
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def test_a_state_compared_with_a_number_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a template comparing a state with a number is reported, each in short."""
    await _set_up(
        hass,
        triggers=[
            {
                "trigger": "template",
                "value_template": "{{ states.sensor.power.state != 0 }}",
            }
        ],
        conditions=["{{ is_state('switch.kitchen', true) }}"],
        actions=[
            _event(COMPARED),
            _event(FIXED),
            _event("{{ states('sensor.mode') in [1, 2] }}"),
        ],
    )

    assert await _found(hass, issue_registry) == {
        "is_state('switch.kitchen', true)",
        "states('sensor.mode') in [1, 2]",
        "states('sensor.temperature') == 20",
        "states.sensor.power.state != 0",
    }

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_state_compared_with_number"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "states_compared": (
            "- `is_state('switch.kitchen', true)`\n"
            "- `states('sensor.mode') in [1, 2]`\n"
            "- `states('sensor.temperature') == 20`\n"
            "- `states.sensor.power.state != 0`"
        ),
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/automation{REFERRAL}#states-compared-with-numbers"
    )


async def test_what_may_be_equal_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state compared with text, made a number first, or given a value, is fine."""
    await _set_up(
        hass,
        actions=[
            _event(FIXED),
            _event("{{ states('sensor.temperature') | int(0) == 20 }}"),
            _event("{{ states('sensor.mode') in ['on', 1] }}"),
            _event("{% set t = states('sensor.temperature') %}{{ t == 20 }}"),
            _event("{{ states('sensor.temperature') == 20 if false }}"),
            {"variables": {"is_state": "{{ {'a': 1} }}"}},
            _event("{{ is_state('a.b', 1) }}"),
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_the_variables_of_a_trigger_are_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a trigger's own variables, rendered each time it fires, are read."""
    await _set_up(hass, triggers=[{**EVENT, "variables": {"a": COMPARED}}])

    assert await _found(hass, issue_registry) == {"states('sensor.temperature') == 20"}


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that never runs is not reported."""
    await _set_up(hass, actions=[{**_event(COMPARED), "enabled": False}])

    assert await _found(hass, issue_registry) is None


async def test_limited_templates_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test templates Home Assistant renders in a limited environment are not read."""
    await _set_up(
        hass,
        trigger_variables={"a": COMPARED},
        triggers=[{**EVENT, "event_data": {"a": COMPARED}}],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed automation is reloaded."""
    await _set_up(hass, actions=[_event(COMPARED)])
    assert await _found(hass, issue_registry) == {"states('sensor.temperature') == 20"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(actions=[_event(FIXED)]),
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
            triggers=[{"trigger": "no_such_platform"}], actions=[_event(COMPARED)]
        ),
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "unavailable"

    assert await _found(hass, issue_registry) is None


BLUEPRINT = """
blueprint:
  name: Exactly twenty
  domain: automation
  input:
    value:
      selector:
        template:
    fancy:
      default: false
      selector:
        boolean:
variables:
  fancy: !input fancy
triggers:
  - trigger: event
    event_type: haunt
actions:
  - event: spooked
    event_data:
      value: !input value
  - enabled: "{{ fancy }}"
    event: spooked
    event_data:
      value: "{{ states('sensor.fancy') == 1 }}"
"""


@pytest.mark.parametrize(
    ("value", "expected"),
    [(FIXED, None), (COMPARED, "- `states('sensor.temperature') == 20`")],
)
async def test_an_automation_on_a_blueprint_is_read_with_its_inputs(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    value: str,
    expected: str | None,
) -> None:
    """Test a blueprint's templates are the ones its inputs fill in.

    A step the blueprint switches with a template is left out, like the
    other repairs do: whoever uses the blueprint cannot edit it.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "twenty.yaml"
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
                        "path": "frenck/twenty.yaml",
                        "input": {"value": value},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    found = None if issue is None else issue.translation_placeholders["states_compared"]
    assert found == expected


async def test_a_draft_is_checked_for_states_compared_with_numbers(
    hass: HomeAssistant,
) -> None:
    """Test a draft automation is asked about its templates like a saved one."""
    hass.states.async_set("sensor.temperature", "20")
    assert await draft_checking.async_check_draft(
        hass,
        "automation",
        {"triggers": [EVENT], "actions": [_event(COMPARED), _event(FIXED)]},
    ) == {"states_compared": ["states('sensor.temperature') == 20"]}

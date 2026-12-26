"""Tests for the automation parts that can never work repair."""

# pylint: disable=wrong-import-order,duplicate-code  # The repairs of one kind share a shape.
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.core import ServiceCall, SupportsResponse
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.automation.repairs.parts_that_cannot_work import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_parts_that_cannot_work_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}


async def _nothing(_call: ServiceCall) -> None:
    """Do nothing, and give no response."""


async def _answer(_call: ServiceCall) -> dict[str, Any]:
    """Give a response."""
    return {"answer": 42}


def _register(hass: HomeAssistant) -> None:
    """Register an action that gives no response, and one that only gives one."""
    hass.services.async_register("ghost", "tell", _nothing)
    hass.services.async_register(
        "ghost", "ask", _answer, supports_response=SupportsResponse.ONLY
    )
    hass.services.async_register(
        "ghost", "maybe", _answer, supports_response=SupportsResponse.OPTIONAL
    )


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


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def _found(hass: HomeAssistant, issue_registry: ir.IssueRegistry) -> str | None:
    """Inspect, and return the lines reported, or `None` without an issue."""
    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return issue.translation_placeholders["found"]


def _numeric(above: Any, below: Any) -> dict[str, Any]:
    """Return a numeric state condition."""
    return {
        "condition": "numeric_state",
        "entity_id": "sensor.outside",
        "above": above,
        "below": below,
    }


async def test_parts_that_can_never_work_are_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test each kind of part that can never work is reported, where it is."""
    _register(hass)
    await _set_up(
        hass,
        triggers=[
            {
                "trigger": "numeric_state",
                "entity_id": "sensor.outside",
                "above": 20,
                "below": 20,
            }
        ],
        conditions=[_numeric(30, 10)],
        actions=[
            {"action": "ghost.tell", "response_variable": "said"},
            {"action": "ghost.ask"},
            {"action": "light.turn_on", "data": {"color_temp": 370}},
        ],
    )

    # Check by check, in the order the issue explains them.
    assert await _found(hass, issue_registry) == (
        "- `actions[0]`: `ghost.tell`, `response_variable`\n"
        "- `actions[1]`: `ghost.ask`\n"
        "- `triggers[0]`: `above: 20`, `below: 20`\n"
        "- `conditions[0]`: `above: 30`, `below: 10`\n"
        "- `actions[2].data`: `color_temp`"
    )

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_parts_that_cannot_work"
    assert issue.is_fixable is False
    assert set(issue.translation_placeholders) == {
        "automation",
        "edit",
        "entity_id",
        "found",
    }
    assert issue.translation_placeholders["automation"] == "Haunted"
    assert issue.translation_placeholders["edit"] == "/config/automation/edit/haunted"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/automation{REFERRAL}#parts-that-can-never-work"
    )


async def test_what_works_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test responses taken right, a range that can be met, and kelvin are fine."""
    _register(hass)
    await _set_up(
        hass,
        conditions=[_numeric(10, 30), _numeric("sensor.low", 20)],
        actions=[
            {"action": "ghost.tell"},
            {"action": "ghost.ask", "response_variable": "answer"},
            {"action": "ghost.maybe"},
            {"action": "ghost.maybe", "response_variable": "answer"},
            {"action": "light.turn_on", "data": {"color_temp_kelvin": 2700}},
            {"action": "light.turn_off", "data": {"transition": 2}},
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_disabled_part_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step or condition that never runs is not reported."""
    _register(hass)
    await _set_up(
        hass,
        conditions=[{**_numeric(30, 10), "enabled": False}],
        actions=[
            {"action": "ghost.ask", "enabled": False},
            # Home Assistant takes text for false too.
            {"action": "ghost.ask", "enabled": "off"},
            {
                "if": [{"condition": "state", "entity_id": "sun.sun", "state": "x"}],
                "then": [
                    {
                        "action": "light.turn_on",
                        "data": {"kelvin": 2700},
                        "enabled": False,
                    }
                ],
            },
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_condition_in_a_parallel_branch_shows_its_thresholds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a branch written as a list of steps is read to the condition in it."""
    await _set_up(
        hass,
        actions=[
            {
                "parallel": [
                    [
                        {"delay": 1},
                        _numeric(30, 10),
                    ]
                ]
            }
        ],
    )

    assert await _found(hass, issue_registry) == (
        "- `actions[0].parallel[0][1]`: `above: 30`, `below: 10`"
    )


async def test_an_action_that_is_not_there_yet_is_looked_at_once_it_is(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an action of an integration that did not load is not judged, until it is there.

    Whether it gives a response is only known once it is registered. Until
    then, the unknown actions repair is the one that says something.
    """
    await _set_up(hass, actions=[{"action": "ghost.ask"}])

    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    assert async_issue_about(issue_registry, ISSUE) is None

    _register(hass)
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders["found"] == "- `actions[0]`: `ghost.ask`"
    await repair.async_deactivate()


async def test_a_trigger_home_assistant_refuses_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a numeric state trigger with above over below is Home Assistant's to report.

    It never loads, and Home Assistant raises its own issue for it.
    """
    assert await async_setup_component(
        hass,
        "automation",
        _automation(
            triggers=[
                {
                    "trigger": "numeric_state",
                    "entity_id": "sensor.outside",
                    "above": 30,
                    "below": 10,
                }
            ]
        ),
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "unavailable"

    assert await _found(hass, issue_registry) is None


async def test_an_automation_that_is_off_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an automation somebody turned off is not reported."""
    await _set_up(hass, conditions=[_numeric(30, 10)])
    await hass.services.async_call(
        "automation",
        "turn_off",
        {"entity_id": "automation.haunted"},
        blocking=True,
    )

    assert await _found(hass, issue_registry) is None


BLUEPRINT = """
blueprint:
  name: Warm light when it is cold
  domain: automation
  input:
    above:
      selector:
        number:
          min: 0
          max: 40
    below:
      selector:
        number:
          min: 0
          max: 40
triggers:
  - trigger: event
    event_type: haunt
conditions:
  - condition: numeric_state
    entity_id: sensor.outside
    above: !input above
    below: !input below
actions:
  - action: light.turn_on
    data:
      color_temp: 370
"""


def _issues(issue_registry: ir.IssueRegistry) -> dict[str, ir.IssueEntry]:
    """Return the issues of this repair, by their translation key."""
    return {
        issue.translation_key: issue
        for (domain, issue_id), issue in issue_registry.issues.items()
        if domain == DOMAIN and issue_id.startswith(ISSUE)
    }


async def test_what_is_the_blueprints_is_said_to_be(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, tmp_path: Path
) -> None:
    """Test a mistake in the blueprint itself is filed apart, naming the blueprint.

    What only goes wrong with what was filled in is for whoever filled it in,
    in the automation. What is wrong whatever is filled in is the blueprint's.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "warm.yaml"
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
                        "path": "frenck/warm.yaml",
                        "input": {"above": 30, "below": 10},
                    },
                }
            ]
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"

    await SpookRepair(hass).async_inspect()

    issues = _issues(issue_registry)
    assert set(issues) == {
        "automation_parts_that_cannot_work",
        "automation_parts_that_cannot_work_blueprint",
    }
    assert issues["automation_parts_that_cannot_work"].translation_placeholders[
        "found"
    ] == ("- `conditions[0]`: `above: 30`, `below: 10`")

    in_blueprint = issues["automation_parts_that_cannot_work_blueprint"]
    assert in_blueprint.translation_placeholders["found"] == (
        "- `actions[0].data`: `color_temp`"
    )
    assert in_blueprint.translation_placeholders["blueprint"] == "frenck/warm.yaml"
    assert in_blueprint.learn_more_url == (
        f"https://spook.boo/automation{REFERRAL}#parts-that-can-never-work"
    )


async def test_a_reload_with_the_mistake_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed automation is reloaded."""
    await _set_up(hass, conditions=[_numeric(30, 10)])
    assert await _found(hass, issue_registry)

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(conditions=[_numeric(10, 30)]),
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()

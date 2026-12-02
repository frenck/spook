"""Tests for the automation unknown template functions repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook import draft_checking
from custom_components.spook.ectoplasms.automation.repairs.unknown_template_functions import (
    SpookRepair,
)
from custom_components.spook.unknown_template_functions import TEMPLATE_ENVIRONMENT
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_unknown_template_functions_automation.haunted"

EVENT = {"trigger": "event", "event_type": "haunt"}

# `states` was meant.
TYPO = "{{ state('light.hall') }}"
FINE = "{{ states('light.hall') }}"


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
    """Inspect, and return the functions reported, or `None` without an issue."""
    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return {
        line.removeprefix("- `").removesuffix("`")
        for line in issue.translation_placeholders["functions"].splitlines()
    }


async def _set_up(hass: HomeAssistant, **config: Any) -> None:
    """Set up the haunted automation."""
    assert await async_setup_component(hass, "automation", _automation(**config))
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "on"


async def test_a_call_of_an_unknown_function_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a template calling what Home Assistant does not have is reported."""
    await _set_up(
        hass,
        triggers=[{"trigger": "template", "value_template": "{{ is_on('a.b') }}"}],
        conditions=["{{ float_or(1, 0) > 0 }}"],
        actions=[_event(TYPO), _event(FINE)],
    )

    assert await _found(hass, issue_registry) == {"float_or", "is_on", "state"}

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "automation_unknown_template_functions"
    assert issue.translation_placeholders == {
        "automation": "Haunted",
        "edit": "/config/automation/edit/haunted",
        "entity_id": "automation.haunted",
        "functions": "- `float_or`\n- `is_on`\n- `state`",
    }
    assert issue.learn_more_url == (
        "https://spook.boo/automation#unknown-template-functions"
    )


async def test_what_is_given_a_value_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test names the automation, its templates or Home Assistant give are fine."""
    await _set_up(
        hass,
        variables={"pick": "{{ 1 }}"},
        actions=[
            _event("{% macro m() %}{% endmacro %}{{ m() }}"),
            _event("{% if f is defined %}{{ f() }}{% endif %}"),
            _event("{{ pick() if false }}{{ x.state() }}"),
            {"action": "a.b", "response_variable": "answer"},
            _event("{{ answer() if false }}"),
        ],
    )

    assert await _found(hass, issue_registry) is None


async def test_the_variables_of_a_trigger_are_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a trigger's own variables, rendered each time it fires, are read."""
    await _set_up(
        hass,
        triggers=[{**EVENT, "variables": {"a": TYPO}}],
        actions=[
            {"wait_for_trigger": [{**EVENT, "variables": {"b": "{{ is_on() }}"}}]}
        ],
    )

    assert await _found(hass, issue_registry) == {"is_on", "state"}


async def test_what_a_state_trigger_compares_as_text_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a template Home Assistant never renders is not read.

    A state trigger or condition compares its states as text. The `for`
    next to them is rendered, and read.
    """
    state_trigger = {"trigger": "state", "entity_id": "light.hall", "to": TYPO}
    await _set_up(
        hass,
        triggers=[state_trigger, {**state_trigger, "for": "{{ is_on() }}"}],
        conditions=[{"condition": "state", "entity_id": "light.hall", "state": TYPO}],
    )

    assert await _found(hass, issue_registry) == {"is_on"}


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that never runs is not reported."""
    await _set_up(hass, actions=[{**_event(TYPO), "enabled": False}])

    assert await _found(hass, issue_registry) is None


async def test_limited_templates_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test templates Home Assistant renders in a limited environment are not read."""
    await _set_up(
        hass,
        trigger_variables={"a": TYPO},
        triggers=[{**EVENT, "event_data": {"a": TYPO}}],
    )

    assert await _found(hass, issue_registry) is None


async def test_a_function_added_by_an_integration_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once an integration loads that adds the function.

    It loads after the automation, and is looked for at the look its load
    brings.
    """
    await _set_up(hass, actions=[_event("{{ spooky(1) }}")])
    assert await _found(hass, issue_registry) == {"spooky"}

    repair = SpookRepair(hass)
    await repair.async_activate()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, ISSUE)

    hass.data[TEMPLATE_ENVIRONMENT].globals["spooky"] = lambda value: value
    hass.bus.async_fire(EVENT_COMPONENT_LOADED, {"component": "spooky"})
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed automation is reloaded."""
    await _set_up(hass, actions=[_event(TYPO)])
    assert await _found(hass, issue_registry) == {"state"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_automation(actions=[_event(FINE)]),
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
        _automation(triggers=[{"trigger": "no_such_platform"}], actions=[_event(TYPO)]),
    )
    await hass.async_block_till_done()
    assert hass.states.get("automation.haunted").state == "unavailable"

    assert await _found(hass, issue_registry) is None


BLUEPRINT = """
blueprint:
  name: Hall light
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
      value: "{{ only_with_the_fancy_integration() }}"
"""


@pytest.mark.parametrize(
    ("value", "expected"),
    [(FINE, None), (TYPO, "- `state`")],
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
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "hall.yaml"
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
                        "path": "frenck/hall.yaml",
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
    found = None if issue is None else issue.translation_placeholders["functions"]
    assert found == expected


async def test_a_step_switched_by_a_template_by_hand_is_still_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a templated `enabled` written by hand does not hide what it guards."""
    await _set_up(
        hass,
        variables={"fancy": False},
        actions=[{**_event("{{ spooky() }}"), "enabled": "{{ fancy }}"}],
    )

    assert await _found(hass, issue_registry) == {"spooky"}


async def test_a_draft_is_checked_for_unknown_template_functions(
    hass: HomeAssistant,
) -> None:
    """Test a draft automation is asked about its templates like a saved one."""
    hass.states.async_set("light.hall", "on")
    assert await draft_checking.async_check_draft(
        hass,
        "automation",
        {"triggers": [EVENT], "actions": [_event(TYPO), _event(FINE)]},
    ) == {"functions": ["state"]}

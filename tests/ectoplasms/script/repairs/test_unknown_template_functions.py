"""Tests for the script unknown template functions repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.script.repairs.unknown_template_functions import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "script_unknown_template_functions_script.haunted"

# `states` was meant.
TYPO = "{{ state('light.hall') }}"
FINE = "{{ states('light.hall') }}"


def _event(value: Any) -> dict[str, Any]:
    """Return a step firing an event with a value."""
    return {"event": "spooked", "event_data": {"value": value}}


def _script(sequence: list[Any], **config: Any) -> dict[str, Any]:
    """Return the haunted script."""
    return {"script": {"haunted": {"alias": "Haunted", "sequence": sequence, **config}}}


async def _found(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    sequence: list[Any],
    **config: Any,
) -> set[str] | None:
    """Set up the haunted script, inspect it, and return what is reported."""
    assert await async_setup_component(hass, "script", _script(sequence, **config))
    await hass.async_block_till_done()
    assert hass.states.get("script.haunted")

    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return {
        line.removeprefix("- `").removesuffix("`")
        for line in issue.translation_placeholders["functions"].splitlines()
    }


async def test_a_call_of_an_unknown_function_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a template calling what Home Assistant does not have is reported."""
    assert await _found(
        hass,
        issue_registry,
        [
            _event(TYPO),
            {"wait_template": "{{ is_on('light.hall') }}"},
            {"repeat": {"until": ["{{ float_or(1, 0) > 0 }}"], "sequence": []}},
            _event(FINE),
        ],
    ) == {"float_or", "is_on", "state"}

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_unknown_template_functions"
    assert issue.translation_placeholders == {
        "script": "Haunted",
        "edit": "/config/script/edit/haunted",
        "entity_id": "script.haunted",
        "functions": "- `float_or`\n- `is_on`\n- `state`",
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/script{REFERRAL}#unknown-template-functions"
    )


async def test_what_is_given_a_value_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test names the script, its templates or Home Assistant give are fine.

    A field is handed in by whoever runs the script.
    """
    assert (
        await _found(
            hass,
            issue_registry,
            [
                _event("{{ lamp() if false }}"),
                _event("{% from 'tools.jinja' import tool %}{{ tool() }}"),
                _event("{{ f() if f is callable }}"),
            ],
            fields={"lamp": {"description": "{{ described_only() }}"}},
        )
        is None
    )


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that never runs is not reported."""
    assert (
        await _found(hass, issue_registry, [{**_event(TYPO), "enabled": False}]) is None
    )


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed script is reloaded."""
    assert await _found(hass, issue_registry, [_event(TYPO)]) == {"state"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_script([_event(FINE)]),
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_draft_is_checked_for_unknown_template_functions(
    hass: HomeAssistant,
) -> None:
    """Test a draft script is asked about its templates like a saved one."""
    hass.states.async_set("light.hall", "on")
    assert await draft_checking.async_check_draft(
        hass, "script", {"sequence": [_event(TYPO), _event(FINE)]}
    ) == {"functions": ["state"]}

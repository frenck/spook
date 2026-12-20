"""Tests for the script states used as numbers repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed
import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.script.repairs.state_used_as_number import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "script_state_used_as_number_script.haunted"

# A state is text: `| float(0)` makes it a number first.
USED = "{{ states('sensor.temperature') > 20 }}"
FIXED = "{{ states('sensor.temperature') | float(0) > 20 }}"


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
        for line in issue.translation_placeholders["states_as_numbers"].splitlines()
    }


async def test_a_state_used_as_a_number_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a template using a state as a number is reported, each in short."""
    assert await _found(
        hass,
        issue_registry,
        [
            _event(USED),
            {"wait_template": "{{ 'sensor.power' | states > 1000 }}"},
            {
                "repeat": {
                    "until": ["{{ states['sensor.level'].state >= 3 }}"],
                    "sequence": [],
                }
            },
            _event(FIXED),
        ],
    ) == {
        "'sensor.power' | states > 1000",
        "states('sensor.temperature') > 20",
        "states['sensor.level'].state >= 3",
    }

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_state_used_as_number"
    assert issue.translation_placeholders == {
        "script": "Haunted",
        "edit": "/config/script/edit/haunted",
        "entity_id": "script.haunted",
        "states_as_numbers": (
            "- `'sensor.power' | states > 1000`\n"
            "- `states('sensor.temperature') > 20`\n"
            "- `states['sensor.level'].state >= 3`"
        ),
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/script{REFERRAL}#states-used-as-numbers"
    )


async def test_what_may_be_a_number_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state made a number first, or `states` given a value, is fine.

    A field is handed in by whoever runs the script.
    """
    assert (
        await _found(
            hass,
            issue_registry,
            [
                _event(FIXED),
                _event("{{ (states('sensor.temperature') or 0) > 20 }}"),
                _event("{{ states('a.b') > 1 }}"),
            ],
            fields={"states": {"description": USED}},
        )
        is None
    )


async def test_a_disabled_step_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that never runs is not reported."""
    assert (
        await _found(hass, issue_registry, [{**_event(USED), "enabled": False}]) is None
    )


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed script is reloaded."""
    assert await _found(hass, issue_registry, [_event(USED)]) == {
        "states('sensor.temperature') > 20"
    }

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_script([_event(FIXED)]),
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


BLUEPRINT = """
blueprint:
  name: Too hot
  domain: script
  input:
    value:
      selector:
        template:
sequence:
  - event: spooked
    event_data:
      value: !input value
"""


@pytest.mark.parametrize(
    ("value", "expected"),
    [(FIXED, None), (USED, "- `states('sensor.temperature') > 20`")],
)
async def test_a_script_on_a_blueprint_is_read_with_its_inputs(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    tmp_path: Path,
    value: str,
    expected: str | None,
) -> None:
    """Test a blueprint's templates are the ones its inputs fill in."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "script" / "frenck" / "hot.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(BLUEPRINT, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "haunted": {
                    "alias": "Haunted",
                    "use_blueprint": {
                        "path": "frenck/hot.yaml",
                        "input": {"value": value},
                    },
                }
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("script.haunted")

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    found = (
        None if issue is None else issue.translation_placeholders["states_as_numbers"]
    )
    assert found == expected


async def test_a_draft_is_checked_for_states_used_as_numbers(
    hass: HomeAssistant,
) -> None:
    """Test a draft script is asked about its templates like a saved one."""
    hass.states.async_set("sensor.temperature", "21.5")
    assert await draft_checking.async_check_draft(
        hass, "script", {"sequence": [_event(USED), _event(FIXED)]}
    ) == {"states_as_numbers": ["states('sensor.temperature') > 20"]}

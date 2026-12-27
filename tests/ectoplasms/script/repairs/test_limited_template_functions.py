"""Tests for the script functions limited templates cannot use repair."""

# pylint: disable=wrong-import-order,duplicate-code  # Mirrors test_state_compared_with_number by design.
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.ectoplasms.script.repairs.limited_template_functions import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "script_limited_template_functions_script.haunted"

# Rendered limited, looking up the home fails; rendered in full, it works.
REFUSED = "{{ states('input_text.event') }}"
FIXED = "{{ event }}"


def _wait(event_type: str) -> dict[str, Any]:
    """Return a step waiting for an event."""
    return {"wait_for_trigger": [{"trigger": "event", "event_type": event_type}]}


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
        for line in issue.translation_placeholders["limited_functions"].splitlines()
    }


async def test_what_a_limited_template_may_not_use_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test each refused use in a limited template is reported, in short."""
    assert await _found(
        hass,
        issue_registry,
        [
            _wait(REFUSED),
            {
                "repeat": {
                    "until": [
                        {
                            "condition": "template",
                            "value_template": "{{ true }}",
                            "enabled": "{{ 'a.b' is has_value }}",
                        }
                    ],
                    "sequence": [],
                }
            },
        ],
    ) == {"is has_value", "states()"}

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_limited_template_functions"
    assert issue.translation_placeholders == {
        "script": "Haunted",
        "edit": "/config/script/edit/haunted",
        "entity_id": "script.haunted",
        "limited_functions": "- `is has_value`\n- `states()`",
    }
    assert (
        issue.learn_more_url
        == f"https://spook.boo/script{REFERRAL}#functions-limited-templates-cannot-use"
    )


async def test_what_is_rendered_in_full_or_given_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a lookup rendered in full, or a name the script gives, is fine.

    A wait is handed the variables of the run, so a `variables` step
    looking the event up does it in full.
    """
    assert (
        await _found(
            hass,
            issue_registry,
            [
                {"variables": {"event": REFUSED}},
                _wait(FIXED),
                {"condition": "template", "value_template": REFUSED},
                {"event": "x", "enabled": "{{ now() is not none }}"},
            ],
            fields={"now": {}},
        )
        is None
    )


async def test_a_reload_with_the_template_fixed_clears_the_issue(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the fixed script is reloaded."""
    assert await _found(hass, issue_registry, [_wait(REFUSED)]) == {"states()"}

    repair = SpookRepair(hass)
    await repair.async_activate()

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value=_script([{"variables": {"event": REFUSED}}, _wait(FIXED)]),
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()

    # The look after a reload is debounced.
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()


async def test_a_draft_is_checked_for_what_limited_templates_may_not_use(
    hass: HomeAssistant,
) -> None:
    """Test a draft script is asked about its templates like a saved one."""
    hass.states.async_set("input_text.event", "haunt")
    assert await draft_checking.async_check_draft(
        hass, "script", {"sequence": [_wait(REFUSED), _wait(FIXED)]}
    ) == {"limited_functions": ["states()"]}

"""Tests for templates that can never pass in template helpers."""

# The cleanup round is what clears an issue, and there is no public way to it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.ectoplasms.template.repairs.never_true_templates import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.ectoplasms.template.repairs.helpers import (
    add_button_helper,
    add_sensor_helper,
    add_switch_helper,
)
from tests.repair_helpers import async_issue_about

from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

PREFIX = "template_never_true_templates"

# Quotes around a template: they are text, so they end up in what it renders,
# and nothing with quotes around it is ever true.
QUOTED = "\"{{ is_state('light.kitchen', 'on') }}\""
FOUND = f"- `{QUOTED}`"
COUNTED = {"action": "test.counted"}


def _issue(
    issue_registry: ir.IssueRegistry, entry: MockConfigEntry
) -> ir.IssueEntry | None:
    """Return the issue about a helper, if there is one."""
    return async_issue_about(issue_registry, f"{PREFIX}_{entry.entry_id}")


async def test_template_helper_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a switch helper whose `turn_on` never gets past a condition."""
    entry = add_switch_helper(hass, [{"condition": QUOTED}, COUNTED])

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_key == PREFIX
    assert issue.issue_domain == "template"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/template{REFERRAL}#templates-that-can-never-pass"
    )
    assert issue.translation_placeholders == {
        "templates": FOUND,
        "helper": "Haunted switch",
        "edit": "/config/helpers",
        "entity_id": entry.entry_id,
    }


async def test_actions_of_a_button_helper_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a wait in the `press` of a button helper that only ends on timeout."""
    entry = add_button_helper(
        hass, [{"if": [QUOTED], "then": [{"wait_template": QUOTED}]}, COUNTED]
    )

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["templates"] == FOUND


async def test_single_step_action_of_a_helper_is_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an action of one step the UI stores without a list around it."""
    entry = add_button_helper(hass, {"wait_template": QUOTED})

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["templates"] == FOUND


async def test_actions_in_additional_options_are_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the away mode actions a water heater helper keeps in a section."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted water heater",
        options={
            "name": "Haunted water heater",
            "template_type": "water_heater",
            "additional_options": {
                "away_mode": "{{ false }}",
                "turn_away_mode_on": [{"condition": QUOTED}, COUNTED],
                "turn_away_mode_off": [COUNTED],
            },
        },
    )
    entry.add_to_hass(hass)

    await SpookRepair(hass).async_inspect()

    issue = _issue(issue_registry, entry)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["templates"] == FOUND


async def test_what_renders_a_value_is_not_read(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper's own templates are left alone, even rendering text.

    They work out a value: nothing there has to pass.
    """
    sensor = add_sensor_helper(hass, QUOTED, availability=QUOTED)
    switch = add_switch_helper(hass, [COUNTED], value_template=QUOTED)

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, sensor) is None
    assert _issue(issue_registry, switch) is None


async def test_templates_that_can_pass_are_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a condition that can pass is not reported."""
    entry = add_switch_helper(
        hass, [{"condition": "{{ is_state('light.kitchen', 'on') }}"}, COUNTED]
    )

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_disabled_steps_of_a_helper_are_not_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a disabled step is left out: it never renders."""
    entry = add_switch_helper(hass, [{"condition": QUOTED, "enabled": False}, COUNTED])

    await SpookRepair(hass).async_inspect()

    assert _issue(issue_registry, entry) is None


async def test_changed_helper_is_cleared(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue goes once the helper is fixed."""
    entry = add_switch_helper(hass, [{"condition": QUOTED}, COUNTED])

    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry)

    hass.config_entries.async_update_entry(
        entry, options={**entry.options, "turn_on": [COUNTED]}
    )

    await repair._async_inspect_with_cleanup()
    assert _issue(issue_registry, entry) is None

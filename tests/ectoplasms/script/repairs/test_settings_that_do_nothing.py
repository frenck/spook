"""Tests for the script settings that do nothing repair."""

# pylint: disable=wrong-import-order,duplicate-code  # The repairs of one kind share a shape.
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.script.repairs.settings_that_do_nothing import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "script_settings_that_do_nothing_script.haunted"

WAIT = {"wait_template": "{{ is_state('sun.sun', 'below_horizon') }}"}


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, **config: Any
) -> str | None:
    """Set up the haunted script, inspect it, and return the lines reported."""
    assert await async_setup_component(
        hass, "script", {"script": {"haunted": {"alias": "Haunted", **config}}}
    )
    await hass.async_block_till_done()
    assert hass.states.get("script.haunted")

    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return issue.translation_placeholders["found"]


async def test_settings_that_do_nothing_are_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a max the mode never reads, and a wait without a timeout, are reported."""
    assert await _found(
        hass,
        issue_registry,
        mode="single",
        max=4,
        sequence=[{**WAIT, "continue_on_timeout": True}],
    ) == ("- `max: 4`\n- `sequence[0]`: `continue_on_timeout`")

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_settings_that_do_nothing"
    assert issue.translation_placeholders["script"] == "Haunted"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/script{REFERRAL}#settings-that-do-nothing"
    )


async def test_settings_that_count_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a max with a mode that counts runs, and a wait with a timeout, are fine."""
    assert (
        await _found(
            hass,
            issue_registry,
            mode="queued",
            max=4,
            sequence=[{**WAIT, "timeout": 5, "continue_on_timeout": True}],
        )
        is None
    )

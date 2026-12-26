"""Tests for the script parts that can never work repair."""

# pylint: disable=wrong-import-order,duplicate-code  # The repairs of one kind share a shape.
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import ServiceCall, SupportsResponse
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.script.repairs.parts_that_cannot_work import (
    SpookRepair,
)
from tests.documentation_helpers import REFERRAL
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "script_parts_that_cannot_work_script.haunted"


async def _answer(_call: ServiceCall) -> dict[str, Any]:
    """Give a response."""
    return {"answer": 42}


async def _found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, sequence: list[Any]
) -> str | None:
    """Set up the haunted script, inspect it, and return the lines reported."""
    hass.services.async_register(
        "ghost", "ask", _answer, supports_response=SupportsResponse.ONLY
    )
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"haunted": {"alias": "Haunted", "sequence": sequence}}},
    )
    await hass.async_block_till_done()
    assert hass.states.get("script.haunted")

    await SpookRepair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    return issue.translation_placeholders["found"]


async def test_parts_that_can_never_work_are_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a step that fails every time, and a wait no value can end, are reported."""
    assert await _found(
        hass,
        issue_registry,
        [
            {"action": "ghost.ask"},
            {
                "wait_for_trigger": [
                    {
                        "trigger": "numeric_state",
                        "entity_id": "sensor.outside",
                        "above": 10,
                        "below": 10,
                    }
                ],
                "timeout": 60,
            },
            {"action": "light.toggle", "data": {"kelvin": 2700}},
        ],
    ) == (
        "- `sequence[0]`: `ghost.ask`\n"
        "- `sequence[1].wait_for_trigger[0]`: `above: 10`, `below: 10`\n"
        "- `sequence[2].data`: `kelvin`"
    )

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "script_parts_that_cannot_work"
    assert issue.translation_placeholders["script"] == "Haunted"
    assert issue.translation_placeholders["edit"] == "/config/script/edit/haunted"
    assert (
        issue.learn_more_url
        == f"https://spook.boo/script{REFERRAL}#parts-that-can-never-work"
    )


async def test_what_works_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a response taken, and a step that never runs, are fine."""
    assert (
        await _found(
            hass,
            issue_registry,
            [
                {"action": "ghost.ask", "response_variable": "answer"},
                {"action": "ghost.ask", "enabled": False},
            ],
        )
        is None
    )

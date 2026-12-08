"""Tests for what the ghost tools say about the references an automation misses.

A real automation, and the real repair that finds the entities it names
that are not there. The tools read what the repair found, not its markdown.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.automation.repairs.unknown_entity_references import (
    SpookRepair,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

pytestmark = pytest.mark.usefixtures("spook_translations")

_ISSUE_PREFIX = "automation_unknown_entity_references_automation.doors"


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Set up an automation naming a door that is there, and two that are not.

    The kitchen light has a typo, `light.kitchn`, which is plainly the
    kitchen light. The back door is a door that is gone, and the front
    door that is there is another door, not what it was meant to be.
    """
    hass.states.async_set("light.kitchen", "off")
    hass.states.async_set("binary_sensor.front_door", "off")

    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "doors",
                "alias": "Doors",
                "triggers": [
                    {"trigger": "state", "entity_id": "binary_sensor.front_door"},
                    {"trigger": "state", "entity_id": "binary_sensor.back_door"},
                ],
                "actions": [
                    {"action": "light.turn_on", "target": {"entity_id": "light.kitchn"}}
                ],
            }
        },
    )
    await hass.async_block_till_done()

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)

    await SpookRepair(hass).async_inspect()


async def _call(
    hass: HomeAssistant, name: str, user: MockUser, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    return await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


async def _issue_id(hass: HomeAssistant, user: MockUser) -> str:
    """Return the ID of the issue the repair raised about the automation."""
    result = await _call(hass, "spook__list_ghosts", user)
    (issue_id,) = [
        ghost["issue_id"]
        for ghost in result.data["ghosts"]
        if ghost["issue_id"].startswith(_ISSUE_PREFIX)
    ]
    return issue_id


async def test_explain_ghost_has_the_missing_entities_as_data(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each missing entity comes as data, with where it is used.

    The typo gets the kitchen light, with why and how alike. The back door
    gets no candidate: the front door is another door, and comparing the
    domain along with the name made it look like one. Before, the two came
    out at 0.81, past the cutoff.
    """
    issue_id = await _issue_id(hass, hass_admin_user)

    result = await _call(
        hass, "spook__explain_ghost", hass_admin_user, issue_id=issue_id
    )

    assert not result.error, result.data
    assert result.data["found_in"] == {
        "kind": "entity",
        "id": "automation.doors",
        "edit_url": "/config/automation/edit/doors",
    }
    assert result.data["findings"] == [
        {"reference": "binary_sensor.back_door", "status": "unknown", "candidates": []},
        {
            "reference": "light.kitchn",
            "status": "unknown",
            "candidates": [
                {
                    "entity_id": "light.kitchen",
                    "reason": "similar_name",
                    "similarity": 0.92,
                }
            ],
            # One candidate: the swap to it, ready to list first.
            "replace_with": {
                "tool": "spook__replace_reference",
                "arguments": {"old": "light.kitchn", "new": "light.kitchen"},
                "note": (
                    "Without confirm it only lists the places it would "
                    "change: show them to the person, and confirm once "
                    "they agree."
                ),
            },
        },
    ]
    # And the markdown for people agrees.
    assert "did you mean `binary_sensor.front_door`" not in result.data["description"]
    assert "did you mean `light.kitchen`" in result.data["description"]


async def test_diagnose_automation_names_what_is_missing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the diagnosis says which references are missing, not only that some are."""
    issue_id = await _issue_id(hass, hass_admin_user)

    result = await _call(
        hass,
        "spook__diagnose_automation",
        hass_admin_user,
        entity_id="automation.doors",
    )

    assert not result.error, result.data
    (ghost,) = result.data["spook_repairs"]
    assert ghost["issue_id"] == issue_id
    assert ghost["findings"] == ["binary_sensor.back_door", "light.kitchn"]

    (problem,) = [
        problem
        for problem in result.data["problems"]
        if problem["problem"] == "spook_repairs_open"
    ]
    assert problem["findings"] == ["binary_sensor.back_door", "light.kitchn"]

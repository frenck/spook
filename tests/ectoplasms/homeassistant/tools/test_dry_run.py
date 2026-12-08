"""Tests for the tool that dry runs an automation or script."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import async_mock_service

from homeassistant.setup import async_setup_component

import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, ServiceCall

    from .conftest import CallTool

_TOOL = "spook__dry_run"

_EVENING = {
    "id": "evening",
    "alias": "Evening",
    "triggers": [{"trigger": "event", "event_type": "sunset", "id": "sunset"}],
    "actions": [
        {
            "action": "light.turn_on",
            "target": {"entity_id": ["light.lounge", "light.hall"]},
            "data": {"brightness_pct": 60},
        }
    ],
}


@pytest.fixture
async def evening(hass: HomeAssistant) -> list[ServiceCall]:
    """Set up an automation that dims the lights at sunset, and a script."""
    hass.states.async_set(
        "light.lounge",
        "on",
        {"supported_color_modes": ["brightness"], "brightness": 153},
    )
    hass.states.async_set(
        "light.hall", "off", {"supported_color_modes": ["brightness"]}
    )
    calls = async_mock_service(hass, "light", "turn_on")
    assert await async_setup_component(hass, "automation", {"automation": [_EVENING]})
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"lounge": {"sequence": [_EVENING["actions"][0]]}}},
    )
    await hass.async_block_till_done()
    return calls


async def test_dry_run_a_saved_automation(
    call: CallTool,
    hass_admin_user: MockUser,
    evening: list[ServiceCall],
) -> None:
    """Test a loaded automation is walked from what is written, run nowhere."""
    result = await call(
        _TOOL, hass_admin_user, entity_id="automation.evening", trigger={"id": "sunset"}
    )

    assert not result.error
    assert result.data == {
        "ran_as": "automation.evening",
        "trigger": {"id": "sunset", "idx": "0", "platform": "event"},
        "steps": [
            {
                "path": "action/0",
                "call": "light.turn_on",
                "data": {"brightness_pct": 60},
                "entities": {
                    "light.hall": {
                        "changes": {"state": ["off", "on"], "brightness": [None, 153]}
                    },
                    "light.lounge": "already",
                },
            }
        ],
        "ends": "finished",
        "changes_nothing": False,
        "credit": SPOOK_CREDIT,
    }
    assert not evening


async def test_dry_run_a_script_and_a_draft(
    call: CallTool,
    hass_admin_user: MockUser,
    evening: list[ServiceCall],
) -> None:
    """Test a script and a draft are walked the same way."""
    script = await call(_TOOL, hass_admin_user, entity_id="script.lounge")
    draft = await call(
        _TOOL,
        hass_admin_user,
        draft={"kind": "script", "config": {"sequence": [{"stop": "Nothing to do"}]}},
    )

    assert script.data["steps"][0]["path"] == "sequence/0"
    assert script.data["ran_as"] == "script.lounge"
    assert draft.data == {
        "ran_as": "script draft",
        "steps": [{"path": "sequence/0", "stop": "Nothing to do"}],
        "ends": "stopped",
        "at": "sequence/0",
        "stop": "Nothing to do",
        "changes_nothing": True,
        "credit": SPOOK_CREDIT,
    }
    assert not evening


async def test_trigger_data_as_a_json_string(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test trigger data that came in as one JSON string, the way Gemini sends it."""
    hass.states.async_set("person.paulus", "home")
    draft = {
        "kind": "automation",
        "config": {
            "triggers": [
                {"trigger": "state", "entity_id": "person.paulus", "id": "arrived"}
            ],
            "conditions": [
                {
                    "condition": "template",
                    "value_template": "{{ trigger.to_state.state == 'home' }}",
                }
            ],
            "actions": [{"stop": "Welcome"}],
        },
    }

    result = await call(
        _TOOL,
        hass_admin_user,
        draft=draft,
        trigger={"id": "arrived", "data": {"json": '{"to_state": "home"}'}},
    )

    assert result.data["conditions"]["result"] is True
    assert result.data["ends"] == "stopped"


async def test_assume_a_state(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    evening: list[ServiceCall],
) -> None:
    """Test a state assumed, also as one JSON string, without touching the house."""
    assume = '{"light.hall": {"state": "on", "attributes": {"brightness": 153}}}'
    result = await call(
        _TOOL,
        hass_admin_user,
        entity_id="automation.evening",
        trigger={"id": "sunset"},
        assume={"json": assume},
    )

    assert result.data["steps"][0]["entities"] == {
        "light.hall": "already",
        "light.lounge": "already",
    }
    assert result.data["changes_nothing"] is True
    assert result.data["assume"] == {"read": ["light.hall"], "not_read": []}
    assert hass.states.get("light.hall").state == "off"
    assert not evening


@pytest.mark.usefixtures("evening")
@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"entity_id": "light.lounge"}, "Give an automation or a script"),
        ({"entity_id": "automation.gone"}, "automation.gone is not loaded"),
        ({}, "Give the entity_id of an automation or script, or a draft"),
        (
            {"entity_id": "script.lounge", "draft": {"kind": "script", "config": {}}},
            "not both",
        ),
        (
            {"entity_id": "script.lounge", "trigger": {"index": 0}},
            "Only an automation has a trigger",
        ),
        ({"entity_id": "automation.evening", "trigger": {"index": 4}}, "no trigger 4"),
        (
            {"draft": {"kind": "automation", "config": {"actions": "nope"}}},
            "It does not validate",
        ),
    ],
)
async def test_what_the_tool_refuses(
    call: CallTool,
    hass_admin_user: MockUser,
    arguments: dict[str, object],
    message: str,
) -> None:
    """Test what cannot be walked is said, and nothing more."""
    result = await call(_TOOL, hass_admin_user, **arguments)

    assert result.error
    assert message in result.data["error"]


@pytest.mark.usefixtures("evening")
async def test_only_for_a_signed_in_administrator(call: CallTool, paulus: User) -> None:
    """Test the answer can tell where people are, so it wants an administrator."""
    nobody = await call(_TOOL, None, entity_id="automation.evening")
    user = await call(_TOOL, paulus, entity_id="automation.evening")

    assert nobody.error
    assert user.error

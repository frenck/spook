"""Tests for spook/agent_tools/list and spook/agent_tools/update.

What the panel reads to show what AI agents may do in this house, and
switches it with. The shape is what that page is built against, so it is
pinned here key for key.
"""

from __future__ import annotations

import ast
import re
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components import websocket_api

from custom_components.spook.const import SPOOK_ROOT
from custom_components.spook.base.settings import (
    AGENT_INSTRUCTIONS_LONGEST,
    AgentTools,
    async_get_settings,
)
from custom_components.spook.ectoplasms.spook.websocket.agent_tools_update import (
    ERR_UNKNOWN_TOOL,
)
from custom_components.spook.llm_tools.base import (
    async_get_available_tools,
    async_get_spook_tools,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

LIST = "spook/agent_tools/list"
UPDATE = "spook/agent_tools/update"


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> None:
    """Set Spook up bare, with the tools of what a house always has loaded.

    Home Assistant itself and its repairs, which Spook depends on.
    """
    _ = skip_dependency_setup
    await bare_spook(hass, monkeypatch)()
    hass.config.components.update({"homeassistant", "repairs"})


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: None
) -> MockHAClientWebSocket:
    """Return an administrator's connection to Spook."""
    _ = set_up_spook
    return await hass_ws_client(hass)


async def _ask(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send one command, and return the whole answer."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def test_the_list(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Test every tool this house has what for: group, icon, kind and switch.

    Not a tool about an integration that is not loaded.
    """
    response = await _ask(client, type=LIST)

    assert response["success"], response
    result = response["result"]
    assert set(result) == {
        "tools",
        "groups_off",
        "look_only",
        "instructions",
        "ask_credit",
    }
    assert result["groups_off"] == []
    assert result["look_only"] is False
    assert result["instructions"] == ""
    assert result["ask_credit"] is True

    by_name = {tool["name"]: tool for tool in result["tools"]}
    assert set(by_name) == {tool.name for tool in async_get_available_tools(hass)}
    assert "spook__zwave_node" not in by_name
    assert by_name["spook__list_features"] == {
        "name": "spook__list_features",
        "group": "repairs_and_ideas",
        "icon": "spook:waving",
        "kind": "looks",
        "on": True,
        "handed_out": True,
    }
    assert by_name["spook__ignore_ghost"]["kind"] == "changes"
    assert by_name["spook__delete_note"]["kind"] == "removes"
    assert all(tool["on"] and tool["handed_out"] for tool in result["tools"])


async def test_switching(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Test each switch, several tools at once, answered with how it is now."""
    response = await _ask(
        client,
        type=UPDATE,
        groups={"xray": False},
        tools={"spook__list_features": False, "spook__notes": False},
        look_only=True,
        instructions="  The cat is called Spook.  ",
        ask_credit=False,
    )

    assert response["success"], response
    result = response["result"]
    assert result["groups_off"] == ["xray"]
    assert result["look_only"] is True
    assert result["instructions"] == "The cat is called Spook."
    assert result["ask_credit"] is False

    by_name = {tool["name"]: tool for tool in result["tools"]}
    # Off by its own switch.
    assert by_name["spook__list_features"]["on"] is False
    assert by_name["spook__list_features"]["handed_out"] is False
    # Its group is off, its own switch is not.
    assert by_name["spook__xray_overview"]["on"] is True
    assert by_name["spook__xray_overview"]["handed_out"] is False
    # Look only.
    assert by_name["spook__ignore_ghost"]["on"] is True
    assert by_name["spook__ignore_ghost"]["handed_out"] is False
    assert by_name["spook__list_ghosts"]["handed_out"] is True

    handed_out = {tool["name"] for tool in result["tools"] if tool["handed_out"]}
    assert handed_out == {tool.name for tool in async_get_spook_tools(hass)}

    # What is left out stays as it is, and None clears the instructions.
    response = await _ask(
        client, type=UPDATE, tools={"spook__list_features": True}, instructions=None
    )

    assert response["success"], response
    assert async_get_settings(hass).agent_tools == AgentTools(
        groups_off=frozenset({"xray"}),
        tools_off=frozenset({"spook__notes"}),
        look_only=True,
        instructions="",
        ask_credit=False,
    )
    assert response["result"] == (await _ask(client, type=LIST))["result"]


async def test_a_tool_of_an_integration_not_loaded_can_be_switched(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Test a tool Spook has, but this house has not loaded, is no error.

    It is off once its integration loads.
    """
    response = await _ask(client, type=UPDATE, tools={"spook__zwave_node": False})

    assert response["success"], response
    assert "spook__zwave_node" in async_get_settings(hass).agent_tools.tools_off


@pytest.mark.parametrize(
    "message",
    [
        {"groups": {"kitchen": False}},
        {"groups": {"xray": "off"}},
        {"tools": {"spook__notes": 0}},
        {"look_only": "yes"},
        {"instructions": ["Hi"]},
        {"instructions": "x" * (AGENT_INSTRUCTIONS_LONGEST + 1)},
    ],
)
async def test_what_makes_no_sense_is_refused(
    hass: HomeAssistant, client: MockHAClientWebSocket, message: dict[str, Any]
) -> None:
    """Test a message that is not well formed changes nothing."""
    response = await _ask(client, type=UPDATE, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
    assert async_get_settings(hass).agent_tools == AgentTools()


async def test_a_tool_spook_does_not_have_changes_nothing(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Test one unknown tool, and the rest of the message is not applied."""
    response = await _ask(
        client,
        type=UPDATE,
        groups={"xray": False},
        tools={"spook__notes": False, "spook__haunted_house": False},
    )

    assert not response["success"]
    assert response["error"] == {
        "code": ERR_UNKNOWN_TOOL,
        "message": "Spook has no tool spook__haunted_house.",
    }
    assert async_get_settings(hass).agent_tools == AgentTools()


@pytest.mark.parametrize(
    "message",
    [{"type": LIST}, {"type": UPDATE, "look_only": True}],
)
async def test_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: None,
    message: dict[str, Any],
) -> None:
    """Test a user without admin rights reads and changes nothing."""
    _ = set_up_spook
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _ask(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
    assert async_get_settings(hass).agent_tools == AgentTools()


@pytest.mark.parametrize(
    ("module", "message"),
    [
        ("agent_tools_list", {"type": LIST}),
        ("agent_tools_update", {"type": UPDATE, "look_only": True}),
    ],
)
async def test_a_home_assistant_too_old_for_the_tools_says_so(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
    module: str,
    message: dict[str, Any],
) -> None:
    """Test both commands answer, and change nothing, where the tools cannot be.

    Spook loads on a Home Assistant older than its tools, and these commands
    load with it.
    """
    monkeypatch.setattr(
        f"custom_components.spook.ectoplasms.spook.websocket.{module}.TOOLS_SUPPORTED",
        False,
    )

    response = await _ask(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_SUPPORTED
    assert async_get_settings(hass).agent_tools == AgentTools()


@pytest.mark.parametrize("module", ["agent_tools_list", "agent_tools_update"])
def test_the_commands_load_without_the_base_of_the_tools(module: str) -> None:
    """Test neither command imports the base of the tools when it loads.

    That base only imports on a Home Assistant new enough for the tools, and
    a command that pulls it in at the top would keep it from loading on an
    older one. Inside the handler, past the check, is where it belongs.
    """
    source = (
        SPOOK_ROOT / "ectoplasms" / "spook" / "websocket" / f"{module}.py"
    ).read_text()

    at_the_top = [
        node.module
        for node in ast.parse(source).body
        if isinstance(node, ast.ImportFrom) and node.module
    ]

    assert "llm_tools.api" in at_the_top
    assert "llm_tools.base" not in at_the_top


def test_the_panel_knows_the_limit_of_the_instructions() -> None:
    """Test the panel counts to the same limit Spook refuses over."""
    update = (
        SPOOK_ROOT.parents[1] / "frontend/shared/src/websocket/agent-tools-update.ts"
    ).read_text(encoding="utf-8")

    longest = re.search(r"AGENT_INSTRUCTIONS_LONGEST = (\d+);", update)
    assert longest
    assert int(longest.group(1)) == AGENT_INSTRUCTIONS_LONGEST

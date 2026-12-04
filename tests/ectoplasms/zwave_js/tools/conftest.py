"""The Z-Wave JS tools: one network, and Spook's tools found for it.

The nodes start the way the shared harness sets them up: not interviewed.
A test tells each node what Z-Wave JS would, through the library's own
update, so what the tools read is what the library makes of it.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook import llm_tools
from custom_components.spook.const import DOMAIN
import pytest

from ..conftest import node_state

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser
    from zwave_js_server.model.node import Node

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

# Node statuses, as Z-Wave JS numbers them.
ASLEEP = 1
DEAD = 3
ALIVE = 4

# What a node with nothing to tell counts.
QUIET_STATISTICS = {
    "commandsTX": 0,
    "commandsRX": 0,
    "commandsDroppedTX": 0,
    "commandsDroppedRX": 0,
    "timeoutResponse": 0,
}


@pytest.fixture
async def network(
    hass: HomeAssistant, make_network: Callable[..., Awaitable[MockConfigEntry]]
) -> MockConfigEntry:
    """Set Z-Wave JS up with one network, and find Spook's tools."""
    assert await async_setup_component(hass, "homeassistant", {})
    entry = await make_network()

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)
    return entry


def set_node(entry: MockConfigEntry, node_id: int, **state: Any) -> Node:
    """Give a node what Z-Wave JS would tell about it, and return it.

    Interviewed, alive and quiet, unless the test says otherwise.
    """
    node = entry.runtime_data.client.driver.controller.nodes[node_id]
    node.update(
        {
            **node_state(node_id),
            "ready": True,
            "status": ALIVE,
            "statistics": QUIET_STATISTICS,
            "endpoints": [{"nodeId": node_id, "index": 0, "commandClasses": []}],
            **state,
        }
    )
    return node


def llm_context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    async def _call(
        tool_name: str, user: MockUser | None, /, **tool_args: Any
    ) -> ToolResult:
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == tool_name)
        return await tool.async_call(
            hass, ToolInput(tool_name=tool_name, tool_args=tool_args), llm_context(user)
        )

    return _call

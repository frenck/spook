"""The ZHA tools: one network, and Spook's tools found for it."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import time

import zigpy.device
import zigpy.types

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

from ..conftest import COORDINATOR

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from ..conftest import FakeApplication

type CallTool = Callable[..., Awaitable[ToolResult]]

# The stick this network ran on before it moved to the one it runs on now.
OLD_STICK = zigpy.types.EUI64.convert("00:15:8d:00:02:32:4f:01")


@pytest.fixture
def application_with_old_stick(application: FakeApplication) -> FakeApplication:
    """Return the network, with the coordinator it had before, gone since."""
    current = application.devices[COORDINATOR]
    old_stick = zigpy.device.ZigbeeDevice(application, OLD_STICK, 0x6F06)
    old_stick.node_desc = current.node_desc
    old_stick.manufacturer = "Radios & Co"
    old_stick.model = "Old stick"
    endpoint = old_stick.add_endpoint(1)
    endpoint.profile_id = current.endpoints[1].profile_id
    old_stick.status = zigpy.device.Status.ENDPOINTS_INIT
    old_stick.last_seen = time.time() - 30 * 86400
    application.devices[OLD_STICK] = old_stick
    return application


@pytest.fixture
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
async def network(
    make_zha: Callable[[], Awaitable[MockConfigEntry]],
    spook_tools: None,
) -> MockConfigEntry:
    """Set ZHA up over the made-up network, and find Spook's tools."""
    _ = spook_tools
    return await make_zha()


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

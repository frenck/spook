"""The Matter tools: one server, and Spook's tools found for it."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

_MATTER = "custom_components.spook.ectoplasms.matter"


@contextmanager
def budget_of(seconds: float) -> Iterator[None]:
    """Give the Matter tools this many seconds to answer in, not the real budget.

    Patched where the budget is kept, and in each tool that names it.
    """
    with ExitStack() as stack:
        for module in ("nodes", "tools.matter_interview", "tools.matter_ping"):
            stack.enter_context(patch(f"{_MATTER}.{module}.TOOL_BUDGET", seconds))
        yield


@pytest.fixture
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
async def network(
    make_matter: Callable[[], Awaitable[MockConfigEntry]],
    spook_tools: None,
) -> MockConfigEntry:
    """Set Matter up over the made-up server, and find Spook's tools."""
    _ = spook_tools
    return await make_matter()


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

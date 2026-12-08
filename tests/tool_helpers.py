"""Shared helpers for testing Spook's tools for assistants."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

# What every answer of a Spook tool carries, unless the tool credits more.
SPOOK_CREDIT = f"{llm_tools.CREDIT} {llm_tools.CREDIT_ASK}"


def tool_context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


def offered_tools(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools Spook hands out right now."""
    return {tool.name for tool in llm_tools.async_get_spook_tools(hass)}


async def async_call_tool(
    hass: HomeAssistant, tool_name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would.

    Not `name`: a tool can take a `name` of its own.
    """
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next((tool for tool in offered if tool.name == tool_name), None)
    assert tool is not None, (
        f"{tool_name} is not offered, only {[t.name for t in offered]}"
    )
    return await tool.async_call(
        hass, ToolInput(tool_name=tool_name, tool_args=tool_args), tool_context(user)
    )


async def async_set_up_spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)

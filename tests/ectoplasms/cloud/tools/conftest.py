"""Fixtures for the tests of Spook's Home Assistant Cloud tools.

The cloud is a stand-in, from cloud_stand_in. The rest of the house is
Home Assistant's own: the exposure settings, the entity registry, the
states.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import (
    BACK_DOOR,
    FRONT_DOOR,
    KITCHEN,
    make_cloud,
    set_up_cloud,
)
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from types import SimpleNamespace

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    await async_set_up_spook_tools(hass)


@pytest.fixture
def cloud(hass: HomeAssistant) -> SimpleNamespace:
    """Return a signed in cloud, set up."""
    return set_up_cloud(hass, make_cloud())


@pytest.fixture
def doors(hass: HomeAssistant) -> None:
    """Set up two locks and a light, the way their integrations would."""
    hass.states.async_set(FRONT_DOOR, "locked", {"friendly_name": "Front door"})
    hass.states.async_set(BACK_DOOR, "locked", {"friendly_name": "Back door"})
    hass.states.async_set(
        KITCHEN,
        "on",
        {
            "friendly_name": "Kitchen",
            "supported_color_modes": ["onoff"],
            "color_mode": "onoff",
        },
    )


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    async def _call(
        tool_name: str, user: MockUser | None, /, **tool_args: Any
    ) -> ToolResult:
        return await async_call_tool(hass, tool_name, user, **tool_args)

    return _call

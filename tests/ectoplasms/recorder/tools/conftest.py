"""Fixtures for the tests of Spook's tools that fix long-term statistics.

A real recorder with a real database, and statistics put in it the way an
integration imports them. Home Assistant's own check finds the problems:
nothing about them is made up.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.recorder_database import statistics_sources
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Generator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

#: How many hours of statistics each one gets.
HOURS = 3


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture(autouse=True)
async def spook_tools(recorder_mock: Any, hass: HomeAssistant) -> None:
    """Find Spook's tools, with a recorder, and sensors it checks."""
    _ = recorder_mock
    assert await async_setup_component(hass, "homeassistant", {})
    # The sensor integration brings the check of sensor statistics along.
    assert await async_setup_component(hass, "sensor", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
def settled() -> Generator[None]:
    """Have statistics without an entity count as abandoned right away.

    The repair waits a quarter of an hour first, and so do the tools.
    """
    with patch.object(statistics_sources, "_SETTLING_TIME", timedelta(0)):
        yield


async def async_add_statistics(
    hass: HomeAssistant, statistic_id: str, unit: str | None
) -> None:
    """Put a few hours of statistics in the database, the way an import does.

    Without a name, like the sensor integration writes them, so a statistic
    without an entity looks abandoned rather than imported on purpose.
    """
    top_of_the_hour = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": statistic_id,
            "unit_class": None,
            "unit_of_measurement": unit,
        },
        [
            {
                "start": top_of_the_hour - timedelta(hours=hour),
                "mean": 1.0,
                "min": 1.0,
                "max": 1.0,
            }
            for hour in range(1, HOURS + 1)
        ],
    )
    await async_wait_recording_done(hass)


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
    """Return what calls one of Spook's tools the way Home Assistant would.

    Asked to confirm with True, it previews first and confirms with the
    token of that preview, the way a model does.
    """

    async def _call_once(
        tool_name: str, user: MockUser | None, tool_args: dict[str, Any]
    ) -> ToolResult:
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == tool_name)
        return await tool.async_call(
            hass, ToolInput(tool_name=tool_name, tool_args=tool_args), llm_context(user)
        )

    async def _call(
        tool_name: str, user: MockUser | None, /, **tool_args: Any
    ) -> ToolResult:
        if tool_args.get("confirm") is True:
            preview = {
                key: value for key, value in tool_args.items() if key != "confirm"
            }
            previewed = await _call_once(tool_name, user, preview)
            tool_args["confirm"] = (previewed.data or {}).get("confirm", "no preview")
        return await _call_once(tool_name, user, tool_args)

    return _call

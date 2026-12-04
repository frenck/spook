"""Fixtures for the tests of Spook's Labs tools."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.tool_helpers import async_set_up_spook_tools

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    await async_set_up_spook_tools(hass)

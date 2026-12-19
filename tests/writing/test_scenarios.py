"""Named scenarios belong to one stored configuration in the connected home."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING
from unittest.mock import Mock, patch

import pytest

from custom_components.spook.writing.scenarios import (
    async_remove_scenarios,
    async_scenarios,
)
from custom_components.spook.writing.config_writing import (
    ConfigConflictError,
    ConfigStorageError,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_LIST = {"domain": "script", "item_id": "hall", "operation": "list"}
_CREATE = {
    **_LIST,
    "operation": "create",
    "scenario": {"name": "Night", "assume": {}, "expect": {"no_actions": True}},
}


async def test_concurrent_edits(hass: HomeAssistant) -> None:
    """Concurrent creates keep both checks. A revision can be replaced only once."""
    check = Mock()
    await asyncio.gather(*(async_scenarios(hass, _CREATE, check) for _ in range(2)))
    first, second = await async_scenarios(hass, _LIST, check)
    assert first["id"] != second["id"]
    request = {
        **_CREATE,
        "operation": "update",
        "scenario_id": first["id"],
        "revision": first["revision"],
    }
    outcomes = await asyncio.gather(
        *(async_scenarios(hass, request, check) for _ in range(2)),
        return_exceptions=True,
    )
    assert sum(isinstance(outcome, ConfigConflictError) for outcome in outcomes) == 1
    assert sum(isinstance(outcome, list) for outcome in outcomes) == 1
    await async_remove_scenarios(hass)
    assert await async_scenarios(hass, _LIST, check) == []


async def test_failed_write(hass: HomeAssistant) -> None:
    """Do not acknowledge a save when the Store only logged the failure."""
    with (
        patch("custom_components.spook.writing.scenarios.Store.async_save"),
        pytest.raises(ConfigStorageError),
    ):
        await async_scenarios(hass, _CREATE, Mock())


async def test_revoked_during_load(hass: HomeAssistant) -> None:
    """A session that expired during the read cannot make a change."""
    check = Mock(side_effect=[None, PermissionError])
    with pytest.raises(PermissionError):
        await async_scenarios(hass, _CREATE, check)
    assert await async_scenarios(hass, _LIST, Mock()) == []

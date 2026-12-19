"""Bounds for the managed configuration sent to editor clients."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING
from unittest.mock import patch

from custom_components.spook.writing.editor_snapshot import async_snapshot
from custom_components.spook.writing.managed_editor import ManagedEditor

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_byte_budget(hass: HomeAssistant) -> None:
    """An oversized document leaves room for later files, including Unicode text."""
    scripts = {
        "script.big": ("big", {"alias": "X" * 1000}),
        "script.small": ("small", {"alias": "💡"}),
    }
    with patch.object(ManagedEditor, "async_files", side_effect=[{}, scripts] * 3):
        result = await async_snapshot(hass, max_files=2, max_bytes=500)
        assert result["truncated"]
        assert [item["id"] for item in result["files"]] == ["script.small"]
        budget = len(json.dumps({**result, "truncated": False}))
        assert await async_snapshot(hass, max_files=2, max_bytes=budget) == result
        assert await async_snapshot(hass, max_files=2, max_bytes=budget - 1) == {
            "files": [],
            "truncated": True,
        }

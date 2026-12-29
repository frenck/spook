"""Bounds for the managed configuration sent to editor clients."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING
from unittest.mock import patch

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.writing.config_writing import ConfigConflictError
from custom_components.spook.writing.editor_snapshot import async_snapshot
from custom_components.spook.writing.managed_editor import (
    Document,
    Index,
    ManagedEditor,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_byte_budget(hass: HomeAssistant) -> None:
    """An oversized document leaves room for later files, including Unicode text."""
    scripts = {
        "script.big": ("big", {"alias": "X" * 1000}),
        "script.small": ("small", {"alias": "💡"}),
    }
    with patch.object(
        ManagedEditor, "async_index", side_effect=[Index(), Index(scripts)] * 3
    ):
        result = await async_snapshot(hass, max_files=2, max_bytes=500)
        assert result["truncated"]
        assert [item["id"] for item in result["files"]] == ["script.small"]
        budget = len(json.dumps({**result, "truncated": False}))
        assert await async_snapshot(hass, max_files=2, max_bytes=budget) == result
        assert await async_snapshot(hass, max_files=2, max_bytes=budget - 1) == {
            "files": [],
            "truncated": True,
        }


async def test_rendered_literals(hass: HomeAssistant) -> None:
    """Rendered YAML and JavaScript number spelling must survive the prefilter."""
    item = {
        "actions": [],
        "variables": {},
        "description": "one\ntwo",
        "num": 1e-7,
        "small": 1e-6,
    }
    with patch.object(
        ManagedEditor,
        "async_index",
        return_value=Index({"script.demo": ("demo", item)}),
    ):
        for query in (
            "actions: []",
            "variables: {}",
            "description: |-",
            "num: 1e-7",
            "small: 0.000001",
        ):
            result = await async_snapshot(
                hass, max_files=4, max_bytes=2000, query=query
            )
            assert result["files"], query
            assert not result["truncated"]


async def test_dashboard_conflict(hass: HomeAssistant) -> None:
    """A dashboard disappearing during a search does not hide unrelated results."""
    with (
        patch.object(
            ManagedEditor,
            "async_index",
            side_effect=[
                Index(),
                Index({"script.demo": ("demo", {"alias": "Demo"})}),
            ],
        ),
        patch.object(DASHBOARDS, "paths", return_value=["broken", "working"]),
        patch.object(
            DASHBOARDS,
            "async_open",
            side_effect=[
                ConfigConflictError(),
                Document("working", {"views": []}, "rev"),
            ],
        ),
    ):
        result = await async_snapshot(hass, max_files=4, max_bytes=2000)
        assert [f["id"] for f in result["files"]] == ["script.demo", "working"]
        assert result["truncated"]

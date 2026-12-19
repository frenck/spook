"""Navigation targets offered by managed dashboards."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from custom_components.spook.dashboards.routes import async_routes

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _storage(hass: HomeAssistant, path: str) -> LovelaceStorage:
    dashboard = LovelaceStorage(hass, {"id": path, "url_path": path})
    hass.data["lovelace"].dashboards[path] = dashboard
    return dashboard


async def test_storage_routes(hass: HomeAssistant) -> None:
    """Never open a YAML dashboard or send unrelated saved fields."""
    yaml = SimpleNamespace(async_load=AsyncMock())
    hass.data["lovelace"] = SimpleNamespace(dashboards={"yaml-wall": yaml})
    broken = _storage(hass, "broken-wall")
    _storage(hass, "empty-wall")
    await _storage(hass, "generated-wall").async_save({"strategy": {}, "views": [{}]})
    await _storage(hass, "my-wall").async_save(
        {
            "views": [
                {
                    "path": "café",
                    "title": "  Home  ",
                    "cards": [{"type": "markdown", "content": "private"}],
                },
                {"subview": True, "title": "Details"},
                {"path": "office"},
                {"cards": []},
            ]
        }
    )
    with patch.object(broken, "async_load", side_effect=OSError):
        assert await async_routes(hass) == [
            {"path": "/my-wall/café", "title": "Home"},
            {"path": "/my-wall/1", "title": "Details"},
            {"path": "/my-wall/office", "title": "office"},
            {"path": "/my-wall/3", "title": "View 4"},
        ]
    yaml.async_load.assert_not_awaited()


async def test_ambiguous_routes(hass: HomeAssistant) -> None:
    """Filter duplicate, generated and unsafe views without renumbering siblings."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await _storage(hass, "my-wall").async_save(
        {
            "views": [
                {"path": "1"},
                {},
                {"path": "same"},
                {"path": "same"},
                {"path": "generated"},
                {"path": "generated", "strategy": {}},
                {"type": "custom:chart", "path": "opaque"},
                {"path": "opaque"},
                {"path": "../escape"},
                {"path": "hass-unused-entities"},
                {"path": "{{ name }}"},
                {"path": "https://other"},
                {"path": 23},
                {"path": "01"},
                {"path": "0x1"},
                {"path": "1e0"},
                {"path": "x" * 201},
                {"path": "visible", "title": "OK"},
                {},
            ]
        }
    )
    assert await async_routes(hass) == [
        {"path": "/my-wall/visible", "title": "OK"},
        {"path": "/my-wall/18", "title": "View 19"},
    ]


async def test_bounded_routes(hass: HomeAssistant) -> None:
    """Check all collisions before limiting the reply and keep labels compact."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    limit = 500
    views = [{"path": "duplicate"}, {"title": "\n\u202e" + "A" * 200}]
    views.extend({"path": f"view-{i}"} for i in range(limit))
    views.append({"path": "duplicate"})
    await _storage(hass, "my-wall").async_save({"views": views})
    routes = await async_routes(hass)
    assert len(routes) == limit
    assert routes[0] == {"path": "/my-wall/1", "title": "A" * 120}
    assert routes[-1]["path"] == "/my-wall/view-498"


async def test_replaced_dashboard(hass: HomeAssistant) -> None:
    """Drop paths that changed hands during a later load."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await _storage(hass, "old-wall").async_save({"views": [{}]})
    last = _storage(hass, "last-wall")

    async def replace(*, force: bool) -> dict:
        assert not force
        _storage(hass, "old-wall")
        return {"views": [{}]}

    with patch.object(last, "async_load", side_effect=replace):
        assert await async_routes(hass) == [{"path": "/last-wall/0", "title": "View 1"}]

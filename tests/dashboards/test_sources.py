"""Privacy and ownership of dashboard source classifications."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import HomeAssistantError

from custom_components.spook.dashboards.sources import async_sources

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _storage(hass: HomeAssistant, path: str) -> LovelaceStorage:
    dashboard = LovelaceStorage(hass, {"id": path, "url_path": path})
    hass.data["lovelace"].dashboards[path] = dashboard
    return dashboard


async def test_named_storage_only(hass: HomeAssistant) -> None:
    """Never load YAML, unnamed storage, malformed data or inaccessible sources."""
    yaml = SimpleNamespace(async_load=AsyncMock())
    default = LovelaceStorage(hass, None)
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={"yaml-wall": yaml, "default-wall": default}
    )
    _storage(hass, "unsafe/path")
    _storage(hass, "empty-wall")
    with (
        patch.object(default, "async_load") as unnamed,
        patch.object(_storage(hass, "broken-wall"), "async_load", side_effect=OSError),
        patch.object(_storage(hass, "invalid-wall"), "async_load", return_value=[]),
        patch.object(
            _storage(hass, "error-wall"), "async_load", side_effect=HomeAssistantError
        ),
    ):
        assert await async_sources(hass) == {"empty-wall": "generated"}
        unnamed.assert_not_awaited()
        yaml.async_load.assert_not_awaited()


async def test_replaced_dashboard(hass: HomeAssistant) -> None:
    """Drop paths that changed hands during a later load."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    _storage(hass, "old-wall")
    last = _storage(hass, "last-wall")

    async def replace(*, force: bool) -> dict:
        assert not force
        _storage(hass, "old-wall")
        return {"views": []}

    with patch.object(last, "async_load", side_effect=replace):
        assert await async_sources(hass) == {"last-wall": "stored"}


async def test_bounded_loads(hass: HomeAssistant) -> None:
    """Bound storage reads even when an early dashboard cannot be read."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    limit = 500
    for number in range(limit + 1):
        _storage(hass, f"wall-{number}")
    with patch.object(
        LovelaceStorage, "async_load", side_effect=[OSError, *([{"views": []}] * limit)]
    ) as load:
        assert len(await async_sources(hass)) == limit - 1
        assert load.await_count == limit


async def test_recovery_mode(hass: HomeAssistant) -> None:
    """Recovery mode must not mislabel saved configurations as generated."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    _storage(hass, "some-wall")
    hass.config.recovery_mode = True
    assert await async_sources(hass) == {}

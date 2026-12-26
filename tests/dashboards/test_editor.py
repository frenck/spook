"""Dashboard editor guards around Home Assistant's storage operation."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.dashboards.lifecycle import deletable_dashboard
from custom_components.spook.writing.config_writing import (
    ConfigConflictError,
    ConfigStorageError,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_guard_save(hass: HomeAssistant) -> None:
    """Check permissions at write time and distinguish storage errors."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    await dashboard.async_save({"views": []})
    doc = await DASHBOARDS.async_open(hass, "dash-home")
    args = (hass, doc.key, doc.revision, {"views": [{"title": "New"}]}, Context())
    with patch.object(dashboard, "async_save", side_effect=OSError) as save:
        with pytest.raises(Unauthorized):
            await DASHBOARDS.async_save(
                *args, check_access=Mock(side_effect=Unauthorized)
            )
        save.assert_not_called()
        with pytest.raises(ConfigStorageError):
            await DASHBOARDS.async_save(*args, check_access=Mock())
    assert await dashboard.async_load(force=False) == {"views": []}


async def test_guard_icon(hass: HomeAssistant) -> None:
    """Check permissions at write time and detect competing metadata changes."""
    assert await async_setup_component(hass, "lovelace", {})
    doc = await DASHBOARDS.async_create(
        hass, "dash-home", "Home", {"views": []}, check_access=Mock()
    )
    args = (hass, doc.key, doc.revision, "mdi:lamp")
    _, collection, item_id = deletable_dashboard(hass, doc.key)
    with patch.object(collection, "async_update_item", side_effect=OSError) as update:
        with pytest.raises(Unauthorized):
            await DASHBOARDS.async_change_icon(
                *args, check_access=Mock(side_effect=Unauthorized)
            )
        update.assert_not_called()
        with pytest.raises(ConfigStorageError):
            await DASHBOARDS.async_change_icon(*args, check_access=Mock())
    assert await DASHBOARDS.async_open(hass, doc.key) == doc

    update_item = collection.async_update_item

    async def concurrent_update(key: str, changes: dict[str, str]) -> None:
        assert key == item_id
        await update_item(key, {**changes, "title": "Changed elsewhere"})

    with (
        patch.object(collection, "async_update_item", side_effect=concurrent_update),
        pytest.raises(ConfigConflictError),
    ):
        await DASHBOARDS.async_change_icon(*args, check_access=Mock())


async def test_icon_detects_changed_json_type(hass: HomeAssistant) -> None:
    """A competing save can change JSON even when Python considers the values equal."""
    assert await async_setup_component(hass, "lovelace", {})
    doc = await DASHBOARDS.async_create(
        hass, "dash-home", "Home", {"views": [{"visible": True}]}, check_access=Mock()
    )
    dashboard, collection, _ = deletable_dashboard(hass, doc.key)
    update_item = collection.async_update_item

    async def concurrent_save(key: str, changes: dict[str, str]) -> None:
        await update_item(key, changes)
        await dashboard.async_save({"views": [{"visible": 1}]})

    with (
        patch.object(collection, "async_update_item", side_effect=concurrent_save),
        pytest.raises(ConfigConflictError),
    ):
        await DASHBOARDS.async_change_icon(
            hass, doc.key, doc.revision, "mdi:lamp", check_access=Mock()
        )

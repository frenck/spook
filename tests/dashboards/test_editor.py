"""Dashboard editor guards around Home Assistant's storage operation."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.writing.config_writing import ConfigStorageError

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

"""Revision-guarded management of dashboard metadata and storage."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS
from custom_components.spook.writing.config_writing import ConfigStorageError

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_manage(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Only negotiated administrators can rename or delete a current revision."""
    assert await async_setup_component(hass, "lovelace", {})
    doc = await DASHBOARDS.async_create(
        hass,
        "dash-home",
        "Home",
        {"views": [{"cards": [{"type": "custom:test"}]}]},
        check_access=Mock(),
    )
    other = await hass_ws_client(hass, hass_read_only_access_token)
    client = await hass_ws_client(hass)

    rename = {
        "type": "spook/editor/rename_dashboard",
        "key": doc.key,
        "revision": doc.revision,
        "title": "Updated",
    }
    delete = {
        "type": "spook/editor/delete_dashboard",
        "key": doc.key,
        "revision": doc.revision,
    }
    for cmd in (rename, delete):
        assert await refusal(other, cmd) == "unauthorized"
        assert await refusal(client, cmd) == "negotiation_required"
    checked = await ask(client, CHECK)
    assert {"dashboard.rename", "dashboard.delete"}.issubset(
        checked["result"]["capabilities"]
    )
    assert await refusal(client, {**rename, "title": "  "}) == "invalid_config"
    dashboard = hass.data["lovelace"].dashboards[doc.key]
    before = dict(dashboard.config)
    renamed = (await ask(client, rename))["result"]
    assert dashboard.config == {**before, "title": "Updated"}
    assert renamed["config"] == doc.config
    assert renamed["key"] == doc.key
    assert renamed["ownership"] == "managed"
    assert renamed["revision"] != doc.revision
    for cmd in (rename, delete):
        assert await refusal(client, cmd) == "conflict"
    deleted = await ask(client, {**delete, "revision": renamed["revision"]})
    assert deleted["result"] == {
        "deleted": True,
        "loaded": True,
        "load_error": None,
    }
    assert doc.key not in hass.data["lovelace"].dashboards


async def test_guard_and_rollback(hass: HomeAssistant) -> None:
    """Check permissions after loading and restore a dashboard on failed removal."""
    assert await async_setup_component(hass, "lovelace", {})
    doc = await DASHBOARDS.async_create(
        hass, "dash-home", "Home", {"views": []}, check_access=Mock()
    )
    args = (hass, doc.key, doc.revision)
    denied = Mock(side_effect=Unauthorized)
    with pytest.raises(Unauthorized):
        await DASHBOARDS.async_rename(*args, "Updated", check_access=denied)
    with pytest.raises(Unauthorized):
        await DASHBOARDS.async_delete(*args, check_access=denied)
    with (
        patch.object(LovelaceStorage, "async_delete", side_effect=OSError),
        pytest.raises(ConfigStorageError),
    ):
        await DASHBOARDS.async_delete(*args, check_access=Mock())
    assert await DASHBOARDS.async_open(hass, doc.key) == doc

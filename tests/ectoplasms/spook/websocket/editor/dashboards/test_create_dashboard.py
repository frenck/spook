"""Private, create-only dashboard operations over the editor connection."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_DASHBOARD,
    ask,
    refusal,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

CREATE = {
    "type": "spook/editor/create_dashboard",
    "url_path": "dash-home",
    "title": "Hallway",
    "config": {"views": [{"cards": [{"type": "custom:light-card"}]}]},
}


async def test_create(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A new private dashboard opens with its revision and cannot be overwritten."""
    assert await async_setup_component(hass, "lovelace", {})
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert await refusal(other, CREATE) == "unauthorized"
    client = await hass_ws_client(hass)

    assert await refusal(client, CREATE) == "negotiation_required"
    checked = await ask(client, CHECK)
    assert "dashboard.create" in checked["result"]["capabilities"]
    for config in ({}, {"views": [{"value": 2**53}]}):
        assert await refusal(client, {**CREATE, "config": config}) == "invalid_config"
    with patch.object(LovelaceStorage, "async_save", side_effect=OSError):
        assert await refusal(client, CREATE) == "storage_error"
    created = (await ask(client, CREATE))["result"]
    assert created["ownership"] == "managed"
    assert created["key"] == "dash-home"
    assert created["config"] == CREATE["config"]
    dashboard = hass.data["lovelace"].dashboards["dash-home"]
    assert dashboard.config["require_admin"]
    assert not dashboard.config["show_in_sidebar"]
    duplicate = await ask(client, {**CREATE, "config": {"views": []}})
    assert duplicate["error"]["code"] == "conflict"
    opened = await ask(
        client, {"type": "spook/editor/open_dashboard", "url_path": "dash-home"}
    )
    assert opened["result"] == created


async def test_access_at_creation(hass: HomeAssistant) -> None:
    """Recheck the administrator after acquiring the dashboard lock."""
    assert await async_setup_component(hass, "lovelace", {})
    with pytest.raises(Unauthorized):
        await DASHBOARDS.async_create(
            hass,
            "dash-home",
            "Home",
            {"views": []},
            check_access=Mock(side_effect=Unauthorized),
        )
    assert "dash-home" not in hass.data["lovelace"].dashboards


@pytest.mark.parametrize(
    "config",
    [
        {"views": []},
        {"views": [{"title": "Home", "cards": []}]},
        {
            "title": "Original layout",
            "views": [
                {
                    "title": "Lights",
                    "path": "lights",
                    "cards": [{"type": "custom:test"}],
                },
                {"title": "Upstairs", "path": "upstairs", "cards": []},
            ],
        },
    ],
)
async def test_create_and_copy_dashboard(
    hass: HomeAssistant, client: MockHAClientWebSocket, config: dict[str, Any]
) -> None:
    """A title can be reused. Each URL owns a separate saved layout."""
    assert await async_setup_component(hass, "lovelace", {})
    source = (await ask(client, {**CREATE, "config": config}))["result"]
    copy = {
        **CREATE,
        "url_path": "dash-copy",
        "config": source["config"],
    }
    created = (await ask(client, copy))["result"]
    assert created["key"] == copy["url_path"]
    assert created["revision"] != source["revision"]
    assert created["config"] == config
    assert created["ownership"] == "managed"
    conflict = await ask(client, {**copy, "title": "Another title"})
    assert conflict["error"]["code"] == "conflict"
    for document in (source, created):
        path = document["key"]
        dashboard = hass.data["lovelace"].dashboards[path]
        assert dashboard.config["title"] == CREATE["title"]
        assert dashboard.config["url_path"] == path
        assert dashboard.config["require_admin"]
        assert not dashboard.config["show_in_sidebar"]
        # A fresh storage reader avoids returning the in-memory copy.
        fresh = LovelaceStorage(hass, dashboard.config)
        assert await fresh.async_load(force=False) == config
        opened = await ask(client, {**OPEN_DASHBOARD, "url_path": path})
        assert opened["result"] == document

"""Private, create-only dashboard operations over the editor connection."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS

from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_DASHBOARD,
    ask as ask_editor,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")

CREATE = {
    "type": "spook/editor/create_dashboard",
    "url_path": "dash-home",
    "title": "Hallway",
    "config": {"views": [{"cards": [{"type": "custom:light-card"}]}]},
}


async def test_create(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A new private dashboard opens with its revision and cannot be overwritten."""
    assert await async_setup_component(hass, "lovelace", {})
    await bare_spook(hass, monkeypatch)()
    other = await hass_ws_client(hass, hass_read_only_access_token)
    await other.send_json_auto_id(CREATE.copy())
    assert (await other.receive_json())["error"]["code"] == "unauthorized"
    client = await hass_ws_client(hass)

    async def ask(command: dict[str, Any]) -> dict[str, Any]:
        await client.send_json_auto_id(command.copy())
        return await client.receive_json()

    assert (await ask(CREATE))["error"]["code"] == "negotiation_required"
    checked = await ask(
        {
            "type": "spook/editor/compatibility",
            "version": "6.1.1",
            "protocol_min": 1,
            "protocol_max": 1,
        }
    )
    assert "dashboard.create" in checked["result"]["capabilities"]
    for config in ({}, {"views": [{"value": 2**53}]}):
        assert (await ask({**CREATE, "config": config}))["error"][
            "code"
        ] == "invalid_config"
    with patch.object(LovelaceStorage, "async_save", side_effect=OSError):
        assert (await ask(CREATE))["error"]["code"] == "storage_error"
    created = (await ask(CREATE))["result"]
    assert created["ownership"] == "managed"
    assert created["key"] == "dash-home"
    assert created["config"] == CREATE["config"]
    dashboard = hass.data["lovelace"].dashboards["dash-home"]
    assert dashboard.config["require_admin"]
    assert not dashboard.config["show_in_sidebar"]
    duplicate = await ask({**CREATE, "config": {"views": []}})
    assert duplicate["error"]["code"] == "conflict"
    opened = await ask({"type": "spook/editor/open_dashboard", "url_path": "dash-home"})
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
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
    config: dict[str, Any],
) -> None:
    """A title can be reused. Each URL owns a separate saved layout."""
    assert await async_setup_component(hass, "lovelace", {})
    await bare_spook(hass, monkeypatch)()
    client = await hass_ws_client(hass)
    await ask_editor(client, CHECK)
    source = (await ask_editor(client, {**CREATE, "config": config}))["result"]
    copy = {
        **CREATE,
        "url_path": "dash-copy",
        "config": source["config"],
    }
    created = (await ask_editor(client, copy))["result"]
    assert created["key"] == copy["url_path"]
    assert created["revision"] != source["revision"]
    assert created["config"] == config
    assert created["ownership"] == "managed"
    conflict = await ask_editor(client, {**copy, "title": "Another title"})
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
        opened = await ask_editor(client, {**OPEN_DASHBOARD, "url_path": path})
        assert opened["result"] == document

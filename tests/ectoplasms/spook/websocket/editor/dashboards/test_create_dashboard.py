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

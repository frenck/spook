"""Saved dashboard destinations on the editor connection."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant


@pytest.mark.usefixtures("editor_home")
async def test_dashboard_routes(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only paths and labels cross the wire, including after a view changes."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    request = {"type": "spook/editor/dashboard_routes"}
    for path in ("kitchen", "downstairs"):
        await dashboard.async_save(
            {
                "views": [
                    {
                        "title": "Kitchen",
                        "path": path,
                        "cards": [{"type": "custom:test", "payload": "private"}],
                    }
                ]
            }
        )
        assert (await ask(client, request))["result"] == [
            {"path": f"/dash-home/{path}", "title": "Kitchen"}
        ]

"""Saved dashboard destinations on the editor connection."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from tests.ectoplasms.spook.websocket.editor.requests import ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_dashboard_routes(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Only paths and labels cross the wire, including after a view changes."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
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

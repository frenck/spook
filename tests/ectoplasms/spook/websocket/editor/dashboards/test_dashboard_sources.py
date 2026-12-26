"""Dashboard source classification on the editor connection."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from tests.ectoplasms.spook.websocket.editor.requests import ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_dashboard_sources(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Return only the source category, even after a user takes control."""
    dashboard = LovelaceStorage(
        hass, {"id": "home", "url_path": "dash-home", "title": "Private"}
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    request = {"type": "spook/editor/dashboard_sources"}
    assert (await ask(client, request))["result"] == {"dash-home": "generated"}
    await dashboard.async_save({"strategy": {"type": "custom:private"}})
    assert (await ask(client, request))["result"] == {"dash-home": "strategy"}
    await dashboard.async_save({"views": [{"strategy": {"type": "private"}}]})
    assert (await ask(client, request))["result"] == {"dash-home": "stored"}

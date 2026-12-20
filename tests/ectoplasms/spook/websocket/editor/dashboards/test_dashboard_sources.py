"""Dashboard source classification on the editor connection."""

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
async def test_dashboard_sources(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Return only the source category, even after a user takes control."""
    dashboard = LovelaceStorage(
        hass, {"id": "home", "url_path": "dash-home", "title": "Private"}
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    request = {"type": "spook/editor/dashboard_sources"}
    assert (await ask(client, request))["result"] == {"dash-home": "generated"}
    await dashboard.async_save({"strategy": {"type": "custom:private"}})
    assert (await ask(client, request))["result"] == {"dash-home": "strategy"}
    await dashboard.async_save({"views": [{"strategy": {"type": "private"}}]})
    assert (await ask(client, request))["result"] == {"dash-home": "stored"}

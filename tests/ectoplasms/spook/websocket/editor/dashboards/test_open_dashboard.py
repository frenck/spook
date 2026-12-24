"""VS Code hears who made the version of a dashboard it opens."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.lovelace.dashboard import LovelaceStorage

from custom_components.spook.dashboards import lifecycle
from custom_components.spook.dashboards.tools import fingerprint
from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    OPEN_DASHBOARD,
    SAVE_DASHBOARD,
    ask,
)
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockHAClientWebSocket, MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.fixture
async def client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> MockHAClientWebSocket:
    """Connect VS Code to a home with the tools for agents."""
    await async_set_up_spook_tools(hass)
    connected = await hass_ws_client(hass)
    await ask(connected, CHECK)
    return connected


async def _open(client: MockHAClientWebSocket, request: dict[str, Any]) -> Any:
    """Open an item, the way VS Code does."""
    return (await ask(client, request))["result"]


async def test_a_dashboard(
    hass: HomeAssistant, client: MockHAClientWebSocket, hass_admin_user: MockUser
) -> None:
    """Test it goes the same for a dashboard, by an agent, the browser and VS Code."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    hass.config.components.add("lovelace")
    card = {"type": "markdown", "content": "Hello"}
    await dashboard.async_save({"views": [{"path": "one", "cards": [card]}]})
    first = await _open(client, OPEN_DASHBOARD)
    assert "written" not in first

    result = await async_call_tool(
        hass,
        "spook__delete_card",
        hass_admin_user,
        dashboard="dash-home",
        view="one",
        card="cards.0",
        expected_hash=fingerprint(card),
    )
    assert not result.error, result.data
    second = await _open(client, OPEN_DASHBOARD)
    assert second["written"] == {"by": "agent", "since": [first["revision"]]}

    await dashboard.async_save({"views": [{"path": "two"}]})
    third = await _open(client, OPEN_DASHBOARD)
    assert "written" not in third

    save = {
        **SAVE_DASHBOARD,
        "revision": third["revision"],
        "config": {"views": [{"path": "three"}]},
    }
    assert (await ask(client, save))["success"]
    fourth = await _open(client, OPEN_DASHBOARD)
    assert fourth["written"] == {"by": "vscode", "since": [third["revision"]]}


async def test_an_action_that_saves_a_dashboard(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Test an action can be anybody, so nobody is named."""
    dashboard = LovelaceStorage(hass, {"id": "home", "url_path": "dash-home"})
    hass.data["lovelace"] = SimpleNamespace(dashboards={"dash-home": dashboard})
    await dashboard.async_save({"views": []})
    await _open(client, OPEN_DASHBOARD)

    await lifecycle.async_save_config(hass, "dash-home", {"views": [{"path": "one"}]})
    assert "written" not in await _open(client, OPEN_DASHBOARD)

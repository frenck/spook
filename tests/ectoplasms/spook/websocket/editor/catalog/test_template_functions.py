"""Template function signatures."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, FUNCTIONS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_functions(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Ask the connected home for the functions it actually exposes."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    functions = (await ask(client, FUNCTIONS))["result"]
    now = next(
        item
        for item in functions
        if item["kind"] == "function" and item["name"] == "now"
    )
    assert now["parameters"] == []

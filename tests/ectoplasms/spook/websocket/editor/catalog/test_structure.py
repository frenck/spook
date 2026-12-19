"""YAML structure suggestions."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, STRUCTURE, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_structure(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Expose the supported YAML forms after negotiating an editor session."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    result = (await ask(client, STRUCTURE))["result"]
    assert "triggers" in result["automation"]
    assert "sequence" in result["script"]
    assert "then" in result["actions"]["if"]
    assert "queued" in result["modes"]

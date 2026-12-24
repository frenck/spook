"""A home with its configuration folder open to VS Code."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask
from tests.writing.config_folder_home import fill

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


@pytest.fixture(name="home")
def fixture_home(editor_home: ConfigEntry, tmp_path: Path) -> Path:
    """Return the configuration folder of a home that runs, with secrets in it."""
    _ = editor_home
    return fill(tmp_path)


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, home: Path
) -> MockHAClientWebSocket:
    """Return an administrator with VS Code connected."""
    _ = home
    client = await hass_ws_client(hass)
    assert (await ask(client, CHECK))["success"]
    return client

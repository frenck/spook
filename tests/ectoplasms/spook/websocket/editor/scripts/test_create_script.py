"""Script creation conflicts."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, CREATE_SCRIPT, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.mark.parametrize("alias", ["Hall", "Handmade", "turn_on"])
async def test_create_conflict(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, alias: str
) -> None:
    """Do not shadow another script, a package or a built-in service."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    command = {**CREATE_SCRIPT, "config": {"alias": alias, "sequence": []}}
    with patch.object(config_writing, "async_write") as write:
        assert (await ask(client, command))["error"]["code"] == "conflict"
    write.assert_not_called()

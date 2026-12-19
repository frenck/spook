"""Icon catalog and preview paths."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ICONS, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_icon_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only ask for named icons and tolerate unavailable drawings."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    with patch(
        "custom_components.spook.ectoplasms.spook.websocket.editor.icons.mdi_paths.read_mdi_paths",
        return_value={"lamp": "M0 0Z"},
    ) as read:
        result = await ask(client, {**ICONS, "names": ["lamp", "missing"]})
        assert result["result"] == {"lamp": "M0 0Z"}
        for names in ([], ["../lamp"], ["lamp"] * 65):
            assert not (await ask(client, {**ICONS, "names": names}))["success"]
        read.assert_called_once_with(["lamp", "missing"])


async def test_editor_icons(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Separate names from drawings and bound each drawing request."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    command = {"type": "spook/editor/icons"}
    hass.states.async_set("sensor.lamp", "on", {"icon": "custom:lamp"})
    result = await ask(client, command)
    assert result["result"]["custom:lamp"] == []
    assert "mdi:home-assistant" in result["result"]
    with patch(
        "custom_components.spook.icons.editor_icons.read_mdi_paths",
        return_value={"lamp": "M0 0Z"},
    ) as read:
        result = await ask(client, {**command, "names": ["mdi:lamp", "custom:lamp"]})
        assert result["result"] == {"mdi:lamp": {"path": "M0 0Z"}}
        for names in ([], ["lamp"], ["bad:../lamp"], ["mdi:lamp"] * 65):
            assert not (await ask(client, {**command, "names": names}))["success"]
        read.assert_called_once_with(["lamp"])

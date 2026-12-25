"""Revision-guarded icon edits for storage dashboards."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING
from unittest.mock import Mock

from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS

from tests.ectoplasms.spook.websocket.editor.requests import (
    DASHBOARD_ICON,
    ask,
    refusal,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_dashboard_icon(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Preserve the title, identity and custom cards through replacement and reset."""
    assert await async_setup_component(hass, "lovelace", {})
    config = {"views": [{"title": "Hall", "cards": [{"type": "custom:test"}]}]}
    original = await DASHBOARDS.async_create(
        hass, "dash-home", "Home", config, check_access=Mock()
    )
    dashboards = hass.data["lovelace"].dashboards
    before = dict(dashboards[original.key].config)
    request = {**DASHBOARD_ICON, "key": original.key, "revision": original.revision}
    for icon in ("", "mdi:", "mdi:lamp\n", 42):
        assert not (await ask(client, {**request, "icon": icon}))["success"]
    for icon in ("mdi:lamp", "spook:ghost", None):
        change = {**request, "icon": icon}
        result = await ask(client, change)
        latest = await DASHBOARDS.async_open(hass, original.key)
        assert result["result"] == {**asdict(latest), "ownership": "managed"}
        expected = {**before, "icon": icon} if icon else before
        assert dashboards[original.key].config == expected
        assert latest.config == config
        assert latest.revision != request["revision"]
        assert await refusal(client, change) == "conflict"
        request["revision"] = latest.revision
    assert await DASHBOARDS.async_open(hass, original.key) == original

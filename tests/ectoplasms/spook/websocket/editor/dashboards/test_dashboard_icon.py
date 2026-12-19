"""Revision-guarded icon edits for storage dashboards."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING
from unittest.mock import Mock

import pytest

from homeassistant.setup import async_setup_component

from custom_components.spook.dashboards.editor import DASHBOARDS

from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, DASHBOARD_ICON, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")


async def test_dashboard_icon(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Preserve the title, identity and custom cards through replacement and reset."""
    assert await async_setup_component(hass, "lovelace", {})
    await bare_spook(hass, monkeypatch)()
    config = {"views": [{"title": "Hall", "cards": [{"type": "custom:test"}]}]}
    original = await DASHBOARDS.async_create(
        hass, "dash-home", "Home", config, check_access=Mock()
    )
    dashboards = hass.data["lovelace"].dashboards
    before = dict(dashboards[original.key].config)
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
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
        assert (await ask(client, change))["error"]["code"] == "conflict"
        request["revision"] = latest.revision
    assert await DASHBOARDS.async_open(hass, original.key) == original

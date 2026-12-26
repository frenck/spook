"""Custom icons cross connections only for the same administrator."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.icons import editor_bridge
from custom_components.spook.icons.editor_bridge import async_browser_icons

from tests.bare_spook_helpers import bare_spook
from tests.base.websocket_helpers import next_event, subscribe_to_events

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockConfigEntry, MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

SUBSCRIBE = "spook/editor/icon_provider"
REPLY = "spook/editor/icon_response"


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> MockConfigEntry:
    """Load Spook for its websocket commands."""
    _ = skip_dependency_setup
    return await bare_spook(hass, monkeypatch)()


async def test_icon_requests(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_admin_user: MockUser,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A second tab cannot answer the first tab's request or replace built-ins."""
    _ = spook_entry
    user = hass_admin_user.id
    assert await async_browser_icons(hass, user, None) == {}
    first = await hass_ws_client(hass)
    await subscribe_to_events(first, SUBSCRIBE)
    tab = await hass_ws_client(hass)
    subscription = await subscribe_to_events(tab, SUBSCRIBE)
    assert await async_browser_icons(hass, "different-user", None) == {}
    assert await async_browser_icons(hass, user, ["mdi:home", "spook:ghost"]) == {}

    waiting = hass.async_create_task(
        async_browser_icons(hass, user, None), eager_start=True
    )
    event = await next_event(tab, subscription)
    assert event["names"] is None
    reply = {"type": REPLY, "request_id": event["request_id"]}
    await first.send_json_auto_id({**reply, "icons": {"wrong:tab": []}})
    assert (await first.receive_json())["success"]
    assert not waiting.done()
    await tab.send_json_auto_id(
        {
            **reply,
            "icons": {
                "phu:lamp": ["desk", 1, "x" * 100],
                "mdi:home": [],
                "my:lamp": [],
                "spook:ghost": [],
                "hass:lamp": [],
                "bad key": [],
                "abc:bad": "wrong",
            },
        }
    )
    assert (await tab.receive_json())["success"]
    assert await waiting == {"phu:lamp": ["desk"]}

    waiting = hass.async_create_task(
        async_browser_icons(hass, user, ["phu:lamp", "phu:bad", "phu:box", "my:lamp"]),
        eager_start=True,
    )
    event = await next_event(tab, subscription)
    assert event["names"] == ["phu:lamp", "phu:bad", "phu:box"]
    drawing = {
        "path": "M0 0L2 2Z",
        "secondaryPath": "M1 1L4 4Z",
        "viewBox": "0 0 32 32",
    }
    await tab.send_json_auto_id(
        {
            "type": REPLY,
            "request_id": event["request_id"],
            "icons": {
                "phu:lamp": drawing,
                "phu:extra": drawing,
                "phu:bad": {"path": "<script/>"},
                "phu:box": {**drawing, "viewBox": "0 0 0 1"},
            },
        }
    )
    assert (await tab.receive_json())["success"]
    assert await waiting == {"phu:lamp": drawing}


async def test_timeout_and_unload(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_admin_user: MockUser,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unavailable dashboard never prevents use of the editor."""
    tab = await hass_ws_client(hass)
    subscription = await subscribe_to_events(tab, SUBSCRIBE)
    user = hass_admin_user.id
    with monkeypatch.context() as patch:
        patch.setattr(editor_bridge, "_TIMEOUT", 0)
        assert await async_browser_icons(hass, user, None) == {}
    late = await next_event(tab, subscription)
    await tab.send_json_auto_id(
        {"type": REPLY, "request_id": late["request_id"], "icons": {}}
    )
    assert (await tab.receive_json())["success"]
    waiting = hass.async_create_task(
        async_browser_icons(hass, user, None), eager_start=True
    )
    await next_event(tab, subscription)
    assert await hass.config_entries.async_unload(spook_entry.entry_id)
    assert await next_event(tab, subscription) == {"not_loaded": True}
    assert await waiting == {}
    assert await async_browser_icons(hass, user, None) == {}


async def test_admin_only(
    hass: HomeAssistant,
    spook_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Both provider commands require admin access."""
    _ = spook_entry
    tab = await hass_ws_client(hass, hass_read_only_access_token)
    for msg in [
        {"type": SUBSCRIBE},
        {"type": REPLY, "request_id": "a" * 32, "icons": {}},
    ]:
        await tab.send_json_auto_id(msg)
        assert (await tab.receive_json())["error"]["code"] == "unauthorized"

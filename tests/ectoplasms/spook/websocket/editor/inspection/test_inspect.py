"""Only a paired administrator's browser and editor exchange selections."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

EDITOR = {"type": "spook/editor/inspect", "side": "editor", "session": "f" * 32}
BROWSER = {**EDITOR, "side": "browser"}
POINT = {**EDITOR, "type": "spook/editor/point", "path": ["actions", 0]}


@pytest.fixture(name="entry", autouse=True)
async def fixture_entry(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook for its websocket commands."""
    _ = skip_dependency_setup
    return await bare_spook(hass, monkeypatch)()


async def _ask(
    client: MockHAClientWebSocket, command: dict[str, Any]
) -> dict[str, Any]:
    await client.send_json_auto_id(command.copy())
    return await client.receive_json()


async def _negotiate(client: MockHAClientWebSocket) -> None:
    result = await _ask(
        client,
        {
            "type": "spook/editor/compatibility",
            "version": "6.1.1",
            "protocol_min": 1,
            "protocol_max": 1,
        },
    )
    assert "editor.inspect" in result["result"]["capabilities"]


async def test_round_trip(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entry: ConfigEntry
) -> None:
    """Replay only the latest editor selection and clear it on unsubscribe."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    sub = await _ask(editor, EDITOR)
    assert sub["success"]
    assert (await _ask(editor, {**POINT, "path": ["triggers", 1]}))["success"]
    assert (await _ask(editor, POINT))["success"]
    tab = await _ask(browser, BROWSER)
    assert tab["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    assert (await _ask(browser, {**POINT, "side": "browser", "path": ["actions", 2]}))[
        "success"
    ]
    assert (await editor.receive_json())["event"] == {"path": ["actions", 2]}
    assert (
        await _ask(editor, {"type": "unsubscribe_events", "subscription": sub["id"]})
    )["success"]
    assert (await browser.receive_json())["event"] == {"closed": True}
    assert (await _ask(browser, BROWSER))["error"]["code"] == "not_subscribed"
    assert (await _ask(editor, POINT))["error"]["code"] == "not_subscribed"
    assert (await _ask(editor, EDITOR))["success"]
    assert (await _ask(browser, BROWSER))["success"]
    assert await hass.config_entries.async_unload(entry.entry_id)
    for client in (editor, browser):
        assert (await client.receive_json())["event"] == {"not_loaded": True}


async def test_scope(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Reject impersonation and isolate sessions even with the same identifier."""
    denied = await hass_ws_client(hass, hass_read_only_access_token)
    for command in (BROWSER, POINT):
        assert (await _ask(denied, command))["error"]["code"] == "unauthorized"
    editor = await hass_ws_client(hass)
    assert (await _ask(editor, EDITOR))["error"]["code"] == "negotiation_required"
    await _negotiate(editor)
    assert (await _ask(editor, EDITOR))["success"]
    assert (await _ask(editor, POINT))["success"]
    browser = await hass_ws_client(hass)
    assert (await _ask(browser, BROWSER))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    other = await hass_ws_client(hass)
    assert (await _ask(other, BROWSER))["error"]["code"] == "already_subscribed"
    assert (await _ask(other, {**POINT, "side": "browser"}))["error"][
        "code"
    ] == "not_subscribed"
    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.org")
    isolated = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    assert (await _ask(isolated, BROWSER))["error"]["code"] == "not_subscribed"
    assert (await _ask(isolated, {**POINT, "side": "browser"}))["error"][
        "code"
    ] == "not_subscribed"
    assert (await _ask(editor, POINT))["success"]


async def test_validation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Reject paths containing anything except short names and array indexes."""
    client = await hass_ws_client(hass)
    for path in ([True], [-1], [""], ["a" * 257], [{}], [0] * 65, "actions"):
        assert (await _ask(client, {**POINT, "path": path}))["error"][
            "code"
        ] == "invalid_format"
    for fields in ({"side": "unknown"}, {"session": "a" * 32 + "\n"}):
        assert (await _ask(client, {**EDITOR, **fields}))["error"][
            "code"
        ] == "invalid_format"


async def test_card_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A preview tab signals its presence and only receives new cards."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    preview = {**BROWSER, "preview": True}
    request = {
        "type": "spook/editor/preview_card",
        "session": EDITOR["session"],
        "card": {"type": "tile", "entity": "light.desk"},
    }
    assert (await _ask(editor, request))["error"]["code"] == "negotiation_required"
    await _negotiate(editor)
    assert (await _ask(editor, {**EDITOR, "preview": True}))["success"]
    assert (await _ask(editor, request))["error"]["code"] == "not_subscribed"
    assert (await _ask(browser, BROWSER))["error"]["code"] == "not_subscribed"
    tab = await _ask(browser, preview)
    assert tab["success"]
    assert (await editor.receive_json())["event"] == {"ready": True}
    assert (await _ask(editor, {**POINT, "reveal": True}))["error"][
        "code"
    ] == "not_subscribed"
    await _negotiate(browser)
    assert (await _ask(browser, request))["error"]["code"] == "not_subscribed"
    other = await hass_ws_client(hass)
    await _negotiate(other)
    assert (await _ask(other, request))["error"]["code"] == "not_subscribed"
    assert (await _ask(editor, {**request, "card": []}))["error"][
        "code"
    ] == "invalid_format"
    large = {**request, "card": {"title": "🌙" * 16384}}
    assert (await _ask(editor, large))["error"]["code"] == "too_large"
    assert (await _ask(editor, request))["success"]
    assert (await browser.receive_json())["event"] == {"card": request["card"]}
    assert (
        await _ask(browser, {"type": "unsubscribe_events", "subscription": tab["id"]})
    )["success"]
    assert (await editor.receive_json())["event"] == {"ready": False}
    assert (await _ask(editor, request))["error"]["code"] == "not_subscribed"
    assert (await _ask(browser, preview))["success"]
    assert (await editor.receive_json())["event"] == {"ready": True}
    assert (await _ask(editor, {**request, "card": None}))["success"]
    assert (await browser.receive_json())["event"] == {"card": None}


async def test_inspection_without_preview(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An ordinary inspection never relays a draft or sends ready events."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    assert (await _ask(editor, EDITOR))["success"]
    assert (await _ask(browser, {**BROWSER, "preview": True}))["error"][
        "code"
    ] == "not_subscribed"
    assert (await _ask(browser, BROWSER))["success"]
    request = {
        "type": "spook/editor/preview_card",
        "session": EDITOR["session"],
        "card": {},
    }
    assert (await _ask(editor, request))["error"]["code"] == "not_subscribed"


async def test_reveal(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Only an editor can ask its current inspection browser to scroll once."""
    editor = await hass_ws_client(hass)
    browser = await hass_ws_client(hass)
    await _negotiate(editor)
    assert (await _ask(editor, EDITOR))["success"]
    reveal = {**POINT, "reveal": True}
    assert (await _ask(editor, reveal))["error"]["code"] == "not_subscribed"
    tab = await _ask(browser, BROWSER)
    assert tab["success"]
    assert (await _ask(browser, {**reveal, "side": "browser"}))["error"][
        "code"
    ] == "not_subscribed"
    assert (await _ask(editor, {**POINT, "reveal": 1}))["error"][
        "code"
    ] == "invalid_format"
    assert (await _ask(editor, reveal))["success"]
    assert (await browser.receive_json())["event"] == {
        "path": POINT["path"],
        "reveal": True,
    }
    assert (
        await _ask(browser, {"type": "unsubscribe_events", "subscription": tab["id"]})
    )["success"]
    assert (await _ask(browser, BROWSER))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}
    assert (await _ask(editor, {**POINT, "reveal": False}))["success"]
    assert (await browser.receive_json())["event"] == {"path": POINT["path"]}

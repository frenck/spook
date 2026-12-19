"""Route a saved document ticket to one web editor of the issuing admin."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN

from custom_components.spook.ectoplasms.spook.editor import handoff, web_handoff

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

LISTEN = {"type": "spook/editor/web_listen"}
HANDOFF = {"type": "spook/editor/handoff", "kind": "automation", "key": "hall"}


async def _listen(editor: MockHAClientWebSocket) -> tuple[int, str]:
    """Negotiate and receive the opaque address of this subscription."""
    assert (await ask(editor, CHECK))["success"]
    sub = await ask(editor, LISTEN)
    assert sub["success"]
    event = await editor.receive_json()
    session = event["event"]["session"]
    assert re.fullmatch("[a-f0-9]{12}", session)
    assert event == {"type": "event", "id": sub["id"], "event": {"session": session}}
    return sub["id"], session


async def _issue(browser: MockHAClientWebSocket, *sessions: str) -> str:
    """Check that the browser sees exactly its own active destinations."""
    response = await ask(browser, HANDOFF)
    assert response["success"]
    result = response["result"]
    assert re.fullmatch("[a-f0-9]{48}", result["ticket"])
    if sessions:
        assert result.keys() == {"ticket", "sessions"}
        assert sorted(result["sessions"]) == sorted(sessions)
    else:
        assert result.keys() == {"ticket"}
    return result["ticket"]


def _send(ticket: str, session: str) -> dict[str, str]:
    return {"type": "spook/editor/web_send", "ticket": ticket, "session": session}


async def test_selected_session(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Send once to the selected window and leave redemption to the editor."""
    browser = await hass_ws_client(hass)
    first = await hass_ws_client(hass)
    second = await hass_ws_client(hass)
    _, left = await _listen(first)
    subscription, right = await _listen(second)
    assert left != right
    ticket = await _issue(browser, left, right)
    assert (await ask(browser, _send(ticket, right)))["success"]
    assert await second.receive_json() == {
        "type": "event",
        "id": subscription,
        "event": {"ticket": ticket},
    }
    for session in (left, right):
        assert (await ask(browser, _send(ticket, session)))["error"][
            "code"
        ] == "not_found"
    # A broadcast or replay would be queued ahead of these responses.
    assert (await ask(first, {"type": "ping"}))["type"] == "pong"
    redeem = {"type": "spook/editor/redeem", "ticket": ticket}
    assert (await ask(second, redeem))["result"] == {
        "kind": "automation",
        "key": "hall",
        "id": "automation.hallway",
    }
    assert (await ask(second, redeem))["error"]["code"] == "not_found"


async def test_access(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Only negotiated admins listen and only the owner can route a ticket."""
    browser = await hass_ws_client(hass)
    assert (await ask(browser, LISTEN))["error"]["code"] == "negotiation_required"
    editor = await hass_ws_client(hass)
    _, own = await _listen(editor)
    user = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    token = await hass.auth.async_create_refresh_token(user, "https://example.com/app")
    other = await hass_ws_client(hass, hass.auth.async_create_access_token(token))
    _, foreign = await _listen(other)
    ticket = await _issue(browser, own)
    await _issue(other, foreign)
    reader = await hass_ws_client(hass, hass_read_only_access_token)
    for command in (LISTEN, _send(ticket, own)):
        assert (await ask(reader, command))["error"]["code"] == "unauthorized"
    for client, session in ((other, own), (other, foreign), (browser, foreign)):
        assert (await ask(client, _send(ticket, session)))["error"][
            "code"
        ] == "not_found"
    assert (await ask(browser, _send(ticket, own)))["success"]
    assert (await editor.receive_json())["event"] == {"ticket": ticket}
    assert (await ask(other, {"type": "ping"}))["type"] == "pong"


async def test_unsubscribe(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A closed session disappears and a failed send leaves the ticket usable."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    sub, session = await _listen(editor)
    ticket = await _issue(browser, session)
    assert (await ask(editor, {"type": "unsubscribe_events", "subscription": sub}))[
        "success"
    ]
    await _issue(browser)
    assert (await ask(browser, _send(ticket, session)))["error"]["code"] == "not_found"
    assert (await ask(editor, {"type": "spook/editor/redeem", "ticket": ticket}))[
        "success"
    ]


async def test_stale_ticket(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Neither redeemed nor expired tickets reach the selected window."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    _, session = await _listen(editor)
    redeemed = await _issue(browser, session)
    assert (await ask(editor, {"type": "spook/editor/redeem", "ticket": redeemed}))[
        "success"
    ]
    with patch.object(handoff, "monotonic") as clock:
        clock.return_value = 100
        expired = await _issue(browser, session)
        clock.return_value = 160
        for ticket in (redeemed, expired):
            assert (await ask(browser, _send(ticket, session)))["error"][
                "code"
            ] == "not_found"
    assert (await ask(editor, {"type": "ping"}))["type"] == "pong"


async def test_unload(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """An editor learns that its subscription ended when Spook unloads."""
    editor = await hass_ws_client(hass)
    sub, _ = await _listen(editor)
    assert await hass.config_entries.async_unload(editor_home.entry_id)
    assert await editor.receive_json() == {
        "type": "event",
        "id": sub,
        "event": {"not_loaded": True},
    }


async def test_invalid_addresses(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Require the exact wire format of both identifiers."""
    browser = await hass_ws_client(hass)
    for ticket, session in (
        ("a" * 47, "b" * 12),
        ("a" * 48, "b" * 13),
        ("A" * 48, "b" * 12),
        ("a" * 48, "B" * 12),
    ):
        response = await ask(browser, _send(ticket, session))
        assert response["error"]["code"] == "invalid_format"


async def test_renegotiate(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A new negotiation releases the old listener slot and retires its address."""
    browser = await hass_ws_client(hass)
    editor = await hass_ws_client(hass)
    with patch.object(web_handoff, "_LIMIT", 1):
        _, old = await _listen(editor)
        ticket = await _issue(browser, old)
        assert (await ask(editor, LISTEN))["error"]["code"] == "limit_exceeded"
        _, new = await _listen(editor)
    assert (await ask(browser, _send(ticket, old)))["error"]["code"] == "not_found"
    assert (await ask(browser, _send(ticket, new)))["success"]
    assert (await editor.receive_json())["event"] == {"ticket": ticket}

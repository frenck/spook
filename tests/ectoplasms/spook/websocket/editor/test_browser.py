"""Integrated browser sign-in over the editor and HTTP APIs."""

from __future__ import annotations

import hashlib
from http import HTTPStatus
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.auth.models import Credentials
from custom_components.spook.const import DOMAIN
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import ClientSessionGenerator, WebSocketGenerator

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


# pylint: disable-next=too-many-locals
async def test_browser(
    hass: HomeAssistant,
    hass_admin_user: User,
    hass_admin_credential: Credentials,
    hass_ws_client: WebSocketGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """Check a real exchange, replay, origin isolation and linked revocation."""
    parent = await hass.auth.async_create_refresh_token(
        hass_admin_user, "http://127.0.0.1:12345/", credential=hass_admin_credential
    )
    ws = await hass_ws_client(hass, hass.auth.async_create_access_token(parent))
    await ask(ws, CHECK)
    proof = "a" * 64
    origin = "https://home.example"
    prepare = {
        "type": "spook/editor/browser",
        "digest": hashlib.sha256(proof.encode()).hexdigest(),
        "origin": origin,
    }
    assert (await ask(ws, prepare))["result"] is True
    client = await hass_client_no_auth()
    path = "/api/spook/editor/browser"
    page = await client.get(path)
    assert page.status == HTTPStatus.OK
    assert page.headers["Cache-Control"] == "no-store"
    headers = {"Origin": origin, "X-Spook-Browser": proof}
    wrong = {**headers, "Origin": "https://elsewhere.example"}
    assert (await client.post(path, headers=wrong)).status == HTTPStatus.FORBIDDEN
    with patch(
        "custom_components.spook.frontend.browser_session.monotonic",
        return_value=float("inf"),
    ):
        assert (await client.post(path, headers=headers)).status == HTTPStatus.FORBIDDEN
    assert (await ask(ws, prepare))["result"] is True
    response = await client.post(path, headers=headers)
    assert response.status == HTTPStatus.OK
    result = await response.json()
    assert result["refresh_token"] != parent.token
    child = hass.auth.async_validate_access_token(result["access_token"])
    assert child
    assert child.user is parent.user
    assert (await client.post(path, headers=headers)).status == HTTPStatus.FORBIDDEN
    assert (await ask(ws, prepare))["result"] is True
    existing = {
        **headers,
        "X-Spook-Session": hashlib.sha256(child.token.encode()).hexdigest(),
    }
    reused = await client.post(path, headers=existing)
    assert reused.status == HTTPStatus.NO_CONTENT
    assert hass.auth.async_get_refresh_token(child.id) is child
    assert (await client.post(path, headers=existing)).status == HTTPStatus.FORBIDDEN
    hass.auth.async_remove_refresh_token(child)
    assert hass.auth.async_get_refresh_token(parent.id) is parent
    assert (await ask(ws, prepare))["result"] is True
    result = await (await client.post(path, headers=headers)).json()
    child = hass.auth.async_validate_access_token(result["access_token"])
    assert child
    await ws.close()
    hass.auth.async_remove_refresh_token(parent)
    assert hass.auth.async_get_refresh_token(child.id) is None


async def test_unload_ends_sessions_of_later_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """An administrator added after Spook loaded is signed out with it too."""
    user = await hass.auth.async_create_user("Later", group_ids=[GROUP_ID_ADMIN])
    credential = Credentials(
        auth_provider_type="homeassistant", auth_provider_id=None, data={}, is_new=False
    )
    await hass.auth.async_link_user(user, credential)
    parent = await hass.auth.async_create_refresh_token(
        user, "http://127.0.0.1:12345/", credential=credential
    )
    ws = await hass_ws_client(hass, hass.auth.async_create_access_token(parent))
    await ask(ws, CHECK)
    proof = "b" * 64
    origin = "https://home.example"
    prepare = {
        "type": "spook/editor/browser",
        "digest": hashlib.sha256(proof.encode()).hexdigest(),
        "origin": origin,
    }
    assert (await ask(ws, prepare))["result"] is True

    client = await hass_client_no_auth()
    response = await client.post(
        "/api/spook/editor/browser",
        headers={"Origin": origin, "X-Spook-Browser": proof},
    )
    child = hass.auth.async_validate_access_token(
        (await response.json())["access_token"]
    )
    assert child

    entry = hass.config_entries.async_entries(DOMAIN)[0]
    assert await hass.config_entries.async_unload(entry.entry_id)

    assert hass.auth.async_get_refresh_token(child.id) is None
    assert hass.auth.async_get_refresh_token(parent.id) is parent

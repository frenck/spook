"""Tests for the spook.signed_in trigger.

Home Assistant fires no event when somebody signs in, so the trigger looks
for new sessions each time a browser or an app connects. These sign in the
way a browser does, over HTTP: a login flow, a code, tokens, a websocket.
And they pin what of Home Assistant that leans on: a login makes a new
session, a refresh does not, and a websocket that connects says so.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from http import HTTPStatus
from typing import TYPE_CHECKING, Any

from homeassistant import auth
from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
)
from homeassistant.components.websocket_api.const import SIGNAL_WEBSOCKET_CONNECTED
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import ensure_auth_manager_loaded

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration when it goes looking for the trigger platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from aiohttp import ClientWebSocketResponse
    from pytest_homeassistant.test_util.aiohttp import AiohttpClientMocker
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

CLIENT_ID = "https://example.com/app"
REDIRECT_URI = "https://example.com/app/callback"


@pytest.fixture
async def client(
    hass: HomeAssistant,
    aiohttp_client: ClientSessionGenerator,
    socket_enabled: None,  # noqa: ARG001  # pylint: disable=unused-argument
) -> AiohttpClientMocker:
    """Return a client for a Home Assistant with two people to sign in."""
    hass.auth = await auth.auth_manager_from_config(
        hass,
        [
            {
                "type": "insecure_example",
                "users": [
                    {"username": "anna", "password": "boo", "name": "Anna"},
                    {"username": "bert", "password": "boo", "name": "Bert"},
                ],
            }
        ],
        [],
    )
    ensure_auth_manager_loaded(hass.auth)
    assert await async_setup_component(hass, "auth", {})
    assert await async_setup_component(hass, "websocket_api", {})
    return await aiohttp_client(hass.http.app)


async def _sign_in(client: Any, username: str) -> dict[str, Any]:
    """Sign in the way a browser does, and return the tokens it gets."""
    response = await client.post(
        "/auth/login_flow",
        json={
            "client_id": CLIENT_ID,
            "handler": ["insecure_example", None],
            "redirect_uri": REDIRECT_URI,
        },
    )
    step = await response.json()

    response = await client.post(
        f"/auth/login_flow/{step['flow_id']}",
        json={"client_id": CLIENT_ID, "username": username, "password": "boo"},
    )
    step = await response.json()

    response = await client.post(
        "/auth/token",
        data={
            "client_id": CLIENT_ID,
            "grant_type": "authorization_code",
            "code": step["result"],
        },
    )
    assert response.status == HTTPStatus.OK
    return await response.json()


async def _refresh(client: Any, tokens: dict[str, Any]) -> str:
    """Get a fresh access token, the way an open browser does every half hour."""
    response = await client.post(
        "/auth/token",
        data={
            "client_id": CLIENT_ID,
            "grant_type": "refresh_token",
            "refresh_token": tokens["refresh_token"],
        },
    )
    assert response.status == HTTPStatus.OK
    return (await response.json())["access_token"]


async def _connect(
    hass: HomeAssistant, client: Any, access_token: str
) -> ClientWebSocketResponse:
    """Open the websocket a browser opens to show the house."""
    websocket = await client.ws_connect("/api/websocket")
    assert (await websocket.receive_json())["type"] == "auth_required"
    await websocket.send_json({"type": "auth", "access_token": access_token})
    assert (await websocket.receive_json())["type"] == "auth_ok"
    await hass.async_block_till_done()
    return websocket


def _user_of(hass: HomeAssistant, tokens: dict[str, Any]) -> User:
    """Return the user a sign-in was for."""
    token = hass.auth.async_get_refresh_token_by_token(tokens["refresh_token"])
    assert token is not None
    return token.user


def _sessions(user: User) -> set[str]:
    """Return the IDs of a user's sessions."""
    return {
        token.id
        for token in user.refresh_tokens.values()
        if token.token_type == TOKEN_TYPE_NORMAL
    }


async def _automation(hass: HomeAssistant, options: dict | None = None) -> list[dict]:
    """Set up an automation on the trigger and record every run."""
    ran: list[dict] = []

    async def _mark(call) -> None:  # noqa: ANN001
        ran.append(dict(call.data))

    hass.services.async_register("test", "mark", _mark)

    trigger: dict[str, Any] = {"trigger": "spook.signed_in"}
    if options:
        trigger["options"] = options

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "signed in",
                    "triggers": [trigger],
                    "actions": [
                        {
                            "action": "test.mark",
                            "data": {
                                key: f"{{{{ trigger.{key} }}}}"
                                for key in (
                                    "user_id",
                                    "name",
                                    "person",
                                    "session_id",
                                    "client_id",
                                    "address",
                                    "signed_in_at",
                                )
                            },
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    return ran


async def test_home_assistant_makes_a_session_on_sign_in_only(
    hass: HomeAssistant, client: Any
) -> None:
    """Test a login makes a new session, and a refresh keeps the one there is.

    What the trigger leans on: a new session is somebody signing in, and an
    open browser asking for a fresh access token is not.
    """
    tokens = await _sign_in(client, "anna")
    anna = _user_of(hass, tokens)
    assert len(_sessions(anna)) == 1

    await _refresh(client, tokens)
    assert len(_sessions(anna)) == 1

    first = _sessions(anna)
    await _sign_in(client, "anna")
    assert len(_sessions(anna) - first) == 1


async def test_home_assistant_says_when_a_websocket_connects(
    hass: HomeAssistant, client: Any
) -> None:
    """Test the signal the trigger listens to comes once a websocket signs in."""
    connected: list[bool] = []
    async_dispatcher_connect(
        hass, SIGNAL_WEBSOCKET_CONNECTED, lambda: connected.append(True)
    )
    tokens = await _sign_in(client, "anna")
    assert not connected

    websocket = await _connect(hass, client, tokens["access_token"])

    assert connected == [True]
    await websocket.close()


async def test_fires_when_somebody_signs_in(hass: HomeAssistant, client: Any) -> None:
    """Test a new session fires, with who, where from, and which session."""
    ran = await _automation(hass)

    tokens = await _sign_in(client, "anna")
    websocket = await _connect(hass, client, tokens["access_token"])

    session = hass.auth.async_get_refresh_token_by_token(tokens["refresh_token"])
    assert session is not None
    assert ran == [
        {
            "user_id": session.user.id,
            "name": "Anna",
            "person": None,
            "session_id": session.id,
            "client_id": CLIENT_ID,
            "address": "127.0.0.1",
            "signed_in_at": session.created_at.isoformat(),
        }
    ]
    await websocket.close()


async def test_coming_back_does_not_count(hass: HomeAssistant, client: Any) -> None:
    """Test a reconnect, and one with a refreshed access token, do not fire."""
    ran = await _automation(hass)
    tokens = await _sign_in(client, "anna")
    websocket = await _connect(hass, client, tokens["access_token"])
    assert len(ran) == 1
    await websocket.close()

    websocket = await _connect(hass, client, tokens["access_token"])
    await websocket.close()
    websocket = await _connect(hass, client, await _refresh(client, tokens))
    await websocket.close()

    assert len(ran) == 1


async def test_sessions_from_before_are_no_news(
    hass: HomeAssistant, client: Any
) -> None:
    """Test a session made before the automation started does not fire.

    After a restart, every session there is would otherwise be reported again.
    """
    tokens = await _sign_in(client, "anna")
    ran = await _automation(hass)

    websocket = await _connect(hass, client, tokens["access_token"])

    assert ran == []
    await websocket.close()


async def test_a_long_lived_access_token_is_nobody_signing_in(
    hass: HomeAssistant, client: Any
) -> None:
    """Test a new long-lived access token does not fire."""
    tokens = await _sign_in(client, "anna")
    ran = await _automation(hass)

    await hass.auth.async_create_refresh_token(
        _user_of(hass, tokens),
        client_name="Heating",
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )
    websocket = await _connect(hass, client, tokens["access_token"])

    assert ran == []
    await websocket.close()


async def test_only_the_people_named(hass: HomeAssistant, client: Any) -> None:
    """Test a person narrows it down to their own sign-ins."""
    anna = _user_of(hass, await _sign_in(client, "anna"))
    _user_of(hass, await _sign_in(client, "bert"))
    assert await async_setup_component(
        hass,
        "person",
        {"person": [{"id": "anna", "name": "Anna", "user_id": anna.id}]},
    )
    ran = await _automation(hass, {"person": "person.anna"})

    for username in ("bert", "anna"):
        tokens = await _sign_in(client, username)
        websocket = await _connect(hass, client, tokens["access_token"])
        await websocket.close()

    assert [(run["name"], run["person"]) for run in ran] == [("Anna", "person.anna")]


async def test_an_empty_list_of_people_is_anybody(
    hass: HomeAssistant, client: Any
) -> None:
    """Test an empty person list is no filter, the same as leaving it out."""
    _user_of(hass, await _sign_in(client, "anna"))
    ran = await _automation(hass, {"person": []})

    tokens = await _sign_in(client, "anna")
    websocket = await _connect(hass, client, tokens["access_token"])
    await websocket.close()

    assert [run["name"] for run in ran] == ["Anna"]

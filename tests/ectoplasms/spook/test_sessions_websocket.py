"""Tests for spook/sessions/list and spook/sessions/remove.

Who is signed in, from where, for an administrator: every user's sessions
and long-lived access tokens, and a way to remove one. The token itself
signs somebody in, so these pin that it never leaves Home Assistant, and
that what Home Assistant runs on itself stays out of reach.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from typing import TYPE_CHECKING, Any

from aiohttp import WSMsgType
import pytest

from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
    TOKEN_TYPE_SYSTEM,
)
from homeassistant.components.websocket_api import ERR_NOT_ALLOWED, ERR_NOT_FOUND

from custom_components.spook.ectoplasms.spook.sessions import ERR_CURRENT_SESSION

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant

LIST = "spook/sessions/list"
REMOVE = "spook/sessions/remove"

# How long after making them the phone was used. Within the half hour an
# access token lasts, so the administrator's own stays good.
USED_AFTER = timedelta(minutes=5)


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


async def _ask(
    client: MockHAClientWebSocket, message: dict[str, Any]
) -> dict[str, Any]:
    """Send one message, and return Home Assistant's answer to it."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _user_with_tokens(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> tuple[User, RefreshToken, RefreshToken]:
    """Return a user signed in on a phone, with a token for the heating."""
    user = await hass.auth.async_create_user("Wanda Ghost")
    phone = await hass.auth.async_create_refresh_token(
        user, "https://home-assistant.io/android"
    )
    heating = await hass.auth.async_create_refresh_token(
        user,
        client_name="Heating",
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )

    # The phone asked for an access token a little later, from home.
    freezer.tick(USED_AFTER)
    hass.auth.async_create_access_token(phone, "192.168.1.23")
    return user, phone, heating


def _user_in(answer: dict[str, Any], user_id: str) -> dict[str, Any] | None:
    """Return one user of an answer, if it has them."""
    return next((user for user in answer["users"] if user["id"] == user_id), None)


async def test_only_an_administrator_may_ask(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights is refused, both listing and removing.

    Who is signed in from where is not for everybody to see, let alone to
    sign others out.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    for message in ({"type": LIST}, {"type": REMOVE, "token_id": "anything"}):
        response = await _ask(client, message)
        assert not response["success"]
        assert response["error"]["code"] == "unauthorized"


async def test_lists_sessions_and_tokens_without_the_tokens(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    set_up_spook: Any,
) -> None:
    """Test a user's session and token, as the profile page has them.

    Most recent first, and nothing in the answer that signs anybody in.
    """
    await set_up_spook()
    user, phone, heating = await _user_with_tokens(hass, freezer)
    made_at = phone.created_at
    # A session expires after a while unused. The heating's token does not.
    assert phone.expire_at is not None
    phone_expires_at = datetime.fromtimestamp(phone.expire_at, UTC)
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": LIST})

    assert response["success"], response
    assert _user_in(response["result"], user.id) == {
        "id": user.id,
        "name": "Wanda Ghost",
        "is_owner": False,
        "is_admin": False,
        "is_active": True,
        "local_only": False,
        "tokens": [
            {
                "id": phone.id,
                "type": TOKEN_TYPE_NORMAL,
                "client_id": "https://home-assistant.io/android",
                "client_name": None,
                "created_at": made_at.isoformat(),
                "last_used_at": (made_at + USED_AFTER).isoformat(),
                "last_used_ip": "192.168.1.23",
                "expire_at": phone_expires_at.isoformat(),
                "is_current": False,
            },
            {
                "id": heating.id,
                "type": TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
                "client_id": None,
                "client_name": "Heating",
                "created_at": heating.created_at.isoformat(),
                # No use recorded: says nothing about whether it is in use.
                "last_used_at": None,
                "last_used_ip": None,
                "expire_at": None,
                "is_current": False,
            },
        ],
    }

    raw = json.dumps(response)
    for secret in (phone.token, phone.jwt_key, heating.token, heating.jwt_key):
        assert secret not in raw


async def test_making_a_token_is_no_use_of_it(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    set_up_spook: Any,
) -> None:
    """Test a long-lived access token has no use on record until it is used.

    Home Assistant counts handing out the token, when it is made, as a use
    from no address. A real use comes with the address it came from.
    """
    await set_up_spook()
    user, _, heating = await _user_with_tokens(hass, freezer)
    client = await hass_ws_client(hass)

    # Made in the profile: the token is handed out once, from nowhere.
    hass.auth.async_create_access_token(heating)
    assert heating.last_used_at is not None

    response = await _ask(client, {"type": LIST})
    listed = _user_in(response["result"], user.id)
    assert listed is not None
    assert listed["tokens"][1]["last_used_at"] is None
    assert listed["tokens"][1]["last_used_ip"] is None

    # The heating uses it, from its own address.
    freezer.tick(USED_AFTER)
    hass.auth.async_create_access_token(heating, "192.168.1.40")

    response = await _ask(client, {"type": LIST})
    listed = _user_in(response["result"], user.id)
    assert listed is not None
    assert listed["tokens"][0]["id"] == heating.id
    assert listed["tokens"][0]["last_used_ip"] == "192.168.1.40"
    assert listed["tokens"][0]["last_used_at"] == heating.last_used_at.isoformat()


async def test_marks_the_session_that_asks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_admin_user: User,
    set_up_spook: Any,
) -> None:
    """Test the administrator's own session says it is theirs."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": LIST})

    me = _user_in(response["result"], hass_admin_user.id)
    assert me is not None
    assert me["is_admin"]
    assert [token["is_current"] for token in me["tokens"]] == [True]


async def test_leaves_out_what_home_assistant_runs_on(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test users Home Assistant made for itself, and their tokens, stay out.

    The Supervisor and integrations talk to Home Assistant with those.
    """
    await set_up_spook()
    supervisor = await hass.auth.async_create_system_user("Supervisor")
    system_token = await hass.auth.async_create_refresh_token(supervisor)
    assert system_token.token_type == TOKEN_TYPE_SYSTEM
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": LIST})

    assert _user_in(response["result"], supervisor.id) is None
    assert system_token.id not in json.dumps(response)


async def test_lists_a_user_signed_in_nowhere(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test a user without sessions is listed, with none."""
    await set_up_spook()
    user = await hass.auth.async_create_user("Casper Away")
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": LIST})

    listed = _user_in(response["result"], user.id)
    assert listed is not None
    assert listed["tokens"] == []


# Home Assistant closes the connection of a removed token from its side,
# which leaves aiohttp's heartbeat for it scheduled. It does that without
# Spook too.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_removing_a_session_signs_it_out(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test a removed session is gone, and its connection is closed.

    The answer is the list as it is now, so the page shows it at once.
    """
    await set_up_spook()
    user = await hass.auth.async_create_user("Wanda Ghost")
    phone = await hass.auth.async_create_refresh_token(
        user, "https://home-assistant.io/android"
    )
    phone_access = hass.auth.async_create_access_token(phone)
    phone_client = await hass_ws_client(hass, phone_access)
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": REMOVE, "token_id": phone.id})

    assert response["success"], response
    listed = _user_in(response["result"], user.id)
    assert listed is not None
    assert listed["tokens"] == []
    assert hass.auth.async_get_refresh_token(phone.id) is None
    assert hass.auth.async_validate_access_token(phone_access) is None

    # Home Assistant closed the phone's connection.
    closing = await phone_client.receive()
    assert closing.type is WSMsgType.CLOSE
    assert phone_client.closed


async def test_removes_a_long_lived_access_token(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    set_up_spook: Any,
) -> None:
    """Test a long-lived access token goes the same way, and stops working."""
    await set_up_spook()
    _, _, heating = await _user_with_tokens(hass, freezer)
    heating_access = hass.auth.async_create_access_token(heating)
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": REMOVE, "token_id": heating.id})

    assert response["success"], response
    assert hass.auth.async_get_refresh_token(heating.id) is None
    assert hass.auth.async_validate_access_token(heating_access) is None


async def test_refuses_a_system_token(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test a system token stays, even asked for by its ID."""
    await set_up_spook()
    supervisor = await hass.auth.async_create_system_user("Supervisor")
    system_token = await hass.auth.async_create_refresh_token(supervisor)
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": REMOVE, "token_id": system_token.id})

    assert not response["success"]
    assert response["error"]["code"] == ERR_NOT_ALLOWED
    assert hass.auth.async_get_refresh_token(system_token.id) is system_token


async def test_refuses_the_session_that_asks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_admin_user: User,
    set_up_spook: Any,
) -> None:
    """Test the administrator cannot remove the session they use right now.

    Home Assistant would close this connection before the answer is out.
    Signing out ends that one.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    [own] = hass_admin_user.refresh_tokens.values()

    response = await _ask(client, {"type": REMOVE, "token_id": own.id})

    assert not response["success"]
    assert response["error"]["code"] == ERR_CURRENT_SESSION
    assert hass.auth.async_get_refresh_token(own.id) is own

    # Still connected, and still answered.
    assert (await _ask(client, {"type": LIST}))["success"]


async def test_says_when_there_is_no_such_token(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test an ID nobody has, like one removed in another tab, is not found."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _ask(client, {"type": REMOVE, "token_id": "gone"})

    assert not response["success"]
    assert response["error"]["code"] == ERR_NOT_FOUND

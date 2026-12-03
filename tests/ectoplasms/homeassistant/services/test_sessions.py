"""Tests for the session actions: list_sessions, sign_out_session, sign_out_user.

Where somebody is signed in, and signing them out, from an automation. The
token itself signs somebody in, so these pin that it never comes out, and
that what Home Assistant runs on itself stays out of reach.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import json
from typing import TYPE_CHECKING, Any

from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
)
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.homeassistant.services import (
    list_sessions,
    sign_out_session,
    sign_out_user,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
async def fixture_actions(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and these next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    for module in (list_sessions, sign_out_session, sign_out_user):
        assert module.SpookService(hass).async_register()


async def _call(
    hass: HomeAssistant, service: str, user: MockUser | None = None, **data: Any
) -> Any:
    """Call one of the actions, as this user when given."""
    return await hass.services.async_call(
        "homeassistant",
        service,
        data,
        blocking=True,
        return_response=service == "list_sessions",
        context=Context(user_id=user.id) if user else None,
    )


async def _wanda(hass: HomeAssistant) -> tuple[User, RefreshToken, RefreshToken]:
    """Return a user signed in on a phone, with a token for the heating."""
    user = await hass.auth.async_create_user("Wanda Ghost")
    phone = await hass.auth.async_create_refresh_token(
        user, "https://home-assistant.io/android"
    )
    hass.auth.async_create_access_token(phone, "192.168.1.23")
    heating = await hass.auth.async_create_refresh_token(
        user,
        client_name="Heating",
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )
    return user, phone, heating


async def test_lists_where_everybody_is_signed_in(hass: HomeAssistant) -> None:
    """Test the sessions and tokens of a user, without the tokens themselves."""
    user, phone, heating = await _wanda(hass)

    response = await _call(hass, "list_sessions")

    wanda = next(row for row in response["users"] if row["id"] == user.id)
    assert {token["id"]: token["type"] for token in wanda["tokens"]} == {
        phone.id: TOKEN_TYPE_NORMAL,
        heating.id: TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    }
    session = next(token for token in wanda["tokens"] if token["id"] == phone.id)
    assert session["last_used_ip"] == "192.168.1.23"
    assert session["client_id"] == "https://home-assistant.io/android"

    # An action has no session of its own to mark.
    assert "is_current" not in session

    dumped = json.dumps(response)
    for token in (phone, heating):
        assert token.token not in dumped
        assert token.jwt_key not in dumped


async def test_lists_only_the_users_asked_for(hass: HomeAssistant) -> None:
    """Test a user ID narrows the list down to that user."""
    user, _, _ = await _wanda(hass)
    await hass.auth.async_create_user("Casper")

    response = await _call(hass, "list_sessions", user_id=user.id)

    assert [row["id"] for row in response["users"]] == [user.id]


async def test_an_empty_list_of_users_lists_everybody(hass: HomeAssistant) -> None:
    """Test an empty user ID list is no filter, the same as leaving it out."""
    user, _, _ = await _wanda(hass)
    casper = await hass.auth.async_create_user("Casper")

    response = await _call(hass, "list_sessions", user_id=[])

    assert {row["id"] for row in response["users"]} == {user.id, casper.id}


async def test_a_user_that_is_not_there_is_an_error(hass: HomeAssistant) -> None:
    """Test a user ID that does not exist fails, rather than listing nothing."""
    with pytest.raises(ServiceValidationError) as error:
        await _call(hass, "list_sessions", user_id="nobody")

    assert error.value.translation_key == "user_not_found"


async def test_leaves_out_what_home_assistant_runs_on(hass: HomeAssistant) -> None:
    """Test a system user, and its token, are not in the list."""
    system = await hass.auth.async_create_system_user("Supervisor")
    await hass.auth.async_create_refresh_token(system)

    response = await _call(hass, "list_sessions")

    assert system.id not in {row["id"] for row in response["users"]}


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("list_sessions", {}),
        ("sign_out_session", {"session_id": "anything"}),
        ("sign_out_user", {"user_id": "anybody"}),
    ],
)
async def test_only_an_administrator_may_call_them(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    service: str,
    data: dict[str, Any],
) -> None:
    """Test a user without admin rights is refused by every one of them."""
    with pytest.raises(Unauthorized):
        await _call(hass, service, hass_read_only_user, **data)


async def test_signs_out_a_session(hass: HomeAssistant) -> None:
    """Test the session is gone, and the token next to it stays."""
    _, phone, heating = await _wanda(hass)
    revoked: list[bool] = []
    hass.auth.async_register_revoke_token_callback(
        phone.id, lambda: revoked.append(True)
    )

    await _call(hass, "sign_out_session", session_id=phone.id)

    assert hass.auth.async_get_refresh_token(phone.id) is None
    assert hass.auth.async_get_refresh_token(heating.id) is heating
    # What closes the connections that run on it, in Home Assistant.
    assert revoked == [True]


async def test_removes_a_long_lived_access_token(hass: HomeAssistant) -> None:
    """Test a long-lived access token goes by its ID as well."""
    _, _, heating = await _wanda(hass)

    await _call(hass, "sign_out_session", session_id=[heating.id])

    assert hass.auth.async_get_refresh_token(heating.id) is None


async def test_refuses_a_system_token(hass: HomeAssistant) -> None:
    """Test the token the Supervisor talks to Home Assistant with stays."""
    system = await hass.auth.async_create_system_user("Supervisor")
    token = await hass.auth.async_create_refresh_token(system)

    with pytest.raises(ServiceValidationError) as error:
        await _call(hass, "sign_out_session", session_id=token.id)

    assert error.value.translation_key == "cannot_sign_out_system_token"
    assert hass.auth.async_get_refresh_token(token.id) is token


async def test_signs_out_nothing_when_one_is_not_there(hass: HomeAssistant) -> None:
    """Test a bad ID late in the list leaves the first ones signed in."""
    _, phone, _ = await _wanda(hass)

    with pytest.raises(ServiceValidationError) as error:
        await _call(hass, "sign_out_session", session_id=[phone.id, "gone"])

    assert error.value.translation_key == "session_not_found"
    assert hass.auth.async_get_refresh_token(phone.id) is phone


async def test_signs_a_user_out_everywhere(hass: HomeAssistant) -> None:
    """Test every session goes, and the long-lived access token stays."""
    user, phone, heating = await _wanda(hass)
    tablet = await hass.auth.async_create_refresh_token(
        user, "https://home-assistant.io/iOS"
    )

    await _call(hass, "sign_out_user", user_id=user.id)

    assert hass.auth.async_get_refresh_token(phone.id) is None
    assert hass.auth.async_get_refresh_token(tablet.id) is None
    assert hass.auth.async_get_refresh_token(heating.id) is heating
    # Signed out, not locked out.
    assert user.is_active


async def test_signs_a_user_out_with_their_tokens(hass: HomeAssistant) -> None:
    """Test the long-lived access tokens go too, when asked for."""
    user, phone, heating = await _wanda(hass)

    await _call(
        hass,
        "sign_out_user",
        user_id=[user.id, user.id],
        include_long_lived_tokens=True,
    )

    assert hass.auth.async_get_refresh_token(phone.id) is None
    assert hass.auth.async_get_refresh_token(heating.id) is None


async def test_refuses_a_system_user(hass: HomeAssistant) -> None:
    """Test a user Home Assistant made for itself is not signed out."""
    system = await hass.auth.async_create_system_user("Supervisor")
    token = await hass.auth.async_create_refresh_token(system)

    with pytest.raises(ServiceValidationError) as error:
        await _call(hass, "sign_out_user", user_id=system.id)

    assert error.value.translation_key == "cannot_sign_out_system_user"
    assert hass.auth.async_get_refresh_token(token.id) is token


async def test_signs_out_nobody_when_one_is_not_there(hass: HomeAssistant) -> None:
    """Test a bad user late in the list leaves the first ones signed in."""
    user, phone, _ = await _wanda(hass)

    with pytest.raises(ServiceValidationError) as error:
        await _call(hass, "sign_out_user", user_id=[user.id, "nobody"])

    assert error.value.translation_key == "user_not_found"
    assert hass.auth.async_get_refresh_token(phone.id) is phone


@pytest.mark.parametrize(
    ("service", "field"),
    [("sign_out_session", "session_id"), ("sign_out_user", "user_id")],
)
async def test_signing_out_nothing_is_refused(
    hass: HomeAssistant, service: str, field: str
) -> None:
    """Test an empty list is refused, not read as everybody or as nobody."""
    _, phone, _ = await _wanda(hass)

    with pytest.raises(vol.Invalid):
        await _call(hass, service, **{field: []})

    assert hass.auth.async_get_refresh_token(phone.id) is phone

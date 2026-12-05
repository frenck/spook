"""Tests for the spook__list_sessions and spook__sign_out tools."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
import json
from typing import TYPE_CHECKING, Any

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import used_token

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_LIST = "spook__list_sessions"
_SIGN_OUT = "spook__sign_out"


async def _heating(hass: HomeAssistant, user: User) -> RefreshToken:
    """Return a long-lived access token of the user, for the heating."""
    return await hass.auth.async_create_refresh_token(
        user,
        client_name="Heating",
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )


async def _sign_out(call: CallTool, user: MockUser, **tool_args: Any) -> ToolResult:
    """Sign out the way a model does: list first, then confirm with its token."""
    listed = await call(_SIGN_OUT, user, **tool_args)
    if listed.error:
        return listed
    return await call(_SIGN_OUT, user, **tool_args, confirm=listed.data["confirm"])


async def test_lists_sessions_without_the_tokens(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test a user's session and token come out, the tokens themselves not."""
    session = await used_token(hass, paulus)
    heating = await _heating(hass, paulus)

    result = await call(_LIST, hass_admin_user)

    assert not result.error
    row = next(user for user in result.data["users"] if user["id"] == paulus.id)
    assert {token["id"] for token in row["tokens"]} == {session.id, heating.id}

    dumped = json.dumps(result.data)
    for token in (session, heating):
        assert token.token not in dumped
        assert token.jwt_key not in dumped


async def test_lists_one_user(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test a user ID narrows it down, and a wrong one is said to be wrong."""
    await used_token(hass, paulus)

    result = await call(_LIST, hass_admin_user, user_id=paulus.id)
    assert [user["id"] for user in result.data["users"]] == [paulus.id]

    result = await call(_LIST, hass_admin_user, user_id="nobody")
    assert result.error


async def test_only_for_a_signed_in_administrator(paulus: User, call: CallTool) -> None:
    """Test who is signed in where is not told to anybody else."""
    for user in (None, paulus):
        result = await call(_LIST, user)
        assert result.error


async def test_signs_out_a_session(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test one session goes by its ID, and the answer says which."""
    session = await used_token(hass, paulus)

    result = await _sign_out(call, hass_admin_user, session_id=session.id)

    assert not result.error
    assert result.data["action"] == "signed_out"
    assert [token["id"] for token in result.data["signed_out"]] == [session.id]
    assert hass.auth.async_get_refresh_token(session.id) is None
    assert session.token not in json.dumps(result.data)


async def test_signing_out_again_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test the same call again leaves the rest alone, and says why."""
    session = await used_token(hass, paulus)
    other = await used_token(hass, paulus)

    await _sign_out(call, hass_admin_user, session_id=session.id)
    result = await _sign_out(call, hass_admin_user, session_id=session.id)

    assert result.error
    assert "signed out already" in result.data["error"]
    assert hass.auth.async_get_refresh_token(other.id) is other


async def test_long_lived_tokens_go_with_a_user(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test the option is refused by session_id, where it would do nothing."""
    session = await used_token(hass, paulus)

    result = await call(
        _SIGN_OUT,
        hass_admin_user,
        session_id=session.id,
        include_long_lived_tokens=True,
    )

    assert result.error
    assert hass.auth.async_get_refresh_token(session.id) is session


async def test_signs_a_user_out_everywhere(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test every session goes, the long-lived access token only when asked."""
    session = await used_token(hass, paulus)
    heating = await _heating(hass, paulus)

    await _sign_out(call, hass_admin_user, user_id=paulus.id)
    assert hass.auth.async_get_refresh_token(session.id) is None
    assert hass.auth.async_get_refresh_token(heating.id) is heating

    await _sign_out(
        call, hass_admin_user, user_id=paulus.id, include_long_lived_tokens=True
    )
    assert hass.auth.async_get_refresh_token(heating.id) is None


async def test_lists_first_and_signs_out_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test the first call shows who and what would go, and nothing goes."""
    session = await used_token(hass, paulus)
    heating = await _heating(hass, paulus)

    result = await call(_SIGN_OUT, hass_admin_user, session_id=heating.id)

    assert not result.error, result.data
    assert result.data["action"] == "nothing_signed_out"
    assert result.data["user"]["user_id"] == paulus.id
    [listed] = result.data["would_sign_out"]
    assert listed["id"] == heating.id
    assert listed["client_name"] == "Heating"
    assert "last_used_at" in listed
    assert result.data["confirm"]
    assert heating.token not in json.dumps(result.data)
    assert hass.auth.async_get_refresh_token(heating.id) is heating

    result = await call(_SIGN_OUT, hass_admin_user, user_id=paulus.id)

    assert [row["id"] for row in result.data["would_sign_out"]] == [session.id]
    assert hass.auth.async_get_refresh_token(session.id) is session


async def test_a_use_since_the_list_keeps_its_token(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test a browser that keeps using its session can still be signed out."""
    session = await used_token(hass, paulus)
    listed = await call(_SIGN_OUT, hass_admin_user, session_id=session.id)

    hass.auth.async_create_access_token(session, "203.0.113.7")

    result = await call(
        _SIGN_OUT,
        hass_admin_user,
        session_id=session.id,
        confirm=listed.data["confirm"],
    )

    assert not result.error, result.data
    assert hass.auth.async_get_refresh_token(session.id) is None


async def test_refuses_a_confirm_of_another_list(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test somebody signing in since the list turns its token down."""
    session = await used_token(hass, paulus)
    listed = await call(_SIGN_OUT, hass_admin_user, user_id=paulus.id)

    newer = await used_token(hass, paulus)

    result = await call(
        _SIGN_OUT,
        hass_admin_user,
        user_id=paulus.id,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "Nothing was signed out" in result.data["error"]
    assert hass.auth.async_get_refresh_token(session.id) is session
    assert hass.auth.async_get_refresh_token(newer.id) is newer

    # Nor does the token of one session sign out another.
    result = await call(
        _SIGN_OUT,
        hass_admin_user,
        session_id=newer.id,
        confirm=(await call(_SIGN_OUT, hass_admin_user, session_id=session.id)).data[
            "confirm"
        ],
    )

    assert result.error
    assert hass.auth.async_get_refresh_token(newer.id) is newer


async def test_signs_out_nothing_in_one_step(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test a single call, the way it used to sign out, now only lists."""
    session = await used_token(hass, paulus)
    heating = await _heating(hass, paulus)

    await call(_SIGN_OUT, hass_admin_user, session_id=heating.id)
    await call(
        _SIGN_OUT, hass_admin_user, user_id=paulus.id, include_long_lived_tokens=True
    )

    assert hass.auth.async_get_refresh_token(session.id) is session
    assert hass.auth.async_get_refresh_token(heating.id) is heating


async def test_refuses_the_person_asking_everywhere(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the person asking is not signed out of this very conversation."""
    session = await used_token(hass, hass_admin_user)

    result = await call(_SIGN_OUT, hass_admin_user, user_id=hass_admin_user.id)

    assert result.error
    assert hass.auth.async_get_refresh_token(session.id) is session


async def test_refuses_what_home_assistant_runs_on(
    hass: HomeAssistant, hass_admin_user: MockUser, system_user: User, call: CallTool
) -> None:
    """Test a system token and a system user stay."""
    token = await hass.auth.async_create_refresh_token(system_user)

    for args in ({"session_id": token.id}, {"user_id": system_user.id}):
        result = await call(_SIGN_OUT, hass_admin_user, **args)
        assert result.error

    assert hass.auth.async_get_refresh_token(token.id) is token


@pytest.mark.parametrize("args", [{}, {"session_id": "a", "user_id": "b"}])
async def test_wants_one_of_the_two(
    hass_admin_user: MockUser, call: CallTool, args: dict[str, str]
) -> None:
    """Test neither, or both, is refused rather than guessed at."""
    result = await call(_SIGN_OUT, hass_admin_user, **args)

    assert result.error


async def test_signing_out_is_for_administrators(
    hass: HomeAssistant, paulus: User, call: CallTool
) -> None:
    """Test a user who is not an administrator cannot sign anybody out."""
    session = await used_token(hass, paulus)

    for user in (None, paulus):
        result = await call(_SIGN_OUT, user, session_id=session.id)
        assert result.error

    assert hass.auth.async_get_refresh_token(session.id) is session

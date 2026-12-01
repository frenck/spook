"""Tests for the spook__list_users tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING

import probatio
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import PASSWORD_HASH, used_token

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__list_users"


@pytest.mark.usefixtures("people", "system_user")
async def test_list_users(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    paulus: User,
    call: CallTool,
) -> None:
    """Test the users come by name, with their person and last activity."""
    token = await used_token(hass, paulus)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    names = [user["name"] for user in result.data["users"]]
    assert names == sorted(names, key=str.casefold)
    assert result.data["total"] == len(names)

    users = {user["user_id"]: user for user in result.data["users"]}
    assert users[paulus.id] == {
        "user_id": paulus.id,
        "name": "Paulus",
        "administrator": False,
        "owner": False,
        "username": "paulus",
        "active": True,
        "local_only": False,
        "person": None,
        "last_active": token.last_used_at.isoformat(),
    }

    admin = users[hass_admin_user.id]
    assert admin["administrator"] is True
    assert admin["username"] is None
    assert admin["person"] == {"entity_id": "person.frenck", "name": "Frenck"}
    assert admin["last_active"] is None


async def test_system_users_are_kept_apart(
    hass_admin_user: MockUser, system_user: User, call: CallTool
) -> None:
    """Test users Home Assistant made for itself only come when asked for."""
    result = await call(_NAME, hass_admin_user)

    assert system_user.id not in {user["user_id"] for user in result.data["users"]}
    assert result.data["system_users_left_out"] == 1
    assert "system_users" not in result.data

    result = await call(_NAME, hass_admin_user, include_system=True)

    assert system_user.id not in {user["user_id"] for user in result.data["users"]}
    assert [user["name"] for user in result.data["system_users"]] == ["Supervisor"]
    assert "system_users_left_out" not in result.data


async def test_nothing_to_sign_in_with_comes_out(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test no password, token or credential ends up in front of a model."""
    token = await used_token(hass, paulus)
    access_token = hass.auth.async_create_access_token(token, "192.168.1.42")

    result = await call(_NAME, hass_admin_user, include_system=True)

    dumped = json.dumps(result.data)
    assert "paulus" in dumped
    assert PASSWORD_HASH not in dumped
    assert "password" not in dumped
    assert token.token not in dumped
    assert token.jwt_key not in dumped
    assert token.id not in dumped
    assert access_token not in dumped
    assert "192.168.1.42" not in dumped
    for credential in paulus.credentials:
        assert credential.id not in dumped


async def test_list_users_takes_a_boolean(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test include_system is checked before anything is listed."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, include_system="sometimes")


async def test_no_user_is_told_nothing(call: CallTool) -> None:
    """Test a request without a signed-in user learns nothing about people.

    A voice satellite has no user. It should not tell whoever walks by who
    lives here, or where they are.
    """
    result = await call(_NAME, None)

    assert result.error
    assert "signed-in administrator" in result.data["error"]
    assert set(result.data) == {"error"}


@pytest.mark.usefixtures("people")
async def test_the_first_person_of_a_user_as_whoami_picks_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a user two people point at gets the same person as in whoami.

    Two people from YAML can point at the same user.
    """
    hass.states.async_set(
        "person.twin", "home", {"user_id": hass_admin_user.id, "friendly_name": "Twin"}
    )

    users = await call(_NAME, hass_admin_user)
    whoami = await call("spook__whoami", hass_admin_user)

    admin = next(
        user for user in users.data["users"] if user["user_id"] == hass_admin_user.id
    )
    assert admin["person"]["entity_id"] == whoami.data["person"]["entity_id"]
    assert admin["person"]["entity_id"] == "person.frenck"

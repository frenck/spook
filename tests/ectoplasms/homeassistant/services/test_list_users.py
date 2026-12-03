"""Tests for the homeassistant.list_users action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.auth.models import Credentials
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockUser

from custom_components.spook.ectoplasms.homeassistant.services import list_users

if TYPE_CHECKING:
    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, ServiceResponse

SECRET = "hunter2-not-a-username"  # noqa: S105


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and this one next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert list_users.SpookService(hass).async_register()


async def async_list(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> ServiceResponse:
    """Call the action, as this user when given."""
    response = await hass.services.async_call(
        "homeassistant",
        "list_users",
        data,
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    assert list(response) == ["users"]
    return response


async def async_names(hass: HomeAssistant, **data: Any) -> list[str | None]:
    """Return the names of the users the action lists."""
    response = await async_list(hass, **data)
    return [row["name"] for row in response["users"]]


async def async_add_anna(hass: HomeAssistant) -> User:
    """Add an administrator who logs in with a username, and has used it."""
    anna = await hass.auth.async_create_user(
        "Anna", group_ids=[GROUP_ID_ADMIN], local_only=True
    )
    await hass.auth.async_link_user(
        anna,
        Credentials(
            auth_provider_type="homeassistant",
            auth_provider_id=None,
            data={"username": "anna", "password": SECRET},
            is_new=False,
        ),
    )
    refresh_token = await hass.auth.async_create_refresh_token(
        anna, "https://example.com/"
    )
    hass.auth.async_create_access_token(refresh_token)
    return anna


async def test_a_user_as_the_users_page_shows_them(hass: HomeAssistant) -> None:
    """The fields of Home Assistant's own listing, with is_admin added.

    The first user Home Assistant gets is its owner, an administrator
    without being in the group.
    """
    olivia = await hass.auth.async_create_user("Olivia")
    anna = await async_add_anna(hass)

    response = await async_list(hass)

    assert response["users"] == [
        {
            "id": anna.id,
            "username": "anna",
            "name": "Anna",
            "is_owner": False,
            "is_admin": True,
            "is_active": True,
            "local_only": True,
            "system_generated": False,
            "group_ids": [GROUP_ID_ADMIN],
            "credentials": [{"type": "homeassistant"}],
        },
        {
            "id": olivia.id,
            "username": None,
            "name": "Olivia",
            "is_owner": True,
            "is_admin": True,
            "is_active": True,
            "local_only": False,
            "system_generated": False,
            "group_ids": [],
            "credentials": [],
        },
    ]
    assert json.loads(json.dumps(response)) == response


async def test_never_a_token_or_credential_data(hass: HomeAssistant) -> None:
    """Only the kind of login and the username, nothing they log in with."""
    anna = await async_add_anna(hass)
    tokens = [token.token for token in anna.refresh_tokens.values()]
    assert tokens

    dumped = json.dumps(await async_list(hass))

    assert SECRET not in dumped
    for token in tokens:
        assert token not in dumped
    assert "refresh_tokens" not in dumped


async def test_a_user_without_a_username(hass: HomeAssistant) -> None:
    """Somebody who logs in another way has no username to show."""
    await hass.auth.async_create_user("Olivia")
    await hass.auth.async_create_user("Bob", group_ids=[GROUP_ID_USER])

    row, _olivia = (await async_list(hass))["users"]

    assert row["name"] == "Bob"

    assert row["username"] is None
    assert row["is_admin"] is False
    assert row["credentials"] == []


async def test_system_users_are_left_out(hass: HomeAssistant) -> None:
    """The Supervisor and friends are noise, until asked for."""
    await hass.auth.async_create_user("Anna")
    await hass.auth.async_create_system_user("Supervisor", group_ids=[GROUP_ID_ADMIN])

    assert await async_names(hass) == ["Anna"]
    assert await async_names(hass, include_system_generated=False) == ["Anna"]


async def test_system_users_are_listed_when_asked(hass: HomeAssistant) -> None:
    """Asked for, they come along, marked as made by Home Assistant."""
    await hass.auth.async_create_user("Anna")
    await hass.auth.async_create_system_user("Supervisor", group_ids=[GROUP_ID_ADMIN])

    response = await async_list(hass, include_system_generated=True)

    assert [(row["name"], row["system_generated"]) for row in response["users"]] == [
        ("Anna", False),
        ("Supervisor", True),
    ]


async def test_sorted_by_name_then_id(hass: HomeAssistant) -> None:
    """By name the way people read it, and the same every time.

    Added in another order than their IDs, so two people with the same name
    are only in order when the ID is part of it.
    """
    for user_id, name in (("4", "adam"), ("3", "Anna"), ("1", "Anna"), ("2", "Bob")):
        MockUser(id=user_id, name=name).add_to_hass(hass)

    response = await async_list(hass)

    assert [(row["name"], row["id"]) for row in response["users"]] == [
        ("adam", "4"),
        ("Anna", "1"),
        ("Anna", "3"),
        ("Bob", "2"),
    ]


async def test_allowed_for_an_admin(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An administrator can see who has access."""
    response = await async_list(hass, hass_admin_user)

    assert hass_admin_user.id in [row["id"] for row in response["users"]]


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Home Assistant's own listing is for administrators, and so is this."""
    with pytest.raises(Unauthorized):
        await async_list(hass, hass_read_only_user)

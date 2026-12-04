"""Tests for the update_user and set_user_language actions.

What the users dialog changes, and the language a user picks on their
profile, from an automation. These pin that Home Assistant sees the change
where it looks for it, that the frontend finds the language where it reads
it, and that nothing changes when any part of a call is refused.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_READ_ONLY, GROUP_ID_USER
from homeassistant.auth.permissions.const import POLICY_CONTROL, POLICY_READ
from homeassistant.components.frontend.storage import async_setup_frontend_storage
from homeassistant.components.person import async_create_person
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockUser
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.homeassistant.services import (
    set_user_language,
    update_user,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant


pytestmark = pytest.mark.usefixtures("spook_translations")

# What the profile page stores, the language next to the formats.
_PROFILE_LOCALE = {
    "language": "en",
    "number_format": "comma_decimal",
    "time_format": "24",
    "date_format": "DMY",
    "time_zone": "local",
    "first_weekday": "monday",
}


@pytest.fixture(autouse=True)
async def fixture_actions(
    hass: HomeAssistant,
    hass_admin_user: MockUser,  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Set up Home Assistant's own actions, and these next to them.

    An administrator first: the first user made otherwise becomes the owner.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    await async_setup_frontend_storage(hass)
    for module in (update_user, set_user_language):
        assert module.SpookService(hass).async_register()


async def _call(
    hass: HomeAssistant, service: str, user: MockUser | User | None = None, **data: Any
) -> None:
    """Call one of the actions, as this user when given, like an automation if not."""
    await hass.services.async_call(
        "homeassistant",
        service,
        data,
        blocking=True,
        context=Context(user_id=user.id) if user else None,
    )


def _groups(user: User) -> list[str]:
    """Return the IDs of the groups of the user."""
    return [group.id for group in user.groups]


async def _guest_room(hass: HomeAssistant) -> User:
    """Return the user the guest room tablet is signed in as."""
    return await hass.auth.async_create_user("Guest room", group_ids=[GROUP_ID_USER])


async def test_changes_what_the_users_dialog_changes(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the name, administrator flag and local access land where Core looks."""
    user = await _guest_room(hass)

    await _call(
        hass,
        "update_user",
        hass_admin_user,
        user_id=user.id,
        name="  Room 3  ",
        administrator=True,
        local_only=True,
    )

    stored = await hass.auth.async_get_user(user.id)
    assert stored is not None
    assert stored.name == "Room 3"
    assert stored.is_admin
    assert _groups(stored) == [GROUP_ID_ADMIN]
    assert stored.local_only

    await _call(hass, "update_user", user_id=user.id, administrator=False)

    assert not stored.is_admin
    assert _groups(stored) == [GROUP_ID_USER]
    # Left out is left alone.
    assert stored.name == "Room 3"
    assert stored.local_only

    await _call(hass, "update_user", user_id=user.id, local_only=False)
    assert not stored.local_only


@pytest.mark.parametrize(
    "groups",
    [[GROUP_ID_READ_ONLY], [GROUP_ID_READ_ONLY, GROUP_ID_ADMIN]],
)
async def test_a_read_only_user_stays_read_only(
    hass: HomeAssistant, groups: list[str]
) -> None:
    """Test no longer an administrator never means more than read-only.

    Groups give what the most permissive of them gives, so Users next to
    read-only would control everything. A wall tablet caught in a call for
    a whole list of users must not come out of it with the keys.
    """
    user = await hass.auth.async_create_user("Wall tablet", group_ids=groups)
    hass.states.async_set("light.kitchen", "on")

    await _call(hass, "update_user", user_id=user.id, administrator=False)

    assert not user.is_admin
    assert user.permissions.check_entity("light.kitchen", POLICY_READ)
    assert not user.permissions.check_entity("light.kitchen", POLICY_CONTROL)


async def test_renaming_leaves_the_person_alone(hass: HomeAssistant) -> None:
    """Test the person linked to the user keeps their name, as in the dialog."""
    assert await async_setup_component(hass, "person", {})
    user = await _guest_room(hass)
    await async_create_person(hass, "Guests", user_id=user.id)
    await hass.async_block_till_done()

    await _call(hass, "update_user", user_id=user.id, name="Room 3")

    assert user.name == "Room 3"
    person = hass.states.get("person.guests")
    assert person is not None
    assert person.name == "Guests"


@pytest.mark.parametrize(
    ("data", "message"),
    [
        ({}, "Nothing to change"),
        ({"name": "   "}, "A user's name cannot be empty"),
    ],
)
async def test_refuses_nothing_to_do(
    hass: HomeAssistant, data: dict[str, Any], message: str
) -> None:
    """Test a call that changes nothing, or blanks the name, is refused."""
    user = await _guest_room(hass)

    with pytest.raises(HomeAssistantError, match=message):
        await _call(hass, "update_user", user_id=user.id, **data)

    assert user.name == "Guest room"


async def test_a_list_is_all_or_nothing(hass: HomeAssistant) -> None:
    """Test a refused user late in the list leaves the ones before it alone."""
    user = await _guest_room(hass)
    system = await hass.auth.async_create_system_user("Supervisor")

    with pytest.raises(HomeAssistantError, match="system-generated"):
        await _call(hass, "update_user", user_id=[user.id, system.id], local_only=True)
    with pytest.raises(HomeAssistantError, match="Could not find user"):
        await _call(hass, "update_user", user_id=[user.id, "nobody"], local_only=True)

    assert not user.local_only

    other = await hass.auth.async_create_user("Room 4", group_ids=[GROUP_ID_USER])
    await _call(hass, "update_user", user_id=[user.id, other.id], local_only=True)

    assert user.local_only
    assert other.local_only


async def test_refuses_a_system_user(hass: HomeAssistant) -> None:
    """Test a user Home Assistant made for itself stays as it is."""
    system = await hass.auth.async_create_system_user("Supervisor")

    with pytest.raises(HomeAssistantError, match="system-generated"):
        await _call(hass, "update_user", user_id=system.id, name="Mine now")

    assert system.name == "Supervisor"


async def test_refuses_the_owners_administrator_flag(
    hass: HomeAssistant, hass_owner_user: MockUser, hass_admin_user: MockUser
) -> None:
    """Test the owner stays an administrator, and the rest of them can change."""
    with pytest.raises(HomeAssistantError, match="owner"):
        await _call(
            hass,
            "update_user",
            hass_admin_user,
            user_id=hass_owner_user.id,
            administrator=False,
        )

    assert hass_owner_user.is_admin
    groups = _groups(hass_owner_user)

    # Asked to stay one, the owner's groups are left alone.
    await _call(
        hass,
        "update_user",
        hass_admin_user,
        user_id=hass_owner_user.id,
        administrator=True,
        local_only=True,
    )

    assert _groups(hass_owner_user) == groups
    assert hass_owner_user.local_only


async def test_refuses_the_last_active_administrator(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test nothing leaves Home Assistant without an administrator.

    There is no owner here, like on a house set up long ago. A disabled
    administrator does not count: they cannot sign in to change anything.
    The Supervisor's user does not count either.
    """
    await hass.auth.async_create_system_user("Supervisor", group_ids=[GROUP_ID_ADMIN])
    disabled = await hass.auth.async_create_user("Former", group_ids=[GROUP_ID_ADMIN])
    await hass.auth.async_update_user(disabled, is_active=False)

    with pytest.raises(HomeAssistantError, match="without an active administrator"):
        await _call(
            hass, "update_user", user_id=hass_admin_user.id, administrator=False
        )

    assert hass_admin_user.is_admin

    # With another administrator around, one of them can step down.
    other = await hass.auth.async_create_user("Frenck", group_ids=[GROUP_ID_ADMIN])
    with pytest.raises(HomeAssistantError, match="without an active administrator"):
        await _call(
            hass,
            "update_user",
            user_id=[hass_admin_user.id, other.id],
            administrator=False,
        )

    await _call(hass, "update_user", user_id=hass_admin_user.id, administrator=False)

    assert not hass_admin_user.is_admin
    assert other.is_admin


async def test_a_disabled_owner_is_no_active_administrator(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a disabled owner does not count as the administrator left.

    Home Assistant refuses to disable the owner, but its storage can say so,
    and the owner is an administrator whatever else it says.
    """
    owner = MockUser(name="Owner", is_owner=True, is_active=False).add_to_hass(hass)
    assert owner.is_admin

    with pytest.raises(HomeAssistantError, match="without an active administrator"):
        await _call(
            hass, "update_user", user_id=hass_admin_user.id, administrator=False
        )

    assert hass_admin_user.is_admin


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("update_user", {"local_only": True}),
        ("set_user_language", {"language": "fr"}),
    ],
)
async def test_refuses_an_unknown_user(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """Test a user that is not there is said to be not there."""
    with pytest.raises(HomeAssistantError, match="Could not find user: nobody"):
        await _call(hass, service, user_id="nobody", **data)


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("update_user", {"local_only": True}),
        ("set_user_language", {"language": "fr"}),
    ],
)
async def test_only_for_administrators(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    service: str,
    data: dict[str, Any],
) -> None:
    """Test a user who is not an administrator changes nobody."""
    user = await _guest_room(hass)

    with pytest.raises(Unauthorized):
        await _call(hass, service, hass_read_only_user, user_id=user.id, **data)

    assert not user.local_only


async def _user_data(
    hass_ws_client: WebSocketGenerator, access_token: str
) -> dict[str, Any] | None:
    """Return the language the frontend of the user reads, as it reads it."""
    client = await hass_ws_client(access_token=access_token)
    await client.send_json_auto_id(
        {"type": "frontend/get_user_data", "key": "language"}
    )
    response = await client.receive_json()
    assert response["success"]
    return response["result"]["value"]


async def test_sets_the_language_where_the_frontend_reads_it(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the language lands in the user's own frontend data."""
    await _call(
        hass, "set_user_language", user_id=hass_read_only_user.id, language="fr"
    )

    assert await _user_data(hass_ws_client, hass_read_only_access_token) == {
        "language": "fr"
    }


async def test_the_formats_and_the_rest_stay(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the number, date and time formats next to it survive, and so does the rest."""
    sidebar = {"panelOrder": ["energy", "map"], "hiddenPanels": ["logbook"]}
    hass_storage[f"frontend.user_data_{hass_read_only_user.id}"] = {
        "version": 1,
        "key": f"frontend.user_data_{hass_read_only_user.id}",
        "data": {"language": dict(_PROFILE_LOCALE), "sidebar": sidebar},
    }

    await _call(
        hass, "set_user_language", user_id=hass_read_only_user.id, language="en-GB"
    )

    assert await _user_data(hass_ws_client, hass_read_only_access_token) == {
        **_PROFILE_LOCALE,
        "language": "en-GB",
    }
    client = await hass_ws_client(access_token=hass_read_only_access_token)
    await client.send_json_auto_id({"type": "frontend/get_user_data", "key": "sidebar"})
    assert (await client.receive_json())["result"]["value"] == sidebar


@pytest.mark.parametrize("language", ["xx", "fr-FR", "French", None])
async def test_refuses_a_language_the_frontend_does_not_offer(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    hass_ws_client: WebSocketGenerator,
    language: str | None,
) -> None:
    """Test only a language of the frontend's own list is set.

    None as well: the frontend has no way back to the browser's language
    once it showed one, so there is nothing for it to mean.
    """
    with pytest.raises((HomeAssistantError, vol.Invalid)):
        await _call(
            hass,
            "set_user_language",
            user_id=hass_read_only_user.id,
            language=language,
        )

    assert await _user_data(hass_ws_client, hass_read_only_access_token) is None


async def test_refuses_the_language_of_a_system_user(hass: HomeAssistant) -> None:
    """Test a user Home Assistant made for itself has no language to set."""
    system = await hass.auth.async_create_system_user("Supervisor")

    with pytest.raises(HomeAssistantError, match="system-generated"):
        await _call(hass, "set_user_language", user_id=system.id, language="fr")


async def test_a_language_for_a_list_is_all_or_nothing(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a user that is not there leaves the ones before it alone."""
    with pytest.raises(HomeAssistantError, match="Could not find user"):
        await _call(
            hass,
            "set_user_language",
            user_id=[hass_read_only_user.id, "nobody"],
            language="fr",
        )

    assert await _user_data(hass_ws_client, hass_read_only_access_token) is None


async def test_an_open_dashboard_hears_it_right_away(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the frontend's own subscription gets the new language, no reload.

    The frontend subscribes to this key when it connects, and switches to
    the language it is handed when that differs from the one it shows.
    """
    client = await hass_ws_client(access_token=hass_read_only_access_token)
    await client.send_json_auto_id(
        {"type": "frontend/subscribe_user_data", "key": "language"}
    )
    first = await client.receive_json()
    assert first["event"] == {"value": None}
    assert (await client.receive_json())["success"]

    await _call(
        hass, "set_user_language", user_id=hass_read_only_user.id, language="fr"
    )

    event = await client.receive_json(timeout=5)
    assert event["id"] == first["id"]
    assert event["event"] == {"value": {"language": "fr"}}


async def test_the_guest_room_picks_its_own_language(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the guest room's own dashboard gets there through an automation.

    The guest room's user is no administrator, so a script it starts is
    refused this action. An automation runs as nobody in particular: the
    dropdown on the dashboard sets a helper, and the automation does the rest.
    """
    guest_room = await _guest_room(hass)
    tablet = await hass.auth.async_create_refresh_token(
        guest_room, "https://example.com/app"
    )
    assert await async_setup_component(
        hass,
        "input_select",
        {
            "input_select": {
                "guest_room_language": {
                    "name": "Guest room language",
                    "options": ["English", "Français", "Deutsch"],
                }
            }
        },
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "triggers": [
                    {
                        "trigger": "state",
                        "entity_id": "input_select.guest_room_language",
                    }
                ],
                "actions": [
                    {
                        "action": "homeassistant.set_user_language",
                        "data": {
                            "user_id": guest_room.id,
                            "language": (
                                "{{ {'English': 'en', 'Français': 'fr', "
                                "'Deutsch': 'de'}[trigger.to_state.state] }}"
                            ),
                        },
                    }
                ],
            }
        },
    )

    await hass.services.async_call(
        "input_select",
        "select_option",
        {"entity_id": "input_select.guest_room_language", "option": "Français"},
        blocking=True,
        context=Context(user_id=guest_room.id),
    )
    await hass.async_block_till_done()

    access_token = hass.auth.async_create_access_token(tablet)
    assert await _user_data(hass_ws_client, access_token) == {"language": "fr"}

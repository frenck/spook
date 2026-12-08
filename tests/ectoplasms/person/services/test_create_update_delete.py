"""Tests for the person.create, person.update and person.delete actions.

A house with a person made in the UI, one from YAML, users to link them
to, and the phones that say where they are. The base the actions share is
tested in depth with the helpers. These pin what is a person's own: the
rules Home Assistant and its person dialog have for a user and device
trackers, checked before anything is stored.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import pytest
import voluptuous as vol

from homeassistant.components.person import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.person.services import create, delete, update
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.stored_helper_helpers import async_change, async_not_an_admin, async_stored

if TYPE_CHECKING:
    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er

pytestmark = pytest.mark.usefixtures("spook_translations")

ANNE = "person.anne"
GRANDMA = "person.grandma"
PHONE = "device_tracker.anne_phone"
WATCH = "device_tracker.anne_watch"
NEW_PHONE = "device_tracker.sam_phone"


@pytest.fixture
async def users(hass: HomeAssistant) -> dict[str, User]:
    """Return the users of the house, by who they are."""
    return {
        "anne": await hass.auth.async_create_user("Anne"),
        "grandma": await hass.auth.async_create_user("Grandma"),
        "sam": await hass.auth.async_create_user("Sam"),
        "supervisor": await hass.auth.async_create_system_user("Supervisor"),
    }


@pytest.fixture(autouse=True)
async def house(
    hass: HomeAssistant, hass_storage: dict[str, Any], users: dict[str, User]
) -> None:
    """Set up Anne in the UI, Grandma in YAML, the phones, and the actions."""
    for tracker in (PHONE, WATCH, NEW_PHONE):
        hass.states.async_set(tracker, "home")

    hass_storage[DOMAIN] = {
        "key": DOMAIN,
        "version": 2,
        "data": {
            "items": [
                {
                    "id": "anne",
                    "name": "Anne",
                    "user_id": users["anne"].id,
                    "device_trackers": [PHONE, WATCH],
                    "picture": "/local/anne.jpg",
                }
            ]
        },
    }
    assert await async_setup_component(
        hass,
        DOMAIN,
        {
            DOMAIN: [
                {"id": "grandma", "name": "Grandma", "user_id": users["grandma"].id}
            ]
        },
    )
    await hass.async_block_till_done()

    for action in (create, update, delete):
        assert action.SpookService(hass).async_register()


async def _create(hass: HomeAssistant, **data: Any) -> dict[str, Any]:
    """Create a person the way an automation does, and return the response."""
    response = await hass.services.async_call(
        DOMAIN, "create", data, blocking=True, return_response=True
    )
    await hass.async_block_till_done()
    assert isinstance(response, dict)
    return response


def _persons(hass: HomeAssistant) -> dict[str, dict[str, Any]]:
    """Return the persons made in the UI, by the ID they are stored by."""
    return dict(async_get_storage_collection(hass, DOMAIN).data)


async def test_a_new_housemate_with_their_user_and_phone(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
    users: dict[str, User],
) -> None:
    """Sam moves in: a person, linked to their user and phone, stored to stay."""
    response = await _create(
        hass, name="Sam", user_id=users["sam"].id, device_trackers=[NEW_PHONE]
    )

    assert response == {ATTR_ENTITY_ID: "person.sam"}
    state = hass.states.get("person.sam")
    assert state is not None
    assert state.state == "home"
    assert state.attributes["user_id"] == users["sam"].id
    assert state.attributes["device_trackers"] == [NEW_PHONE]

    # Stored the way the person dialog stores it, on disk, which is what Home
    # Assistant sets the persons up from again after a restart.
    item_id = entity_registry.async_get("person.sam").unique_id
    assert (await async_stored(hass, hass_storage, DOMAIN))[item_id] == {
        "id": item_id,
        "name": "Sam",
        "user_id": users["sam"].id,
        "device_trackers": [NEW_PHONE],
        "picture": None,
    }


async def test_spaces_around_the_name_are_left_off(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The way the person dialog saves a name, on create and on update."""
    await _create(hass, name="  Sam ")

    item_id = entity_registry.async_get("person.sam").unique_id
    assert _persons(hass)[item_id]["name"] == "Sam"

    await async_change(hass, DOMAIN, "update", ANNE, name=" Anne de Vries  ")

    assert _persons(hass)["anne"]["name"] == "Anne de Vries"


async def test_a_refusal_from_inside_home_assistant_reads_well(
    hass: HomeAssistant, users: dict[str, User]
) -> None:
    """Should Home Assistant refuse what Spook let through, it says why.

    Like a user linked to Anne in the moment between Spook looking and
    Home Assistant storing: Home Assistant raises its own error then.
    """
    before = _persons(hass)

    with (
        patch.object(create, "async_check_user", AsyncMock()),
        pytest.raises(
            HomeAssistantError,
            match="did not take the new person: User already taken",
        ),
    ):
        await _create(hass, name="Sam", user_id=users["anne"].id)

    assert _persons(hass) == before
    assert hass.states.get("person.sam") is None


async def test_a_new_person_takes_the_entity_id_asked_for(
    hass: HomeAssistant,
) -> None:
    """The ID asked for wins over the name, like for a helper."""
    assert await _create(hass, name="Sam de Vries", person_id="sam") == {
        ATTR_ENTITY_ID: "person.sam"
    }


async def test_a_new_person_without_a_user_does_not_break_removing_users(
    hass: HomeAssistant, users: dict[str, User]
) -> None:
    """Without a user, the person is stored with `null`, not without one.

    Home Assistant reads the user of every person when a user is removed,
    and stops at the first without one, leaving the persons after it linked
    to a user that is gone.
    """
    await _create(hass, name="Visitor")
    await _create(hass, name="Sam", user_id=users["sam"].id)

    await hass.auth.async_remove_user(users["sam"])
    await hass.async_block_till_done()

    assert hass.states.get("person.visitor").attributes.get("user_id") is None
    assert "user_id" not in hass.states.get("person.sam").attributes


@pytest.mark.parametrize(
    ("user", "error"),
    [
        ("anne", r"Anne is already linked to Anne"),
        ("grandma", r"Grandma is already linked to Grandma"),
        ("supervisor", r"Supervisor is a user Home Assistant made for itself"),
    ],
)
async def test_a_user_that_cannot_be_linked_is_refused(
    hass: HomeAssistant, users: dict[str, User], user: str, error: str
) -> None:
    """A user linked to a person, from the UI or YAML, or one nobody logs in as."""
    before = _persons(hass)

    with pytest.raises(ServiceValidationError, match=error):
        await _create(hass, name="Sam", user_id=users[user].id)

    assert _persons(hass) == before
    assert hass.states.get("person.sam") is None


async def test_a_user_that_does_not_exist_is_refused(hass: HomeAssistant) -> None:
    """Home Assistant refuses it too, but without saying which."""
    with pytest.raises(ServiceValidationError, match="Could not find user: nobody"):
        await _create(hass, name="Sam", user_id="nobody")

    assert hass.states.get("person.sam") is None


async def test_a_device_tracker_that_is_not_there_is_refused(
    hass: HomeAssistant,
) -> None:
    """The person dialog only offers the device trackers that are there."""
    with pytest.raises(
        ServiceValidationError, match=r"no device tracker device_tracker\.gone"
    ):
        await _create(hass, name="Sam", device_trackers=["device_tracker.gone"])

    assert hass.states.get("person.sam") is None


async def test_what_is_not_a_device_tracker_is_refused(hass: HomeAssistant) -> None:
    """Home Assistant only takes device trackers to say where somebody is."""
    hass.states.async_set("sensor.sam_phone", "home")

    with pytest.raises(vol.Invalid, match="does not belong to domain"):
        await _create(hass, name="Sam", device_trackers=["sensor.sam_phone"])

    assert hass.states.get("person.sam") is None


async def test_a_name_of_only_spaces_is_refused(hass: HomeAssistant) -> None:
    """The person dialog does not save one either."""
    before = _persons(hass)

    with pytest.raises(vol.Invalid, match="name cannot be empty"):
        await _create(hass, name="   ")

    assert _persons(hass) == before


async def test_a_new_name_keeps_the_rest(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
    users: dict[str, User],
) -> None:
    """Anne marries: a new name, the same user, phones, picture and entity ID."""
    await async_change(hass, DOMAIN, "update", ANNE, name="Anne de Vries")

    assert hass.states.get(ANNE).name == "Anne de Vries"
    assert entity_registry.async_get_entity_id(DOMAIN, DOMAIN, "anne") == ANNE
    assert (await async_stored(hass, hass_storage, DOMAIN))["anne"] == {
        "id": "anne",
        "name": "Anne de Vries",
        "user_id": users["anne"].id,
        "device_trackers": [PHONE, WATCH],
        "picture": "/local/anne.jpg",
    }


async def test_device_trackers_replace_the_ones_there(hass: HomeAssistant) -> None:
    """The list given is the list the person has: the watch is off it."""
    await async_change(hass, DOMAIN, "update", ANNE, device_trackers=[PHONE])

    assert _persons(hass)["anne"]["device_trackers"] == [PHONE]
    assert hass.states.get(ANNE).attributes["device_trackers"] == [PHONE]


async def test_null_unlinks_the_user_and_takes_the_picture_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Stored as `null`, the way the person dialog stores a person without."""
    await async_change(hass, DOMAIN, "update", ANNE, user_id=None, picture=None)

    stored = (await async_stored(hass, hass_storage, DOMAIN))["anne"]
    assert stored["user_id"] is None
    assert stored["picture"] is None
    assert stored["device_trackers"] == [PHONE, WATCH]


async def test_linking_another_user(
    hass: HomeAssistant, users: dict[str, User]
) -> None:
    """A user nobody has can be linked, and the person's own one again too."""
    await async_change(hass, DOMAIN, "update", ANNE, user_id=users["anne"].id)
    await async_change(hass, DOMAIN, "update", ANNE, user_id=users["sam"].id)

    assert _persons(hass)["anne"]["user_id"] == users["sam"].id


@pytest.mark.parametrize(
    ("data", "error"),
    [
        ({"user_id": "grandma"}, r"Grandma is already linked to Grandma"),
        ({"user_id": "supervisor"}, r"Supervisor is a user Home Assistant made"),
        ({"device_trackers": ["device_tracker.gone"]}, r"no device tracker"),
        ({"name": "  "}, r"name cannot be empty"),
    ],
)
async def test_a_change_that_breaks_a_rule_changes_nothing(
    hass: HomeAssistant,
    users: dict[str, User],
    data: dict[str, Any],
    error: str,
) -> None:
    """Refused before anything is stored, and said why."""
    if "user_id" in data:
        data = {"user_id": users[data["user_id"]].id}
    before = _persons(hass)

    with pytest.raises((HomeAssistantError, vol.Invalid), match=error):
        await async_change(hass, DOMAIN, "update", ANNE, **data)

    assert _persons(hass) == before


async def test_one_user_for_many_persons_is_refused(
    hass: HomeAssistant, users: dict[str, User]
) -> None:
    """A user is linked to one person only, so not to two at once."""
    await _create(hass, name="Sam")
    before = _persons(hass)

    with pytest.raises(ServiceValidationError, match="linked to one person only"):
        await async_change(
            hass, DOMAIN, "update", [ANNE, "person.sam"], user_id=users["sam"].id
        )

    assert _persons(hass) == before


async def test_many_change_together(hass: HomeAssistant) -> None:
    """The same picture for both, each keeping the rest of what it has."""
    await _create(hass, name="Sam", device_trackers=[NEW_PHONE])

    await async_change(
        hass, DOMAIN, "update", [ANNE, "person.sam"], picture="/local/family.jpg"
    )

    persons = _persons(hass)
    assert {person["picture"] for person in persons.values()} == {"/local/family.jpg"}
    assert persons["anne"]["device_trackers"] == [PHONE, WATCH]


async def test_one_from_yaml_stops_all_of_them(hass: HomeAssistant) -> None:
    """Grandma is in YAML: neither changes, including Anne before her."""
    before = _persons(hass)

    with pytest.raises(
        ServiceValidationError, match=r"person\.grandma is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", [ANNE, GRANDMA], picture="/local/family.jpg"
        )

    assert _persons(hass) == before


async def test_asking_for_nothing_is_refused(hass: HomeAssistant) -> None:
    """At least one field, and the fields are named."""
    with pytest.raises(ServiceValidationError, match="Nothing to change"):
        await async_change(hass, DOMAIN, "update", ANNE)


async def test_a_guest_moves_out(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    users: dict[str, User],
) -> None:
    """The person goes, with its entity. Their user account stays."""
    await _create(hass, name="Guest", user_id=users["sam"].id)

    await hass.services.async_call(
        DOMAIN, "delete", {ATTR_ENTITY_ID: "person.guest"}, blocking=True
    )
    await hass.async_block_till_done()

    assert hass.states.get("person.guest") is None
    assert entity_registry.async_get("person.guest") is None
    assert all(person["name"] != "Guest" for person in _persons(hass).values())
    assert await hass.auth.async_get_user(users["sam"].id) is not None


async def test_delete_refuses_one_from_yaml_and_keeps_the_rest(
    hass: HomeAssistant,
) -> None:
    """Grandma late in the list keeps Anne before her."""
    with pytest.raises(HomeAssistantError, match="set up in YAML"):
        await hass.services.async_call(
            DOMAIN, "delete", {ATTR_ENTITY_ID: [ANNE, GRANDMA]}, blocking=True
        )
    await hass.async_block_till_done()

    assert "anne" in _persons(hass)
    assert hass.states.get(ANNE) is not None
    assert hass.states.get(GRANDMA) is not None


@pytest.mark.usefixtures("hass_owner_user")
@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("create", {"name": "Sneaky"}),
        ("update", {ATTR_ENTITY_ID: ANNE, "name": "Sneaky"}),
        ("delete", {ATTR_ENTITY_ID: ANNE}),
    ],
)
async def test_only_an_admin_can(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """Who lives here is configuration, not everyday use."""
    context = await async_not_an_admin(hass)

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN, service, data, blocking=True, context=context
        )

    assert _persons(hass)["anne"]["name"] == "Anne"
    assert hass.states.get("person.sneaky") is None

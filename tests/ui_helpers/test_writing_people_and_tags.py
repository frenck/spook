"""Tests for the helper tools on persons and tags.

Persons and tags are kept the way UI helpers are, so the tools that make,
change and delete helpers take them too. Through Spook's own actions for
them, so an assistant meets the same rules an automation does.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import entity_registry as er, label_registry as lr
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.person.services import (
    create as create_person,
    delete as delete_person,
    update as update_person,
)
from custom_components.spook.ectoplasms.tag.services import (
    create as create_tag,
    update as update_tag,
)
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

_CREATE = "spook__create_helper"
_UPDATE = "spook__update_helper"
_DELETE = "spook__delete_helper"

PHONE = "device_tracker.anne_phone"
WATCH = "device_tracker.anne_watch"


@pytest.fixture
async def anne(hass: HomeAssistant) -> User:
    """Return the user Anne logs in with."""
    return await hass.auth.async_create_user("Anne")


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any], anne: User) -> None:
    """Set up Anne, made in the UI, a tag, the actions on both, and the tools."""
    for tracker in (PHONE, WATCH):
        hass.states.async_set(tracker, "home")

    hass_storage["person"] = {
        "key": "person",
        "version": 2,
        "data": {
            "items": [
                {
                    "id": "anne",
                    "name": "Anne",
                    "user_id": anne.id,
                    "device_trackers": [PHONE, WATCH],
                    "picture": None,
                }
            ]
        },
    }
    assert await async_setup_component(hass, "person", {})
    assert await async_setup_component(hass, "tag", {})
    await hass.async_block_till_done()

    for action in (
        create_person,
        update_person,
        delete_person,
        create_tag,
        update_tag,
    ):
        assert action.SpookService(hass).async_register()

    # Nothing in the dashboards, for the usages to look through.
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await async_set_up_spook_tools(hass)


async def test_create_a_person(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """A person comes from Spook's own action, like a toggle does."""
    result = await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        helper="person",
        options={"name": "Sam", "device_trackers": [WATCH]},
    )

    assert not result.error, result.data
    assert result.data["entity_ids"] == ["person.sam"]
    assert hass.states.get("person.sam").attributes["device_trackers"] == [WATCH]


async def test_create_a_person_meets_the_same_rules(
    hass: HomeAssistant, hass_admin_user: MockUser, anne: User
) -> None:
    """A user linked to Anne is not linked to another person by a tool either."""
    result = await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        helper="person",
        options={"name": "Sam", "user_id": anne.id},
    )

    assert result.error
    assert "Anne is already linked to Anne" in result.data["error"]
    assert hass.states.get("person.sam") is None


async def test_create_a_tag(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """A tag, its entity named after it, stored by the ID on the sticker."""
    result = await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        helper="tag",
        options={"name": "Front door", "tag_id": "04-91-5c-22"},
    )

    assert not result.error, result.data
    assert result.data["entity_ids"] == ["tag.front_door"]
    assert result.data["collection_id"] == "04-91-5c-22"


async def test_update_a_person_keeps_the_rest(
    hass: HomeAssistant, hass_admin_user: MockUser, anne: User
) -> None:
    """A new name, and the user and device trackers stay."""
    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="person.anne",
        options={"name": "Anne de Vries"},
    )

    assert not result.error, result.data
    assert result.data["changed"] == ["name"]
    stored = async_get_storage_collection(hass, "person").data["anne"]
    assert stored["user_id"] == anne.id
    assert stored["device_trackers"] == [PHONE, WATCH]


@pytest.mark.parametrize("target", ["label_id", "entity_id", "area_id"])
async def test_update_takes_only_the_settings_of_a_person(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_registry: er.EntityRegistry,
    target: str,
) -> None:
    """A label in options would reach every person with it, so it is refused.

    The update action is an entity action: Home Assistant adds whatever a
    label, area or entity ID in its data reaches to the one asked for.
    """
    await async_call_tool(
        hass, _CREATE, hass_admin_user, helper="person", options={"name": "Sam"}
    )
    family = lr.async_get(hass).async_create("Family")
    for person in ("person.anne", "person.sam"):
        entity_registry.async_update_entity(person, labels={family.label_id})
    reaches = {
        "label_id": family.label_id,
        "entity_id": "person.sam",
        "area_id": "living_room",
    }

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="person.anne",
        options={"picture": "/local/family.jpg", target: reaches[target]},
    )

    assert result.error
    assert f"{target} is not a setting of a person" in result.data["error"]
    persons = async_get_storage_collection(hass, "person").data.values()
    assert all(person["picture"] is None for person in persons)


async def test_update_refuses_a_disabled_person(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_registry: er.EntityRegistry
) -> None:
    """Its action leaves out what is not running, so it says so, not "updated"."""
    entity_registry.async_update_entity(
        "person.anne", disabled_by=er.RegistryEntryDisabler.USER
    )
    await hass.async_block_till_done()

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="person.anne",
        options={"name": "Anne de Vries"},
    )

    assert result.error
    assert "person.anne is disabled" in result.data["error"]
    assert async_get_storage_collection(hass, "person").data["anne"]["name"] == "Anne"


async def test_update_a_person_meets_the_same_rules(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A device tracker that is not there is refused, and nothing changes."""
    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="person.anne",
        options={"device_trackers": ["device_tracker.gone"]},
    )

    assert result.error
    assert "no device tracker device_tracker.gone" in result.data["error"]
    stored = async_get_storage_collection(hass, "person").data["anne"]
    assert stored["device_trackers"] == [PHONE, WATCH]


async def test_update_a_tag_renames_its_entity(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_registry: er.EntityRegistry
) -> None:
    """The name of a tag is on its entity, and the change says so."""
    await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        helper="tag",
        options={"name": "Front door", "tag_id": "04-91-5c-22"},
    )

    result = await async_call_tool(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="tag.front_door",
        options={"name": "Voordeur"},
    )

    assert not result.error, result.data
    assert result.data["changed"] == ["name"]
    assert entity_registry.async_get("tag.front_door").name == "Voordeur"


async def test_delete_a_person(
    hass: HomeAssistant, hass_admin_user: MockUser, anne: User
) -> None:
    """Confirmed, the person goes, and the user account stays."""
    listed = await async_call_tool(
        hass, _DELETE, hass_admin_user, entity_id="person.anne"
    )
    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        entity_id="person.anne",
        confirm=listed.data["confirm"],
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert hass.states.get("person.anne") is None
    assert "anne" not in async_get_storage_collection(hass, "person").data
    assert await hass.auth.async_get_user(anne.id) is not None


async def test_delete_a_tag(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_registry: er.EntityRegistry
) -> None:
    """Confirmed, the tag goes, and its entity with it."""
    await async_call_tool(
        hass,
        _CREATE,
        hass_admin_user,
        helper="tag",
        options={"name": "Front door", "tag_id": "04-91-5c-22"},
    )

    listed = await async_call_tool(
        hass, _DELETE, hass_admin_user, entity_id="tag.front_door"
    )
    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        entity_id="tag.front_door",
        confirm=listed.data["confirm"],
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert "04-91-5c-22" not in async_get_storage_collection(hass, "tag").data
    assert entity_registry.async_get("tag.front_door") is None

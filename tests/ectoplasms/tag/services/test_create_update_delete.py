"""Tests for the tag.create, tag.update and tag.delete actions.

A house with one tag on the garage door, scanned before. A tag keeps its
name on its entity, not where it is stored: these pin that the actions
leave both the way the Tags page does.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
import voluptuous as vol

from homeassistant.components.tag import DOMAIN, async_scan_tag
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.tag.services import create, delete, update
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.stored_helper_helpers import async_change, async_not_an_admin, async_stored

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er

pytestmark = pytest.mark.usefixtures("spook_translations")

GARAGE = "tag.garage_door"
GARAGE_ID = "04-a2-3b-7f"
SCANNED = "2026-12-01T08:00:00+00:00"


@pytest.fixture(autouse=True)
async def house(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """Set up the garage door tag, named the way the Tags page names it."""
    hass_storage[DOMAIN] = {
        "key": DOMAIN,
        "version": 1,
        "minor_version": 3,
        "data": {
            "items": [
                {
                    "id": GARAGE_ID,
                    "description": "On the inside of the garage door",
                    "last_scanned": SCANNED,
                }
            ]
        },
    }
    entity_registry.async_get_or_create(
        DOMAIN, DOMAIN, GARAGE_ID, suggested_object_id="garage_door"
    )
    entity_registry.async_update_entity(GARAGE, name="Garage door")

    assert await async_setup_component(hass, DOMAIN, {})
    await hass.async_block_till_done()

    for action in (create, update, delete):
        assert action.SpookService(hass).async_register()


async def _create(hass: HomeAssistant, **data: Any) -> dict[str, Any]:
    """Create a tag the way an automation does, and return the response."""
    response = await hass.services.async_call(
        DOMAIN, "create", data, blocking=True, return_response=True
    )
    await hass.async_block_till_done()
    assert isinstance(response, dict)
    return response


def _tags(hass: HomeAssistant) -> dict[str, dict[str, Any]]:
    """Return the tags as they are stored, by their tag ID."""
    return {
        tag_id: dict(tag)
        for tag_id, tag in async_get_storage_collection(hass, DOMAIN).data.items()
    }


def _name(entity_registry: er.EntityRegistry, entity_id: str) -> str | None:
    """Return the name a tag shows, which its entity keeps."""
    entry = entity_registry.async_get(entity_id)
    assert entry is not None
    return entry.name


async def test_the_front_door_sticker(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """A tag with the ID on the sticker, a name and a description, there to stay."""
    response = await _create(
        hass,
        tag_id="04-91-5c-22",
        name="Front door",
        description="The NFC sticker next to the front door",
    )

    assert response == {ATTR_ENTITY_ID: "tag.front_door", "tag_id": "04-91-5c-22"}
    assert hass.states.get("tag.front_door") is not None
    assert _name(entity_registry, "tag.front_door") == "Front door"

    # On disk without the name, which the entity keeps, the way Home
    # Assistant stores every tag, and sets it up from again after a restart.
    assert (await async_stored(hass, hass_storage, DOMAIN))["04-91-5c-22"] == {
        "id": "04-91-5c-22",
        "description": "The NFC sticker next to the front door",
    }


async def test_spaces_around_the_name_are_left_off(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The way the tag dialog saves a name, on create and on update."""
    await _create(hass, name=" Front door  ")

    assert _name(entity_registry, "tag.front_door") == "Front door"

    await async_change(hass, DOMAIN, "update", GARAGE, name="  Garage ")

    assert _name(entity_registry, GARAGE) == "Garage"


async def test_a_tag_without_an_id_gets_one_made_up(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The way the tag dialog has it, and the ID comes back to write on it."""
    response = await _create(hass, name="Bedside")

    assert response[ATTR_ENTITY_ID] == "tag.bedside"
    assert response["tag_id"] in _tags(hass)
    assert entity_registry.async_get("tag.bedside").unique_id == response["tag_id"]


async def test_an_id_that_is_taken_is_refused_and_renames_nothing(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Home Assistant would rename the tag that has it, and then refuse."""
    before = _tags(hass)

    with pytest.raises(ServiceValidationError, match="already is a tag with the ID"):
        await _create(hass, tag_id=GARAGE_ID, name="Shed")

    assert _tags(hass) == before
    assert _name(entity_registry, GARAGE) == "Garage door"


@pytest.mark.parametrize("data", [{}, {"name": "  "}])
async def test_a_tag_without_a_name_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """The tag dialog does not save one without a name either."""
    before = _tags(hass)

    with pytest.raises(vol.Invalid):
        await _create(hass, **data)

    assert _tags(hass) == before


async def test_a_new_name_keeps_the_rest(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """The name moves to the entity; the entity ID and description stay."""
    await async_change(hass, DOMAIN, "update", GARAGE, name="Garage")

    assert _name(entity_registry, GARAGE) == "Garage"
    assert hass.states.get(GARAGE).name == "Garage"
    assert entity_registry.async_get_entity_id(DOMAIN, DOMAIN, GARAGE_ID) == GARAGE
    assert (await async_stored(hass, hass_storage, DOMAIN))[GARAGE_ID] == {
        "id": GARAGE_ID,
        "description": "On the inside of the garage door",
        "last_scanned": SCANNED,
    }


async def test_a_new_description_keeps_the_name_it_was_given_since(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """A tag made since the start keeps its first name where it is stored.

    Home Assistant gives that to the entity again with every change, so the
    name given in the entity settings since would be lost.
    """
    await _create(hass, tag_id="04-91-5c-22", name="Front door")
    entity_registry.async_update_entity("tag.front_door", name="Voordeur")

    await async_change(hass, DOMAIN, "update", "tag.front_door", description="Inside")

    assert _name(entity_registry, "tag.front_door") == "Voordeur"
    assert _tags(hass)["04-91-5c-22"]["description"] == "Inside"


async def test_null_empties_the_description(hass: HomeAssistant) -> None:
    """Home Assistant has no way to take one away, so it is left empty."""
    await async_change(hass, DOMAIN, "update", GARAGE, description=None)

    assert _tags(hass)[GARAGE_ID]["description"] == ""


async def test_the_same_again_is_not_written(hass: HomeAssistant) -> None:
    """Nothing changes, so nothing is stored, and nobody is told it changed."""
    changes: list[str] = []

    async def _told(change_type: str, item_id: str, _: dict[str, Any]) -> None:
        changes.append(f"{change_type} {item_id}")

    async_get_storage_collection(hass, DOMAIN).async_add_listener(_told)

    await async_change(
        hass,
        DOMAIN,
        "update",
        GARAGE,
        name="Garage door",
        description="On the inside of the garage door",
    )

    assert not changes


async def test_the_name_it_shows_already_is_not_written(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """A tag nobody named shows its tag ID: that same name changes nothing.

    Another name does, and is the tag's own from then on.
    """
    await async_scan_tag(hass, "aa-bb", None)
    await hass.async_block_till_done()
    changes: list[str] = []

    async def _told(change_type: str, item_id: str, _: dict[str, Any]) -> None:
        changes.append(f"{change_type} {item_id}")

    async_get_storage_collection(hass, DOMAIN).async_add_listener(_told)

    await async_change(hass, DOMAIN, "update", "tag.aa_bb", name="Tag aa-bb")

    assert not changes
    assert _name(entity_registry, "tag.aa_bb") is None

    await async_change(hass, DOMAIN, "update", "tag.aa_bb", name="Mailbox")

    assert changes == ["updated aa-bb"]
    assert _name(entity_registry, "tag.aa_bb") == "Mailbox"


async def test_many_change_together(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The same description for both, each keeping its own name."""
    await _create(hass, tag_id="04-91-5c-22", name="Front door")

    await async_change(
        hass, DOMAIN, "update", [GARAGE, "tag.front_door"], description="Doors"
    )

    assert {tag["description"] for tag in _tags(hass).values()} == {"Doors"}
    assert _name(entity_registry, GARAGE) == "Garage door"
    assert _name(entity_registry, "tag.front_door") == "Front door"


async def test_one_that_fails_puts_the_others_back(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The garage door is changed first, then the shed fails.

    The garage door gets its name back on its entity, and its description
    where it is stored: all of them change, or none.
    """
    shed_id = (await _create(hass, name="Shed"))["tag_id"]
    before = dict(_tags(hass)[GARAGE_ID])
    failed: list[str] = []

    async def _fail_once_on_the_shed(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == shed_id and not failed:
            failed.append(item_id)
            raise HomeAssistantError(item_id)

    async_get_storage_collection(hass, DOMAIN).async_add_listener(
        _fail_once_on_the_shed
    )

    with pytest.raises(HomeAssistantError, match=shed_id):
        await async_change(
            hass,
            DOMAIN,
            "update",
            [GARAGE, "tag.shed"],
            name="Door",
            description="A door",
        )

    assert _name(entity_registry, GARAGE) == "Garage door"
    assert _tags(hass)[GARAGE_ID] == before


async def test_a_tag_put_back_gets_no_description_it_did_not_have(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The attic is changed first, then the garage door fails.

    The attic had no description, and has none again: not an empty one.
    """
    attic_id = (await _create(hass, name="Attic"))["tag_id"]
    before = _tags(hass)[attic_id]
    failed: list[str] = []

    async def _fail_once_on_the_garage(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == GARAGE_ID and not failed:
            failed.append(item_id)
            raise HomeAssistantError(item_id)

    async_get_storage_collection(hass, DOMAIN).async_add_listener(
        _fail_once_on_the_garage
    )

    with pytest.raises(HomeAssistantError, match=GARAGE_ID):
        await async_change(
            hass, DOMAIN, "update", ["tag.attic", GARAGE], description="Up there"
        )

    assert _tags(hass)[attic_id] == before
    assert "description" not in _tags(hass)[attic_id]
    assert _name(entity_registry, "tag.attic") == "Attic"


async def test_a_tag_nobody_named_is_put_back_without_a_name(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """A tag added by scanning it has no name, and gets none from a put back.

    Its entity shows the tag ID instead. Given that as a name of its own, or
    stored with the tag, Home Assistant would put it back on the entity with
    every scan, over a name somebody gave it since.
    """
    await async_scan_tag(hass, "aa-bb", None)
    await hass.async_block_till_done()
    before = dict(_tags(hass)["aa-bb"])
    failed: list[str] = []

    async def _fail_once_on_the_garage(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == GARAGE_ID and not failed:
            failed.append(item_id)
            raise HomeAssistantError(item_id)

    async_get_storage_collection(hass, DOMAIN).async_add_listener(
        _fail_once_on_the_garage
    )

    with pytest.raises(HomeAssistantError, match=GARAGE_ID):
        await async_change(hass, DOMAIN, "update", ["tag.aa_bb", GARAGE], name="Door")

    assert _tags(hass)["aa-bb"] == before
    assert _name(entity_registry, "tag.aa_bb") is None
    assert _name(entity_registry, GARAGE) == "Garage door"


async def _fail_the_garage_then_put_back_the_mailbox(
    hass: HomeAssistant, while_put_back: Callable[[], None]
) -> None:
    """Rename the mailbox and the garage door, with the garage door failing.

    The mailbox, a tag nobody named, is written first, and put back after.
    `while_put_back` runs while the others are told it is put back.
    """
    await async_scan_tag(hass, "aa-bb", None)
    await hass.async_block_till_done()
    told: list[str] = []

    async def _listener(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        told.append(item_id)
        if item_id == GARAGE_ID and told.count(GARAGE_ID) == 1:
            raise HomeAssistantError(item_id)
        if item_id == "aa-bb" and told.count("aa-bb") == 2:  # noqa: PLR2004
            while_put_back()

    async_get_storage_collection(hass, DOMAIN).async_add_listener(_listener)

    with pytest.raises(HomeAssistantError, match=GARAGE_ID):
        await async_change(hass, DOMAIN, "update", ["tag.aa_bb", GARAGE], name="Door")


async def test_a_put_back_that_fails_still_gives_the_name_back(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Something told about the put back fails: the mailbox has no name again."""

    def _fail() -> None:
        message = "Not listening"
        raise HomeAssistantError(message)

    await _fail_the_garage_then_put_back_the_mailbox(hass, _fail)

    assert _name(entity_registry, "tag.aa_bb") is None


async def test_a_rename_during_the_put_back_stays(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Renamed while the others are told, that name is not this call's to undo."""
    await _fail_the_garage_then_put_back_the_mailbox(
        hass,
        lambda: entity_registry.async_update_entity("tag.aa_bb", name="Mailbox"),
    )

    assert _name(entity_registry, "tag.aa_bb") == "Mailbox"


async def test_asking_for_nothing_is_refused(hass: HomeAssistant) -> None:
    """At least one field, and the fields are named."""
    with pytest.raises(ServiceValidationError, match="name, description"):
        await async_change(hass, DOMAIN, "update", GARAGE)


async def test_delete_removes_the_tag_and_its_entity(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Gone from storage, the registry and the state machine."""
    await hass.services.async_call(
        DOMAIN, "delete", {ATTR_ENTITY_ID: GARAGE}, blocking=True
    )
    await hass.async_block_till_done()

    assert GARAGE_ID not in _tags(hass)
    assert entity_registry.async_get(GARAGE) is None
    assert hass.states.get(GARAGE) is None


async def test_one_that_is_not_there_deletes_none_of_them(
    hass: HomeAssistant,
) -> None:
    """Checked before anything goes: the garage door tag stays."""
    with pytest.raises(HomeAssistantError, match=r"tag\.gone not found"):
        await hass.services.async_call(
            DOMAIN, "delete", {ATTR_ENTITY_ID: [GARAGE, "tag.gone"]}, blocking=True
        )

    assert GARAGE_ID in _tags(hass)


@pytest.mark.usefixtures("hass_owner_user")
@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("create", {"name": "Sneaky"}),
        ("update", {ATTR_ENTITY_ID: GARAGE, "name": "Sneaky"}),
        ("delete", {ATTR_ENTITY_ID: GARAGE}),
    ],
)
async def test_only_an_admin_can(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    service: str,
    data: dict[str, Any],
) -> None:
    """Which tags there are is configuration, not everyday use."""
    context = await async_not_an_admin(hass)

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN, service, data, blocking=True, context=context
        )

    assert list(_tags(hass)) == [GARAGE_ID]
    assert _name(entity_registry, GARAGE) == "Garage door"

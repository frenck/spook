"""Tests for input_select.update, input_select.add_options and remove_options.

The shared base is tested in depth with the input number. These pin what is
the input select's own: its options, compared the way Home Assistant
compares an option, the same call twice changing nothing, and a select that
keeps one option at least.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.input_select import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.input_select.services import (
    add_options,
    remove_options,
    update,
)
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.helpers import entity_registry as er
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

ROOM = "input_select.room"
# Sorts after the room: refused last, so a call that went one by one would
# already have changed the room.
VISITORS = "input_select.visitors"
ROOMS = ["Living room", "Kitchen", "Bedroom"]


@pytest.fixture(autouse=True)
async def _selects(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up two room pickers made in the UI, one from YAML, and the actions."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [
            {"id": "room", "name": "Room", "options": list(ROOMS)},
            {
                "id": "visitors",
                "name": "Visitors",
                "options": ["Guest room"],
            },
        ],
        {"from_yaml": {"name": "From YAML", "options": ["One", "Two"]}},
        update,
        add_options,
        remove_options,
        minor_version=2,
    )


@pytest.fixture(name="writes")
def _writes(hass: HomeAssistant) -> list[str]:
    """Return the IDs of the input selects stored again from here on."""
    written: list[str] = []

    async def _listen(_change_type: str, item_id: str, _config: dict[str, Any]) -> None:
        written.append(item_id)

    async_get_storage_collection(hass, DOMAIN).async_add_listener(_listen)
    return written


def _options(hass: HomeAssistant, entity_id: str = ROOM) -> list[str]:
    """Return the options an input select has now."""
    return hass.states.get(entity_id).attributes["options"]


async def test_update_replaces_the_options_and_keeps_the_entity_id(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """All options, in the order given; a new name leaves the entity ID."""
    await async_change(
        hass, DOMAIN, "update", ROOM, name="Where", options=["Attic", "Cellar"]
    )

    assert _options(hass) == ["Attic", "Cellar"]
    assert entity_registry.async_get_entity_id(DOMAIN, DOMAIN, "room") == ROOM
    assert (await async_stored(hass, hass_storage, DOMAIN))["room"] == {
        "id": "room",
        "name": "Where",
        "options": ["Attic", "Cellar"],
    }


async def test_update_refuses_an_initial_option_it_does_not_have(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Home Assistant checks the select as a whole: nothing changes."""
    with pytest.raises(ServiceValidationError, match="not part of the options"):
        await async_change(hass, DOMAIN, "update", ROOM, initial="Attic")

    assert (await async_stored(hass, hass_storage, DOMAIN))["room"]["options"] == (
        ROOMS
    )


async def test_update_with_options_without_the_initial_one_drops_it(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Same as removing it: no longer an option, so no longer where it starts."""
    await async_change(hass, DOMAIN, "update", ROOM, initial="Kitchen")

    await async_change(hass, DOMAIN, "update", ROOM, options=["Attic", "Cellar"])

    assert (await async_stored(hass, hass_storage, DOMAIN))["room"] == {
        "id": "room",
        "name": "Room",
        "options": ["Attic", "Cellar"],
    }


async def test_update_with_new_options_and_a_new_initial_one_keeps_both(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """What the call asks for itself is not dropped."""
    await async_change(hass, DOMAIN, "update", ROOM, initial="Kitchen")

    await async_change(
        hass, DOMAIN, "update", ROOM, options=["Attic", "Cellar"], initial="Cellar"
    )

    stored = (await async_stored(hass, hass_storage, DOMAIN))["room"]
    assert (stored["options"], stored["initial"]) == (["Attic", "Cellar"], "Cellar")


async def test_null_takes_the_initial_option_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Without one, a restart picks up where the select was."""
    await async_change(hass, DOMAIN, "update", ROOM, initial="Kitchen", icon="mdi:sofa")

    await async_change(hass, DOMAIN, "update", ROOM, initial=None, icon=None)

    assert (await async_stored(hass, hass_storage, DOMAIN))["room"] == {
        "id": "room",
        "name": "Room",
        "options": ROOMS,
    }


async def test_add_puts_new_options_at_the_end_and_stores_them(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """In the order given; one it has already stays where it is."""
    await async_change(
        hass,
        DOMAIN,
        "add_options",
        ROOM,
        options=["Guest room", "Kitchen", "Office", "Guest room"],
    )

    assert _options(hass) == [*ROOMS, "Guest room", "Office"]
    assert (await async_stored(hass, hass_storage, DOMAIN))["room"]["options"] == [
        *ROOMS,
        "Guest room",
        "Office",
    ]


async def test_adding_twice_changes_nothing_the_second_time(
    hass: HomeAssistant, writes: list[str]
) -> None:
    """When the guest arrives twice, the room picker has one guest room."""
    await async_change(hass, DOMAIN, "add_options", ROOM, options="Guest room")
    await async_change(hass, DOMAIN, "add_options", ROOM, options="Guest room")

    assert _options(hass) == [*ROOMS, "Guest room"]
    assert writes == ["room"]


async def test_options_compare_exactly(hass: HomeAssistant) -> None:
    """The way `input_select.select_option` compares: case counts."""
    await async_change(hass, DOMAIN, "add_options", ROOM, options="kitchen")
    await async_change(hass, DOMAIN, "remove_options", ROOM, options="bedroom")

    assert _options(hass) == [*ROOMS, "kitchen"]


async def test_remove_takes_them_out_and_stores_it(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """The guest left: the guest room goes, the rest stays in order."""
    await async_change(hass, DOMAIN, "add_options", ROOM, options="Guest room")

    await async_change(hass, DOMAIN, "remove_options", ROOM, options=["Guest room"])

    assert _options(hass) == ROOMS
    assert (await async_stored(hass, hass_storage, DOMAIN))["room"]["options"] == (
        ROOMS
    )


async def test_removing_what_is_not_there_changes_nothing(
    hass: HomeAssistant, writes: list[str]
) -> None:
    """Not an error, and not a write: the same call twice is harmless."""
    await async_change(hass, DOMAIN, "remove_options", ROOM, options="Guest room")

    assert _options(hass) == ROOMS
    assert not writes


async def test_removing_every_option_is_refused_for_all_of_them(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A select needs an option. One left without stops the others too."""
    await async_change(hass, DOMAIN, "add_options", ROOM, options="Guest room")

    with pytest.raises(ServiceValidationError, match="without options"):
        await async_change(
            hass, DOMAIN, "remove_options", [ROOM, VISITORS], options="Guest room"
        )

    assert _options(hass) == [*ROOMS, "Guest room"]
    assert _options(hass, VISITORS) == ["Guest room"]
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["room"]["options"] == [*ROOMS, "Guest room"]


async def test_removing_the_initial_option_removes_it_as_initial(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Home Assistant refuses a select starting at an option it does not have."""
    await async_change(hass, DOMAIN, "update", ROOM, initial="Kitchen")

    await async_change(hass, DOMAIN, "remove_options", ROOM, options="Kitchen")

    assert (await async_stored(hass, hass_storage, DOMAIN))["room"] == {
        "id": "room",
        "name": "Room",
        "options": ["Living room", "Bedroom"],
    }


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a select made in the UI is stored where this can change it."""
    for service in ("update", "add_options", "remove_options"):
        with pytest.raises(
            ServiceValidationError, match=r"input_select\.from_yaml is set up in YAML"
        ):
            await async_change(
                hass, DOMAIN, service, "input_select.from_yaml", options="Three"
            )

    assert _options(hass, "input_select.from_yaml") == ["One", "Two"]

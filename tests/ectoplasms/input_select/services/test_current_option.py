"""The option an input select is at, once Spook changes its options.

Home Assistant changes the options of a stored select and leaves it at the
option it was at, even one it no longer has: its state turns unknown.
`input_select.set_options` moves it to the first option instead. So do
Spook's actions.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_capture_events
import pytest

from homeassistant.components.input_select import DOMAIN
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.entity_component import DATA_INSTANCES

from custom_components.spook.ectoplasms.input_select.services import (
    add_options,
    remove_options,
    update,
)
from custom_components.spook.ui_helpers.managing import (
    async_get_storage_collection,
    with_changes,
)
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

ROOM = "input_select.room"


@pytest.fixture(autouse=True)
async def _room(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up a room picker made in the UI, at the guest room."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [
            {
                "id": "room",
                "name": "Room",
                "options": ["Guest room", "Living room", "Kitchen"],
            }
        ],
        {},
        update,
        add_options,
        remove_options,
        minor_version=2,
    )
    assert hass.states.get(ROOM).state == "Guest room"


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("remove_options", {"options": ["Guest room"]}),
        ("update", {"options": ["Living room", "Kitchen"]}),
    ],
)
async def test_the_option_it_was_at_gone_moves_it_to_the_first(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """The first option that remains, with the new options: never unknown.

    One state change brings both. An unknown in between is a state change
    an automation can trigger on.
    """
    changes = async_capture_events(hass, EVENT_STATE_CHANGED)

    await async_change(hass, DOMAIN, service, ROOM, **data)

    assert [
        (change.data["new_state"].state, change.data["new_state"].attributes["options"])
        for change in changes
        if change.data["entity_id"] == ROOM
    ] == [("Living room", ["Living room", "Kitchen"])]


async def test_not_stored_leaves_it_where_it_was(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Refused by Home Assistant while storing: nothing moved, nothing published."""
    collection = async_get_storage_collection(hass, DOMAIN)

    async def _refuse(_item_id: str, _updates: dict[str, Any]) -> None:
        raise HomeAssistantError(DOMAIN)

    monkeypatch.setattr(collection, "async_update_item", _refuse)

    with pytest.raises(HomeAssistantError):
        await async_change(hass, DOMAIN, "remove_options", ROOM, options="Guest room")

    entity = hass.data[DATA_INSTANCES][DOMAIN].get_entity(ROOM)
    entity.async_write_ha_state()
    state = hass.states.get(ROOM)
    assert state.state == "Guest room"
    assert state.attributes["options"] == ["Guest room", "Living room", "Kitchen"]


@pytest.mark.parametrize(
    ("service", "data"),
    [
        ("remove_options", {"options": ["Kitchen"]}),
        ("add_options", {"options": ["Attic"]}),
        ("update", {"options": ["Kitchen", "Guest room"]}),
    ],
)
async def test_the_option_it_is_at_still_there_stays(
    hass: HomeAssistant, service: str, data: dict[str, Any]
) -> None:
    """Only a select that lost its option moves; this one keeps it."""
    await async_change(hass, DOMAIN, service, ROOM, **data)

    assert hass.states.get(ROOM).state == "Guest room"


async def test_put_back_goes_back_to_the_option_it_was_at(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """The room moved off the guest room; refused later, it is back on it.

    While the room is written, something else leaves the visitors select
    with the guest room only: removing it is refused, and the room is put
    back, options and the option it was at, each as one state change.
    """
    collection = async_get_storage_collection(hass, DOMAIN)
    await collection.async_create_item(
        {"name": "Visitors", "options": ["Guest room", "Attic"]}
    )
    await hass.async_block_till_done()

    async def _leave_the_guest_room_only(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == "room" and collection.data["visitors"]["options"] != [
            "Guest room"
        ]:
            await collection.async_update_item(
                "visitors",
                with_changes(collection.data["visitors"], {"options": ["Guest room"]}),
            )

    collection.async_add_listener(_leave_the_guest_room_only)
    changes = async_capture_events(hass, EVENT_STATE_CHANGED)

    with pytest.raises(ServiceValidationError, match="without options"):
        await async_change(
            hass,
            DOMAIN,
            "remove_options",
            [ROOM, "input_select.visitors"],
            options="Guest room",
        )

    assert [
        (change.data["new_state"].state, change.data["new_state"].attributes["options"])
        for change in changes
        if change.data["entity_id"] == ROOM
    ] == [
        ("Living room", ["Living room", "Kitchen"]),
        ("Guest room", ["Guest room", "Living room", "Kitchen"]),
    ]
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["room"]["options"] == ["Guest room", "Living room", "Kitchen"]

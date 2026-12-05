"""Tests for the vacuum.get_segments action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceNotSupported, Unauthorized
from homeassistant.helpers import area_registry as ar
import pytest

from tests.ectoplasms.vacuum.segment_helpers import (
    DOWNSTAIRS,
    HANDHELD,
    UPSTAIRS,
    async_set_up_robots,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant


async def _get(
    hass: HomeAssistant, entity_id: str | list[str], context: Context | None = None
) -> dict[str, Any]:
    """Get the segments, and return what was handed back, per vacuum."""
    return await hass.services.async_call(  # type: ignore[return-value]
        "vacuum",
        "get_segments",
        {"entity_id": entity_id},
        blocking=True,
        return_response=True,
        context=context,
    )


def _area_id(hass: HomeAssistant, name: str) -> str:
    """Return the ID of an area, by its name."""
    area = ar.async_get(hass).async_get_area_by_name(name)
    assert area is not None
    return area.id


async def test_the_rooms_with_the_areas_they_stand_for(hass: HomeAssistant) -> None:
    """Test each segment comes with its name, group and the areas mapped to it."""
    await async_set_up_robots(hass)
    kitchen = _area_id(hass, "Kitchen")
    living = _area_id(hass, "Living room")
    dining = _area_id(hass, "Dining room")

    response = await _get(hass, DOWNSTAIRS)

    assert response[DOWNSTAIRS] == {
        "segments": [
            {"id": "1", "name": "Kitchen", "group": None, "area_ids": [kitchen]},
            {"id": "2", "name": "Living room", "group": None, "area_ids": [living]},
            {
                "id": "3",
                "name": "Hallway",
                "group": "Ground floor",
                "area_ids": [living, dining],
            },
        ],
        "area_mapping": {kitchen: ["1"], living: ["2", "3"], dining: ["3"]},
    }


async def test_a_vacuum_never_mapped(hass: HomeAssistant) -> None:
    """Test a vacuum whose rooms were never mapped says so, with its rooms."""
    await async_set_up_robots(hass)

    response = await _get(hass, UPSTAIRS)

    assert response[UPSTAIRS] == {
        "segments": [{"id": "a", "name": "Bedroom", "group": None, "area_ids": []}],
        "area_mapping": None,
    }


async def test_a_room_no_longer_on_the_map(hass: HomeAssistant) -> None:
    """Test the rooms are the vacuum's, the mapping the one Home Assistant keeps.

    A room the vacuum dropped is not listed, and stays in the mapping until
    the mapping is set up again.
    """
    robots = await async_set_up_robots(hass)
    robots[DOWNSTAIRS].segments = robots[DOWNSTAIRS].segments[:1]

    answer = (await _get(hass, DOWNSTAIRS))[DOWNSTAIRS]

    assert [segment["id"] for segment in answer["segments"]] == ["1"]
    assert answer["area_mapping"][_area_id(hass, "Dining room")] == ["3"]


async def test_the_same_as_the_mapping_dialog(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the segments are what the dialog mapping them to areas is told."""
    await async_set_up_robots(hass)

    response = await _get(hass, [DOWNSTAIRS, UPSTAIRS])
    for entity_id in (DOWNSTAIRS, UPSTAIRS):
        client = await hass_ws_client(hass)
        await client.send_json_auto_id(
            {"type": "vacuum/get_segments", "entity_id": entity_id}
        )
        dialog = (await client.receive_json())["result"]["segments"]

        assert [
            {key: segment[key] for key in ("id", "name", "group")}
            for segment in response[entity_id]["segments"]
        ] == dialog


async def test_a_vacuum_that_cannot_clean_by_room_is_refused(
    hass: HomeAssistant,
) -> None:
    """Test a vacuum without a map of rooms cannot be asked for one."""
    robots = await async_set_up_robots(hass)

    with pytest.raises(ServiceNotSupported):
        await _get(hass, HANDHELD)
    assert robots[HANDHELD].asked == 0


async def test_every_vacuum_leaves_out_one_without_rooms(
    hass: HomeAssistant,
) -> None:
    """Test asking all vacuums answers for the ones that clean by room."""
    await async_set_up_robots(hass)

    response = await _get(hass, "all")

    assert set(response) == {DOWNSTAIRS, UPSTAIRS}


@pytest.mark.usefixtures("hass_owner_user")
async def test_only_for_admins(hass: HomeAssistant) -> None:
    """Test a user who is not an admin is refused, like the websocket command.

    The owner is there first, or the user made here would be the owner.
    """
    robots = await async_set_up_robots(hass)
    user = await hass.auth.async_create_user("Guest", group_ids=["system-users"])

    with pytest.raises(Unauthorized):
        await _get(hass, DOWNSTAIRS, Context(user_id=user.id))
    assert robots[DOWNSTAIRS].asked == 0


async def test_an_admin_and_an_automation_may(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an admin may ask, and an automation, which has no user."""
    await async_set_up_robots(hass)

    as_admin = await _get(hass, DOWNSTAIRS, Context(user_id=hass_admin_user.id))
    as_automation = await _get(hass, DOWNSTAIRS, Context())

    assert as_admin == as_automation

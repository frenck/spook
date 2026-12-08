"""Tests for spook__vacuum_segments, which goes through vacuum.get_segments."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.vacuum import VacuumEntityFeature
from homeassistant.helpers import area_registry as ar
import pytest

from custom_components.spook.ectoplasms.vacuum.services import get_segments
from tests.ectoplasms.vacuum.segment_helpers import (
    DOWNSTAIRS,
    HANDHELD,
    UPSTAIRS,
    MappingRobot,
    async_set_up_robots,
)
from tests.controls.entity_settings_helpers import async_set_up_entities
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools, offered_tools

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Context, HomeAssistant

TOOL = "spook__vacuum_segments"


@pytest.fixture
async def robots(hass: HomeAssistant) -> None:
    """Set up the robots, the action and the tools."""
    await async_set_up_spook_tools(hass)
    await async_set_up_robots(hass)


@pytest.mark.usefixtures("robots")
async def test_every_vacuum_with_rooms(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the rooms of every vacuum that has them, with area names to say."""
    assert TOOL in offered_tools(hass)

    result = await async_call_tool(hass, TOOL, hass_admin_user)

    assert not result.error
    vacuums = result.data["vacuums"]
    assert set(vacuums) == {DOWNSTAIRS, UPSTAIRS}
    assert [
        (segment["name"], segment["areas"])
        for segment in vacuums[DOWNSTAIRS]["segments"]
    ] == [
        ("Kitchen", ["Kitchen"]),
        ("Living room", ["Living room"]),
        ("Hallway", ["Living room", "Dining room"]),
    ]
    assert vacuums[DOWNSTAIRS]["set_up"] is True
    assert vacuums[UPSTAIRS]["set_up"] is False
    # The IDs stay, for vacuum.clean_area.
    assert all(
        len(segment["area_ids"]) == len(segment["areas"])
        for segment in vacuums[DOWNSTAIRS]["segments"]
    )


@pytest.mark.usefixtures("robots")
async def test_one_vacuum(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test one vacuum, by its entity ID as a model writes it."""
    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=" Vacuum.Upstairs"
    )

    assert not result.error
    assert list(result.data["vacuums"]) == [UPSTAIRS]


@pytest.mark.usefixtures("robots")
@pytest.mark.parametrize(
    ("entity_id", "refusal"),
    [
        ("light.kitchen", "is not a vacuum"),
        ("vacuum.attic", "There is no vacuum vacuum.attic"),
        (HANDHELD, "vacuum.get_segments was refused"),
    ],
)
async def test_what_cannot_be_asked_is_said(
    hass: HomeAssistant, hass_admin_user: MockUser, entity_id: str, refusal: str
) -> None:
    """Test a vacuum that is not there, or has no rooms, is said so."""
    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=entity_id)

    assert result.error
    assert refusal in result.data["error"]


async def test_no_vacuum_cleans_by_room(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a home where no vacuum cleans by room gets told so."""
    await async_set_up_spook_tools(hass)
    handheld = MappingRobot("handheld", [], features=VacuumEntityFeature.START)
    await async_set_up_entities(hass, {"vacuum": [handheld]})
    assert get_segments.SpookService(hass).async_register()

    result = await async_call_tool(hass, TOOL, hass_admin_user)

    assert result.error
    assert "can clean by room" in result.data["error"]


@pytest.mark.usefixtures("robots")
async def test_the_tool_goes_as_the_user_who_asked(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the action is called in the context of the conversation."""
    contexts: list[Context] = []
    hass.bus.async_listen("call_service", lambda event: contexts.append(event.context))

    await async_call_tool(hass, TOOL, hass_admin_user)
    await hass.async_block_till_done()

    assert [context.user_id for context in contexts] == [hass_admin_user.id]


@pytest.mark.usefixtures("robots")
async def test_a_deleted_area_is_said_unknown(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a segment mapped to an area that is gone names it, not an empty list."""
    areas = ar.async_get(hass)
    kitchen = areas.async_get_area_by_name("Kitchen")
    assert kitchen is not None
    areas.async_delete(kitchen.id)
    await hass.async_block_till_done()

    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=DOWNSTAIRS)

    assert not result.error
    segment = result.data["vacuums"][DOWNSTAIRS]["segments"][0]
    assert segment["name"] == "Kitchen"
    assert segment["areas"] == []
    assert segment["unknown_areas"] == [kitchen.id]
    # A segment whose areas are all there says nothing about it.
    assert "unknown_areas" not in result.data["vacuums"][DOWNSTAIRS]["segments"][1]

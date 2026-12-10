"""Tests for the spook__order_floors and spook__order_areas tools.

A house with a ground floor, a first floor known as upstairs, and an
attic. The kitchen, the hall and the living room, known as the lounge, are
on the ground floor; the bedroom and the bathroom upstairs; the garden and
the shed on no floor.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import area_registry as ar, floor_registry as fr

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_FLOORS = "spook__order_floors"
_AREAS = "spook__order_areas"


@pytest.fixture
def house(hass: HomeAssistant) -> dict[str, str]:
    """Return the IDs of the floors, in the order they were made."""
    floor_registry = fr.async_get(hass)
    area_registry = ar.async_get(hass)

    ground = floor_registry.async_create("Ground floor", level=0)
    first = floor_registry.async_create("First floor", aliases={"Upstairs"}, level=1)
    attic = floor_registry.async_create("Attic", level=2)

    # Made mixed, the way a house grows: the list Home Assistant keeps has
    # the floors' areas in between each other.
    area_registry.async_create("Kitchen", floor_id=ground.floor_id)
    area_registry.async_create("Bedroom", floor_id=first.floor_id)
    area_registry.async_create("Garden")
    area_registry.async_create("Hall", floor_id=ground.floor_id)
    area_registry.async_create("Bathroom", floor_id=first.floor_id)
    area_registry.async_create(
        "Living room", aliases={"Lounge"}, floor_id=ground.floor_id
    )
    area_registry.async_create("Shed")
    return {
        "ground": ground.floor_id,
        "first": first.floor_id,
        "attic": attic.floor_id,
    }


def _floors(hass: HomeAssistant) -> list[str]:
    """Return the names of the floors, in their order."""
    return [floor.name for floor in fr.async_get(hass).async_list_floors()]


def _areas(hass: HomeAssistant) -> list[str]:
    """Return the names of all areas, in the one order Home Assistant keeps."""
    return [area.name for area in ar.async_get(hass).async_list_areas()]


@pytest.mark.usefixtures("house")
async def test_orders_the_floors(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the named floors go first, by name, alias or ID, in any case."""
    result = await call(_FLOORS, hass_admin_user, floors=["attic", "UPSTAIRS"])

    assert not result.error
    assert result.data["action"] == "ordered"
    assert _floors(hass) == ["Attic", "First floor", "Ground floor"]
    assert [row["name"] for row in result.data["order"]] == _floors(hass)
    assert [row["name"] for row in result.data["order_before"]] == [
        "Ground floor",
        "First floor",
        "Attic",
    ]


async def test_orders_floors_by_id(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test a floor is found by its ID too."""
    await call(_FLOORS, hass_admin_user, floors=[house["first"]])

    assert _floors(hass) == ["First floor", "Ground floor", "Attic"]


@pytest.mark.usefixtures("house")
async def test_an_order_that_is_so_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the same order twice: the second time nothing changes, and it says so."""
    floor_updates: list[object] = []
    hass.bus.async_listen(fr.EVENT_FLOOR_REGISTRY_UPDATED, floor_updates.append)

    first = await call(_FLOORS, hass_admin_user, floors=["Attic", "Ground floor"])
    second = await call(_FLOORS, hass_admin_user, floors=["Attic", "Ground floor"])
    await hass.async_block_till_done()

    assert first.data["action"] == "ordered"
    assert second.data["action"] == "nothing_to_change"
    assert "Nothing was changed" in second.data["note"]
    assert len(floor_updates) == 1


@pytest.mark.usefixtures("house")
async def test_refuses_an_unknown_floor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a floor that is not there changes nothing, and lists those that are."""
    result = await call(_FLOORS, hass_admin_user, floors=["Attic", "Cellar"])

    assert result.error
    assert "Cellar" in result.data["error"]
    assert "Ground floor, First floor, Attic" in result.data["error"]
    assert _floors(hass) == ["Ground floor", "First floor", "Attic"]


@pytest.mark.usefixtures("house")
async def test_refuses_a_floor_named_twice(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a floor named by its name and its alias is one floor named twice."""
    result = await call(
        _FLOORS, hass_admin_user, floors=["Upstairs", "Attic", "first floor"]
    )

    assert result.error
    assert "same floor" in result.data["error"]
    assert _floors(hass) == ["Ground floor", "First floor", "Attic"]


@pytest.mark.usefixtures("house")
async def test_refuses_an_alias_of_two_floors(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an alias two floors share is not guessed at."""
    floor_registry = fr.async_get(hass)
    for floor in list(floor_registry.async_list_floors())[:2]:
        floor_registry.async_update(floor.floor_id, aliases={"Main"})

    result = await call(_FLOORS, hass_admin_user, floors=["Main"])

    assert result.error
    assert "alias of more than one floor" in result.data["error"]
    # It changes the house, so it says it did not.
    assert result.data["error"].endswith("Nothing was changed.")


async def test_no_floors_to_order(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a house without floors says where to make them."""
    result = await call(_FLOORS, hass_admin_user, floors=["Attic"])

    assert result.error
    assert "spook__house_layout" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_orders_areas_within_their_floor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the named areas go first on their floor, the others keep their order.

    Each floor keeps the places it has in the one list: the bedroom and
    the bathroom, upstairs, and the areas on no floor stay where they were.
    """
    result = await call(_AREAS, hass_admin_user, areas=["Lounge", "hall"])

    assert not result.error
    assert result.data["action"] == "ordered"
    assert _areas(hass) == [
        "Living room",
        "Bedroom",
        "Garden",
        "Hall",
        "Bathroom",
        "Kitchen",
        "Shed",
    ]
    assert result.data["order"] == [
        {
            "floor_id": "ground_floor",
            "floor": "Ground floor",
            "areas": ["Living room", "Hall", "Kitchen"],
        }
    ]
    assert result.data["order_before"][0]["areas"] == ["Kitchen", "Hall", "Living room"]


@pytest.mark.usefixtures("house")
async def test_orders_areas_of_several_floors_per_floor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test areas of two floors, and of none, are each ordered among their own."""
    result = await call(
        _AREAS, hass_admin_user, areas=["Bathroom", "Shed", "Living room"]
    )

    assert not result.error
    assert {row["floor"]: row["areas"] for row in result.data["order"]} == {
        "First floor": ["Bathroom", "Bedroom"],
        None: ["Shed", "Garden"],
        "Ground floor": ["Living room", "Kitchen", "Hall"],
    }
    # Never to another floor.
    living = ar.async_get(hass).async_get_area_by_name("Living room")
    assert living is not None
    assert living.floor_id == "ground_floor"


@pytest.mark.usefixtures("house")
async def test_an_area_order_that_is_so_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test areas in their order already change nothing, and it says so."""
    before = _areas(hass)

    result = await call(_AREAS, hass_admin_user, areas=["Kitchen", "Hall"])

    assert result.data["action"] == "nothing_to_change"
    assert _areas(hass) == before


@pytest.mark.usefixtures("house")
async def test_refuses_an_unknown_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area that is not there changes nothing."""
    before = _areas(hass)

    result = await call(_AREAS, hass_admin_user, areas=["Hall", "Pantry"])

    assert result.error
    assert "No area is called Pantry" in result.data["error"]
    assert _areas(hass) == before


@pytest.mark.usefixtures("house")
async def test_refuses_an_area_named_twice(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area by its name and its alias is one area named twice."""
    result = await call(_AREAS, hass_admin_user, areas=["Living room", "Lounge"])

    assert result.error
    assert "same area" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_ordering_needs_a_user(hass: HomeAssistant, call: CallTool) -> None:
    """Test neither orders anything without a signed-in administrator."""
    floors = await call(_FLOORS, None, floors=["Attic"])
    areas = await call(_AREAS, None, areas=["Hall"])

    assert floors.error
    assert areas.error
    assert _floors(hass) == ["Ground floor", "First floor", "Attic"]

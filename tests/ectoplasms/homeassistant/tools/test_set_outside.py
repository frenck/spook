"""Tests for the spook__set_outside tool, and the tools that read it back.

A house with a garden floor, also known as the yard, and a ground floor.
The lawn is on the garden floor, the porch and the kitchen on the ground
floor. An area called Garden too, on no floor: a floor and an area share
that name. The porch and the kitchen are both known as the back.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import area_registry as ar, floor_registry as fr

import pytest

from custom_components.spook.base.settings import (
    async_get_settings,
    async_setup_settings,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_TOOL = "spook__set_outside"


def _without_credit(data: dict[str, Any]) -> dict[str, Any]:
    """Return an answer without the line that says Spook brought it."""
    return {key: value for key, value in data.items() if key != "credit"}


@pytest.fixture
async def house(hass: HomeAssistant) -> dict[str, str]:
    """Return the IDs of the floors and areas."""
    await async_setup_settings(hass)
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    garden = floors.async_create("Garden", aliases={"Yard", "Outdoors"})
    ground = floors.async_create("Ground floor", aliases={"Outdoors"})
    return {
        "garden_floor": garden.floor_id,
        "ground": ground.floor_id,
        "lawn": areas.async_create("Lawn", floor_id=garden.floor_id).id,
        "porch": areas.async_create(
            "Porch", floor_id=ground.floor_id, aliases={"Back"}
        ).id,
        "kitchen": areas.async_create(
            "Kitchen", floor_id=ground.floor_id, aliases={"Back"}
        ).id,
        "garden_area": areas.async_create("Garden").id,
    }


async def test_marks_a_floor_by_name(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test a floor by name marks it, and its areas are outside by it."""
    result = await call(_TOOL, hass_admin_user, floor="garden", outside=True)

    assert not result.error, result.data
    assert _without_credit(result.data) == {
        "kind": "floor",
        "floor_id": house["garden_floor"],
        "name": "Garden",
        "outside": True,
        "areas": [
            {
                "area_id": house["lawn"],
                "name": "Lawn",
                "outside": True,
                "outside_from": "floor",
            }
        ],
        "action": "changed",
    }
    settings = async_get_settings(hass)
    assert settings.outside_floors == {house["garden_floor"]}
    # The area of the same name is left alone: the floor was asked for.
    assert settings.outside_areas == frozenset()


async def test_marks_an_area_by_id_and_by_alias(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test an area by its ID, and a floor by an alias only it has."""
    result = await call(_TOOL, hass_admin_user, area=house["porch"], outside=True)

    assert not result.error, result.data
    assert _without_credit(result.data) == {
        "kind": "area",
        "area_id": house["porch"],
        "name": "Porch",
        "outside": True,
        "outside_from": "area",
        "action": "changed",
    }

    result = await call(_TOOL, hass_admin_user, floor="YARD", outside=True)
    assert not result.error, result.data
    assert result.data["floor_id"] == house["garden_floor"]

    settings = async_get_settings(hass)
    assert settings.outside_areas == {house["porch"]}
    assert settings.outside_floors == {house["garden_floor"]}


async def test_an_area_named_like_a_floor_is_the_area(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test the kind is the one asked for, never guessed from the name."""
    result = await call(_TOOL, hass_admin_user, area="Garden", outside=True)

    assert not result.error, result.data
    assert result.data["area_id"] == house["garden_area"]
    settings = async_get_settings(hass)
    assert settings.outside_areas == {house["garden_area"]}
    assert settings.outside_floors == frozenset()


@pytest.mark.parametrize(
    ("named", "matches"),
    [
        (("floor", "Outdoors"), "Garden, Ground floor"),
        (("area", "back"), "Kitchen, Porch"),
    ],
)
@pytest.mark.usefixtures("house")
async def test_a_name_of_more_than_one_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    named: tuple[str, str],
    matches: str,
) -> None:
    """Test a name several floors or areas answer to is refused, naming them."""
    kind, name = named
    result = await call(_TOOL, hass_admin_user, outside=True, **{kind: name})

    assert result.error
    assert f"more than one {kind}: {matches}" in result.data["error"]
    assert "Nothing was changed" in result.data["error"]
    settings = async_get_settings(hass)
    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == frozenset()


@pytest.mark.parametrize(
    "places",
    [
        {"floor": "Garden", "area": "Lawn"},
        {},
    ],
)
@pytest.mark.usefixtures("house")
async def test_one_floor_or_one_area(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    places: dict[str, str],
) -> None:
    """Test both or neither is refused, and nothing changes."""
    result = await call(_TOOL, hass_admin_user, outside=True, **places)

    assert result.error
    assert result.data["error"].startswith("Give a floor or an area, one of the two.")
    settings = async_get_settings(hass)
    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == frozenset()


@pytest.mark.parametrize(
    ("named", "known"),
    [
        (("floor", "Attic"), "Garden, Ground floor"),
        (("area", "Attic"), "Lawn, Porch, Kitchen, Garden"),
        # The ID of a floor is no area.
        (("area", "ground_floor"), "Lawn, Porch, Kitchen, Garden"),
    ],
)
@pytest.mark.usefixtures("house")
async def test_an_unknown_place_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    named: tuple[str, str],
    known: str,
) -> None:
    """Test a floor or area that is not there is refused, with the ones there are."""
    kind, name = named
    result = await call(_TOOL, hass_admin_user, outside=True, **{kind: name})

    assert result.error
    assert result.data["error"] == (
        f"No {kind} is called {name}, by ID, name or alias. The {kind}s there "
        f"are: {known}. Nothing was changed."
    )
    settings = async_get_settings(hass)
    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == frozenset()


async def test_already_so_changes_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test marking what already is says so, and taking back what is not too."""
    async_get_settings(hass).async_set_outside("area", house["porch"], outside=True)

    result = await call(_TOOL, hass_admin_user, area="Porch", outside=True)
    assert not result.error, result.data
    assert result.data["action"] == "nothing_to_change"
    assert result.data["note"] == "The area is that way already. Nothing was changed."

    result = await call(_TOOL, hass_admin_user, floor="Garden", outside=False)
    assert not result.error, result.data
    assert result.data["action"] == "nothing_to_change"
    assert async_get_settings(hass).outside_floors == frozenset()


async def test_an_area_taken_back_stays_outside_by_its_floor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test the answer says the area is still outside, and why."""
    settings = async_get_settings(hass)
    settings.async_set_outside("floor", house["garden_floor"], outside=True)
    settings.async_set_outside("area", house["lawn"], outside=True)

    result = await call(_TOOL, hass_admin_user, area="Lawn", outside=False)

    assert not result.error, result.data
    assert result.data["action"] == "changed"
    assert (result.data["outside"], result.data["outside_from"]) == (True, "floor")
    assert "still outside by its floor" in result.data["note"]
    assert settings.outside_areas == frozenset()

    # Asked again: nothing to change, and never "that way already", which
    # would claim it is not outside.
    result = await call(_TOOL, hass_admin_user, area="Lawn", outside=False)

    assert not result.error, result.data
    assert result.data["action"] == "nothing_to_change"
    assert (result.data["outside"], result.data["outside_from"]) == (True, "floor")
    assert result.data["note"] == (
        "The area is outside by its floor, not marked itself. To change that, "
        "take the floor back."
    )


@pytest.mark.usefixtures("house")
async def test_only_for_administrators(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    call: CallTool,
) -> None:
    """Test a user without admin rights marks nothing."""
    result = await call(_TOOL, hass_read_only_user, floor="Garden", outside=True)

    assert result.error
    assert async_get_settings(hass).outside_floors == frozenset()


async def test_the_readers_show_what_it_marked(
    hass_admin_user: MockUser,
    call: CallTool,
    house: dict[str, str],
) -> None:
    """Test spook__xray_overview, spook__describe and spook__manifest say so."""
    await call(_TOOL, hass_admin_user, floor="Garden", outside=True)
    await call(_TOOL, hass_admin_user, area="Porch", outside=True)

    overview = (await call("spook__xray_overview", hass_admin_user)).data
    floors = {floor["id"]: floor for floor in overview["floors"]}
    assert floors[house["garden_floor"]]["outside"] is True
    assert floors[house["ground"]]["outside"] is False
    areas = {
        area["id"]: (area["outside"], area["outside_from"])
        for area in [
            *(area for floor in overview["floors"] for area in floor["areas"]),
            *overview["areas_without_floor"],
        ]
    }
    assert areas == {
        house["lawn"]: (True, "floor"),
        house["porch"]: (True, "area"),
        house["kitchen"]: (False, None),
        house["garden_area"]: (False, None),
    }

    lawn = (await call("spook__describe", hass_admin_user, reference="Lawn")).data
    assert (lawn["outside"], lawn["outside_from"]) == (True, "floor")
    # The floor and the area called Garden share their ID too.
    garden = (
        await call(
            "spook__describe",
            hass_admin_user,
            reference=house["garden_floor"],
            kind="floor",
        )
    ).data
    assert garden["outside"] is True

    manifest = (await call("spook__manifest", hass_admin_user)).data
    by_floor = {floor["floor_id"]: floor for floor in manifest["floors"]}
    assert by_floor[house["garden_floor"]]["outside"] is True
    assert by_floor[house["ground"]]["outside"] is False
    assert {
        area["area_id"]: area["outside"]
        for floor in manifest["floors"]
        for area in floor["areas"]
    } == {
        house["lawn"]: True,
        house["porch"]: True,
        house["kitchen"]: False,
        house["garden_area"]: False,
    }

"""Tests for the one rule of what is outside, and the answers that carry it.

A house with a garden floor and a ground floor. The lawn and the shed are
on the garden floor, the porch and the kitchen on the ground floor, the
carport on no floor.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import area_registry as ar, floor_registry as fr

from custom_components.spook.base.settings import (
    async_get_settings,
    async_setup_settings,
)
from custom_components.spook.house.outside import async_outside, async_places
from custom_components.spook.house.things import (
    async_describe_area,
    async_describe_floor,
)
from custom_components.spook.house.tools import async_floors_and_areas

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture
async def house(hass: HomeAssistant) -> dict[str, str]:
    """Return the IDs of the floors and areas, with the garden and porch marked."""
    await async_setup_settings(hass)
    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    garden = floors.async_create("Garden floor", level=-1)
    ground = floors.async_create("Ground floor", level=0)
    ids = {
        "garden": garden.floor_id,
        "ground": ground.floor_id,
        "lawn": areas.async_create("Lawn", floor_id=garden.floor_id).id,
        "porch": areas.async_create("Porch", floor_id=ground.floor_id).id,
        "kitchen": areas.async_create("Kitchen", floor_id=ground.floor_id).id,
        "carport": areas.async_create("Carport").id,
        "shed": areas.async_create("Shed", floor_id=garden.floor_id).id,
    }
    settings = async_get_settings(hass)
    settings.async_set_outside("floor", ids["garden"], outside=True)
    settings.async_set_outside("area", ids["porch"], outside=True)
    # Marked itself, and on a floor marked too.
    settings.async_set_outside("area", ids["shed"], outside=True)
    return ids


async def test_the_rule(hass: HomeAssistant, house: dict[str, str]) -> None:
    """Test marked itself, by its floor, on no floor, and neither."""
    outside = async_outside(hass)

    assert outside.area_outside_from(house["porch"], house["ground"]) == "area"
    assert outside.area_outside_from(house["lawn"], house["garden"]) == "floor"
    # Marked itself goes first, also on a floor that is outside.
    assert outside.area_outside_from(house["shed"], house["garden"]) == "area"
    assert outside.area_outside_from(house["carport"], None) is None
    assert outside.area_outside_from(house["kitchen"], house["ground"]) is None

    assert outside.floor_is_outside(house["garden"])
    assert not outside.floor_is_outside(house["ground"])
    assert not outside.floor_is_outside(None)


async def test_an_area_on_no_floor_marked_itself(
    hass: HomeAssistant, house: dict[str, str]
) -> None:
    """Test an area on no floor is outside by itself alone."""
    async_get_settings(hass).async_set_outside("area", house["carport"], outside=True)

    assert async_outside(hass).area_fields(house["carport"], None) == {
        "outside": True,
        "outside_from": "area",
    }


async def test_an_id_left_from_before_matches_nothing(
    hass: HomeAssistant, house: dict[str, str]
) -> None:
    """Test an ID kept for a place removed while Spook was off is passed by."""
    async_get_settings(hass).async_set_outside("floor", "gone", outside=True)

    places = async_places(hass)

    assert [floor["id"] for floor in places["floors"]] == [
        house["garden"],
        house["ground"],
    ]
    assert all(area["floor"] != "gone" for area in places["areas"])


async def test_describe_carries_it(hass: HomeAssistant, house: dict[str, str]) -> None:
    """Test spook__describe of an area and a floor says if it is outside, and why."""
    lawn = async_describe_area(hass, house["lawn"], limit=10)
    porch = async_describe_area(hass, house["porch"], limit=10)
    kitchen = async_describe_area(hass, house["kitchen"], limit=10)

    assert (lawn["outside"], lawn["outside_from"]) == (True, "floor")
    assert (porch["outside"], porch["outside_from"]) == (True, "area")
    assert (kitchen["outside"], kitchen["outside_from"]) == (False, None)
    assert async_describe_floor(hass, house["garden"], limit=10)["outside"] is True
    assert async_describe_floor(hass, house["ground"], limit=10)["outside"] is False


async def test_the_manifest_carries_it(
    hass: HomeAssistant, house: dict[str, str]
) -> None:
    """Test spook__manifest says it of every floor and area, by the rule."""
    found = async_floors_and_areas(hass, limit=100)

    floors = {row["floor_id"]: row for row in found.floors}
    assert floors[house["garden"]]["outside"] is True
    assert floors[house["ground"]]["outside"] is False
    # The areas on no floor are no floor, and that group is no place outside.
    assert floors[None]["outside"] is False

    areas = {
        area["area_id"]: area["outside"]
        for row in found.floors
        for area in row["areas"]
    }
    assert areas == {
        house["lawn"]: True,
        house["shed"]: True,
        house["porch"]: True,
        house["kitchen"]: False,
        house["carport"]: False,
    }

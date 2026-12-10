"""Tests for finding areas, floors and labels by what a model calls them."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)

from custom_components.spook.search.place_names import (
    async_find_area_id,
    async_find_floor_id,
    async_find_label,
    async_find_place,
    async_match_area,
    async_match_floor,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_by_id_name_or_alias(hass: HomeAssistant) -> None:
    """Test a place is found by its ID, name or alias, case aside."""
    upstairs = fr.async_get(hass).async_create("Upstairs", aliases={"Boven"})
    attic = ar.async_get(hass).async_create("Attic", aliases={"Zolder"})
    safety = lr.async_get(hass).async_create("Safety")

    assert async_find_area_id(hass, attic.id) == attic.id
    assert async_find_area_id(hass, " attic ") == attic.id
    assert async_find_area_id(hass, "zolder") == attic.id
    assert async_find_area_id(hass, "Cellar") is None

    assert async_find_floor_id(hass, upstairs.floor_id) == upstairs.floor_id
    assert async_find_floor_id(hass, "BOVEN") == upstairs.floor_id
    assert async_find_floor_id(hass, "Roof") is None

    assert async_find_label(hass, "SAFETY") == safety
    assert async_find_label(hass, "Nope") is None


async def test_an_id_goes_before_another_place_name(hass: HomeAssistant) -> None:
    """Test a name or alias that is another place's ID does not take it over.

    Home Assistant allows it, and the place listed first would win.
    """
    area_registry = ar.async_get(hass)
    garden = area_registry.async_create("Garden")
    kitchen = area_registry.async_create("Kitchen")
    area_registry.async_update(garden.id, aliases={kitchen.id})

    floor_registry = fr.async_get(hass)
    attic = floor_registry.async_create("Attic")
    ground = floor_registry.async_create("Ground")
    floor_registry.async_update(attic.floor_id, aliases={ground.floor_id})

    # A label keeps its ID when it is renamed, so a name can be another's ID.
    label_registry = lr.async_get(hass)
    fire = label_registry.async_create("Fire")
    smoke = label_registry.async_create("Smoke")
    label_registry.async_update(smoke.label_id, name="Smoke alarm")
    label_registry.async_update(fire.label_id, name=smoke.label_id)

    assert async_find_area_id(hass, kitchen.id) == kitchen.id
    assert async_find_floor_id(hass, ground.floor_id) == ground.floor_id
    found = async_find_label(hass, smoke.label_id)
    assert found is not None
    assert found.label_id == smoke.label_id


async def test_an_id_in_any_case(hass: HomeAssistant) -> None:
    """Test the tools that change the house take an ID in any case too.

    Home Assistant looks an ID up as written, and the name of a place with
    a space in it is no match for its ID written in capitals.
    """
    ground = fr.async_get(hass).async_create("Ground floor")
    living = ar.async_get(hass).async_create("Living room")

    assert async_match_floor(hass, " GROUND_FLOOR ") == (ground, "id")
    assert async_match_area(hass, "Living_Room") == (living, "id")


async def test_find_place_says_the_id_and_name_or_why_not(hass: HomeAssistant) -> None:
    """Test a floor or area comes back as its ID and name, or with why not.

    One not there lists the ones there are. An alias of two is refused
    with both, rather than guessed.
    """
    upstairs = fr.async_get(hass).async_create("Upstairs", aliases={"Boven"})
    area_registry = ar.async_get(hass)
    attic = area_registry.async_create("Attic", aliases={"Loft"})
    area_registry.async_create("Garage", aliases={"Loft"})

    assert async_find_place(hass, "floor", "boven") == (
        upstairs.floor_id,
        "Upstairs",
    )
    assert async_find_place(hass, "area", attic.id) == (attic.id, "Attic")
    assert async_find_place(hass, "floor", "Cellar") == (
        "No floor is called Cellar, by ID, name or alias. The floors there "
        "are: Upstairs."
    )
    assert async_find_place(hass, "area", "Shed") == (
        "No area is called Shed, by ID, name or alias. The areas there are: "
        "Attic, Garage."
    )

    ambiguous = async_find_place(hass, "area", "loft")
    assert isinstance(ambiguous, str)
    assert "Attic, Garage" in ambiguous

    fr.async_get(hass).async_delete(upstairs.floor_id)
    assert async_find_place(hass, "floor", "Upstairs") == (
        "No floor is called Upstairs, by ID, name or alias. The floors there are: none."
    )

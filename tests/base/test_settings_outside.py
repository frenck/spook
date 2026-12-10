"""Tests for remembering which floors and areas somebody marked outside."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, floor_registry as fr
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from custom_components.spook.base.settings import (
    DATA_SETTINGS,
    OUTSIDE,
    SIGNAL_OUTSIDE_CHANGED,
    STORAGE_KEY,
    async_get_settings,
    async_setup_forgetting_what_is_removed,
    async_setup_settings,
)
from custom_components.spook.house.outside import async_outside

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


def _stored(outside: object) -> dict[str, Any]:
    """Return Spook's settings on disk, with this for what is outside."""
    return {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, OUTSIDE: outside},
    }


def _follow(hass: HomeAssistant) -> list[tuple[str, str]]:
    """Return the list every change of what is outside is added to."""
    heard: list[tuple[str, str]] = []

    @callback
    def _hear(kind: str, place_id: str) -> None:
        heard.append((kind, place_id))

    async_dispatcher_connect(hass, SIGNAL_OUTSIDE_CHANGED, _hear)
    return heard


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_nothing_is_outside_by_default(hass: HomeAssistant) -> None:
    """Test a Spook that was never told anything has nothing outside."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == frozenset()


async def test_what_is_outside_is_written_down_and_read_back(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a marked floor and area go to disk, and come back from it."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_outside("floor", "garden", outside=True)
    settings.async_set_outside("area", "porch", outside=True)
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"][OUTSIDE] == {
        "floors": ["garden"],
        "areas": ["porch"],
    }

    # Read from disk again, the way a restart does.
    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert settings.outside_floors == {"garden"}
    assert settings.outside_areas == {"porch"}


async def test_taking_the_last_one_back_takes_it_off_disk(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test nothing outside leaves no empty lists on disk."""
    hass_storage[STORAGE_KEY] = _stored({"floors": [], "areas": ["porch"]})
    await async_setup_settings(hass)

    async_get_settings(hass).async_set_outside("area", "porch", outside=False)
    await _write_it_down(hass, freezer)

    assert OUTSIDE not in hass_storage[STORAGE_KEY]["data"]


async def test_marking_what_already_is_changes_nothing(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the same mark twice is one save and one signal; a mark taken back is one."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    heard = _follow(hass)

    settings.async_set_outside("area", "porch", outside=True)
    settings.async_set_outside("area", "porch", outside=True)
    # Not there, so taking it back is no change either.
    settings.async_set_outside("floor", "garden", outside=False)
    await hass.async_block_till_done()

    assert heard == [("area", "porch")]

    await _write_it_down(hass, freezer)
    written = hass_storage[STORAGE_KEY]
    hass_storage.pop(STORAGE_KEY)

    settings.async_set_outside("area", "porch", outside=True)
    await _write_it_down(hass, freezer)

    assert written["data"][OUTSIDE]["areas"] == ["porch"]
    assert STORAGE_KEY not in hass_storage
    assert heard == [("area", "porch")]

    settings.async_set_outside("area", "porch", outside=False)
    await hass.async_block_till_done()
    assert heard == [("area", "porch"), ("area", "porch")]
    assert settings.outside_areas == frozenset()


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        (
            {"floors": ["garden", "", 7, None], "areas": ["porch", {"id": 1}]},
            ({"garden"}, {"porch"}, "Spook dropped 4 places outside it could not read"),
        ),
        (
            {"floors": "garden", "areas": ["porch"]},
            (set(), {"porch"}, "Spook could not read the floors that are outside"),
        ),
        (["garden"], (set(), set(), "Spook could not read what is outside")),
        ("garden", (set(), set(), "Spook could not read what is outside")),
    ],
)
async def test_what_makes_no_sense_is_dropped(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    stored: object,
    expected: tuple[set[str], set[str], str],
) -> None:
    """Test a damaged list keeps what it can read, says why, and sets up anyway."""
    floors, areas, logged = expected
    hass_storage[STORAGE_KEY] = _stored(stored)

    with caplog.at_level(logging.DEBUG):
        await async_setup_settings(hass)

    settings = async_get_settings(hass)
    assert settings.outside_floors == floors
    assert settings.outside_areas == areas
    assert logged in caplog.text


async def test_a_removed_area_and_floor_are_forgotten(hass: HomeAssistant) -> None:
    """Test both are forgotten once removed, and a new one by that name is not outside.

    An area's ID is a slug of its name: a new Garden gets the ID of the old.
    """
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    stop = async_setup_forgetting_what_is_removed(hass)

    floors = fr.async_get(hass)
    areas = ar.async_get(hass)
    yard = floors.async_create("Yard")
    garden = areas.async_create("Garden")
    porch = areas.async_create("Porch")
    settings.async_set_outside("floor", yard.floor_id, outside=True)
    settings.async_set_outside("area", garden.id, outside=True)
    settings.async_set_outside("area", porch.id, outside=True)

    floors.async_delete(yard.floor_id)
    areas.async_delete(garden.id)
    await hass.async_block_till_done()

    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == {porch.id}

    new_yard = floors.async_create("Yard")
    new_garden = areas.async_create("Garden", floor_id=new_yard.floor_id)
    await hass.async_block_till_done()
    stop()

    assert new_yard.floor_id == yard.floor_id
    assert new_garden.id == garden.id
    outside = async_outside(hass)
    assert not outside.floor_is_outside(new_yard.floor_id)
    assert outside.area_outside_from(new_garden.id, new_yard.floor_id) is None


async def test_what_was_removed_while_spook_was_off_is_forgotten_at_start(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a floor and area unknown at start are forgotten, on disk too.

    Removed while Spook was off, so no removal was heard. A new Garden made
    later gets the old ID, and must not come back outside by itself.
    """
    porch = ar.async_get(hass).async_create("Porch")
    hass_storage[STORAGE_KEY] = _stored(
        {"floors": ["yard"], "areas": ["garden", porch.id]}
    )
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    stop = async_setup_forgetting_what_is_removed(hass)
    await _write_it_down(hass, freezer)

    assert settings.outside_floors == frozenset()
    assert settings.outside_areas == {porch.id}
    assert hass_storage[STORAGE_KEY]["data"][OUTSIDE] == {
        "floors": [],
        "areas": [porch.id],
    }

    yard = fr.async_get(hass).async_create("Yard")
    garden = ar.async_get(hass).async_create("Garden", floor_id=yard.floor_id)
    await hass.async_block_till_done()
    stop()

    assert (yard.floor_id, garden.id) == ("yard", "garden")
    outside = async_outside(hass)
    assert not outside.floor_is_outside(yard.floor_id)
    assert outside.area_outside_from(garden.id, yard.floor_id) is None


async def test_a_changed_area_is_not_forgotten(hass: HomeAssistant) -> None:
    """Test only a removal forgets: a renamed or moved area stays outside."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    stop = async_setup_forgetting_what_is_removed(hass)

    garden = ar.async_get(hass).async_create("Garden")
    settings.async_set_outside("area", garden.id, outside=True)
    ar.async_get(hass).async_update(garden.id, name="Back garden")
    await hass.async_block_till_done()
    stop()

    assert settings.outside_areas == {garden.id}

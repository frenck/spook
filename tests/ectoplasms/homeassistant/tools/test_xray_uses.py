"""Tests for Spook's X-ray tool about what uses the things of a floor or room.

The home of `tests.xray.xray_usage_home`: upstairs the attic with a Zigbee
coordinator, a router and a motion sensor, and the kitchen with its lamp.
The shed is on no floor and has the plug. The access point is in no room.
The counts behind it are tested in `tests.xray.test_usage`, so these hold
what a model reads.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    floor_registry as fr,
)
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools.xray_uses import (
    SpookTool,
)
from custom_components.spook.xray.model import (
    DATA_XRAY,
    async_get_xray,
    async_overview,
)
from custom_components.spook.xray.usage import (
    DATA_XRAY_USAGE,
    async_get_xray_usage,
    async_impact,
    async_usage_counts,
)
from tests.xray.xray_problems_house import by_name
from tests.xray.xray_usage_home import async_set_up_home

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

USES = "spook__xray_uses"

CASES = Path(__file__).parents[3] / "xray" / "xray_usage_cases.json"

# The devices of the home, by name: what the panel's half of the cases reads.
DEVICES = (
    "coordinator",
    "router",
    "sensor",
    "lamp",
    "plug",
    "access_point",
    "client",
)

# The things upstairs: the coordinator, the router and the motion sensor in
# the attic, and the lamp in the kitchen.
UPSTAIRS = {"Coordinator", "Router", "Sensor", "Lamp"}


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def home(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> dict[str, str]:
    """Set up the home, with every kind of place that uses it."""
    return await async_set_up_home(hass, hass_storage, tmp_path)


async def _counts(hass: HomeAssistant) -> dict[str, Any]:
    """Return the counts the panel gets, to hold the answer against."""
    usages = await async_get_xray_usage(hass).async_usages()
    model = await async_get_xray(hass).async_index()
    return async_usage_counts(hass, model, usages)


def _names(things: list[dict[str, Any]]) -> set[str]:
    """Return the names of the things of an answer."""
    return {thing["name"] for thing in things}


def _all_things(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the things of an answer, used and found nowhere."""
    return [*data["things"], *data["found_nowhere"]["things"]]


async def test_the_whole_home(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test the whole home: every place, every thing, the most used first."""
    result = await call(USES, hass_admin_user)

    assert not result.error, result.data
    data = result.data
    counts = await _counts(hass)
    assert data["place"] == {"kind": "home", "id": None, "name": None}
    assert data["places"] == {"total": counts["places"], "kinds": counts["kinds"]}
    # Only a floor or an area is part of something bigger.
    assert "places_says" not in data

    # The plug and the client are one thing, and the access point in no
    # room belongs to the whole home.
    assert data["things_total"] == len(_all_things(data))
    assert "Client" not in _names(_all_things(data))
    assert {"Plug", "Access Point"} <= _names(_all_things(data))
    assert data["used"] == len(data["things"])
    assert data["found_nowhere"]["total"] == data["things_total"] - data["used"]

    # The most used first, the lamp named by more than anything.
    places = [thing["places"] for thing in data["things"]]
    assert places == sorted(places, reverse=True)
    lamp = data["things"][0]
    assert lamp == {
        "name": "Lamp",
        "device_id": home["lamp"],
        "area": "Kitchen",
        "places": counts["things"][home["lamp"]]["direct"]
        + counts["things"][home["lamp"]]["through"],
        "kinds": counts["things"][home["lamp"]]["kinds"],
    }
    # A hub used both ways: what is behind it never adds to its places.
    coordinator = next(
        thing for thing in data["things"] if thing["device_id"] == home["coordinator"]
    )
    counted = counts["things"][home["coordinator"]]
    assert coordinator["places"] == counted["direct"] + counted["through"]
    assert coordinator["behind"] == counts["behind"][home["coordinator"]]["places"]
    assert data["found_nowhere"]["hubs_used_through_behind"] == 1
    assert any(
        "Every light (automation: goes through many entities at once)" in said
        for said in data["not_read"]
    )


async def test_a_floor_by_name_and_by_alias(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test a floor holds the things of its rooms, and its own counts."""
    fr.async_get(hass).async_update(home["upstairs"], aliases={"Boven"})

    for value in ("upstairs", "Boven", home["upstairs"]):
        result = await call(USES, hass_admin_user, floor=value)
        assert not result.error, result.data
        data = result.data
        assert data["place"] == {
            "kind": "floor",
            "id": home["upstairs"],
            "name": "Upstairs",
        }
        assert _names(_all_things(data)) == UPSTAIRS
        assert data["things_total"] == len(UPSTAIRS)

    counted = (await _counts(hass))["floors"][home["upstairs"]]
    assert data["places"] == {
        "total": counted["direct"] + counted["through"],
        "direct": counted["direct"],
        "through": counted["through"],
        "kinds": counted["kinds"],
    }
    assert data["places_says"] == (
        "A place counted here can also use things on other floors or in other "
        "rooms, so the floors and rooms do not add up to the whole home."
    )


async def test_an_area_by_alias(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test an area holds only its own things, found by its alias."""
    result = await call(USES, hass_admin_user, area="cooking")

    assert not result.error, result.data
    data = result.data
    assert data["place"] == {"kind": "area", "id": home["kitchen"], "name": "Kitchen"}
    assert _names(_all_things(data)) == {"Lamp"}
    counted = (await _counts(hass))["areas"][home["kitchen"]]
    assert data["places"]["direct"] == counted["direct"]
    assert data["places"]["through"] == counted["through"]


async def test_the_floor_is_found_after_the_reads(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    home: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a floor removed or renamed while the usages are read counts as it is now."""
    floor_registry = fr.async_get(hass)
    garage = floor_registry.async_create("Garage").floor_id
    reader = async_get_xray_usage(hass)
    read_usages = reader.async_usages

    async def read_while_changing() -> Any:
        usages = await read_usages()
        if floor_registry.async_get_floor(garage) is not None:
            floor_registry.async_delete(garage)
            floor_registry.async_update(home["upstairs"], name="Boven")
        return usages

    monkeypatch.setattr(reader, "async_usages", read_while_changing)

    result = await call(USES, hass_admin_user, floor="Garage")
    assert result.error
    assert result.data["error"].startswith("No floor is called Garage")

    result = await call(USES, hass_admin_user, floor=home["upstairs"])
    assert not result.error, result.data
    assert result.data["place"]["name"] == "Boven"


@pytest.mark.usefixtures("home")
async def test_an_unknown_ambiguous_or_double_place_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what is not one place says why, and never guesses."""
    result = await call(USES, hass_admin_user, area="Cellar")
    assert result.error
    assert result.data["error"] == (
        "No area is called Cellar, by ID, name or alias. The areas there are: "
        "Attic, Kitchen, Shed."
    )

    result = await call(USES, hass_admin_user, floor="Roof")
    assert result.error
    assert "The floors there are: Upstairs." in result.data["error"]

    area_registry = ar.async_get(hass)
    for area_id in ("attic", "shed"):
        area_registry.async_update(area_id, aliases={"Loft"})
    result = await call(USES, hass_admin_user, area="loft")
    assert result.error
    # Read only: it says what matched, never that nothing was changed.
    assert result.data["error"] == (
        "loft is an alias of more than one area: Attic, Shed. Use the name "
        "of the area that is meant."
    )

    result = await call(USES, hass_admin_user, floor="Upstairs", area="Kitchen")
    assert result.error
    assert "one of the two" in result.data["error"]


@pytest.mark.usefixtures("home")
async def test_limit_cuts_both_lists_and_keeps_the_totals(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a limit cuts what is listed, never what is counted."""
    # A second thing nothing uses, next to the access point.
    dr.async_get(hass).async_get_or_create(
        config_entry_id=hass.config_entries.async_entries("shelly")[0].entry_id,
        identifiers={("shelly", "spare")},
        name="Spare",
    )
    whole = (await call(USES, hass_admin_user)).data
    result = await call(USES, hass_admin_user, limit=1)

    assert not result.error, result.data
    data = result.data
    assert len(data["things"]) == 1
    assert len(data["found_nowhere"]["things"]) == 1
    assert data["things"][0] == whole["things"][0]
    for key in ("things_total", "used"):
        assert data[key] == whole[key]
    assert data["found_nowhere"]["total"] == whole["found_nowhere"]["total"] > 1


async def test_found_nowhere_is_said_as_found_nowhere(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test found nowhere lists the things by name, and says it is not unused.

    The access point is in no room and nothing names it: found nowhere in
    the whole home, and not on any floor, though the plug behind it is used.
    Nor does a bulb nobody set up yet.
    A service, like the weather, lives nowhere: it is no thing at all.
    """
    registry = dr.async_get(hass)
    shelly = hass.config_entries.async_entries("shelly")[0].entry_id
    registry.async_get_or_create(
        config_entry_id=shelly, identifiers={("shelly", "bulb")}, name="Bulb"
    )
    registry.async_get_or_create(
        config_entry_id=shelly,
        identifiers={("shelly", "weather")},
        name="Weather",
        entry_type=dr.DeviceEntryType.SERVICE,
    )

    data = (await call(USES, hass_admin_user)).data
    nowhere = data["found_nowhere"]["things"]

    assert {thing["places"] for thing in nowhere} == {0}
    names = [thing["name"] for thing in nowhere]
    assert names == ["Access Point", "Bulb"]
    assert "Weather" not in _names(_all_things(data))
    access_point = next(thing for thing in nowhere if thing["name"] == "Access Point")
    assert access_point == {
        "name": "Access Point",
        "device_id": home["access_point"],
        "area": None,
        "places": 0,
        "kinds": {},
        "behind": 2,
    }
    # Part of the total, never beside it: the bulb is no hub.
    assert data["found_nowhere"]["total"] == len(names)
    assert data["found_nowhere"]["hubs_used_through_behind"] == 1
    assert data["found_nowhere_says"] == (
        "Found nowhere means I found no automation, script, scene, group, "
        "helper, template or dashboard that names it, or reaches it through "
        "its area, floor or label. It does not mean unused: people switch "
        "things by hand, by voice and from apps I do not read, and what lives "
        "outside Home Assistant, like Node-RED or AppDaemon, can use it too. "
        "I only show what I found. A hub I found nowhere can still be used "
        "through what is behind it: its `behind` says by how many places."
    )

    upstairs = (await call(USES, hass_admin_user, floor="Upstairs")).data
    assert "Access Point" not in _names(_all_things(upstairs))
    # Nothing it says asks for anything to go: X-ray only shows.
    for said in (data["found_nowhere_says"], SpookTool.description):
        for word in ("remove", "delete", "disable", "clean", "cannot"):
            assert word not in said.casefold()


def _add_cellar(hass: HomeAssistant, access_point: str) -> str:
    """Add a basement with a cellar, a boiler nothing names, and the access point.

    A room and a floor found nowhere: the boiler, and the access point,
    which nothing names itself but is found through the client behind it.
    Only for the cases: the home of the other tests stays as it is.
    """
    basement = fr.async_get(hass).async_create("Basement", level=-1)
    cellar = ar.async_get(hass).async_create("Cellar", floor_id=basement.floor_id)
    shelly = hass.config_entries.async_entries("shelly")[0].entry_id
    registry = dr.async_get(hass)
    boiler = registry.async_get_or_create(
        config_entry_id=shelly, identifiers={("shelly", "boiler")}, name="Boiler"
    ).id
    registry.async_update_device(boiler, area_id=cellar.id)
    registry.async_update_device(access_point, area_id=cellar.id)
    return boiler


async def test_the_room_page_counts_what_the_tool_says(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test every room and floor says the numbers the tool says, from the same home.

    `xray_usage_cases.json` holds this home's overview and counts, the way
    the panel gets them, and what the tool says for each room and floor.
    The panel's room and floor pages read the same file in
    `xray-uses-parity.test.ts`, so neither half can drift alone.
    """
    names = {home[key]: key.replace("_", " ").title() for key in DEVICES}
    names[_add_cellar(hass, home["access_point"])] = "Boiler"
    model = await async_get_xray(hass).async_index()
    overview = async_overview(hass, model)
    devices = {name: device_id for device_id, name in names.items()}
    cases = json.loads(CASES.read_text(encoding="utf-8"))

    assert by_name(json.loads(json.dumps(overview)), devices) == cases["overview"]
    assert (
        by_name(json.loads(json.dumps(await _counts(hass))), devices) == cases["counts"]
    )

    for kind, places in (("area", "rooms"), ("floor", "floors")):
        for place_id, expected in cases["expected"][places].items():
            result = await call(USES, hass_admin_user, **{kind: place_id})
            assert not result.error, result.data
            assert {
                "used": result.data["used"],
                "total": result.data["things_total"],
                "nowhere": result.data["found_nowhere"]["total"],
                "places": result.data["places"]["total"],
                "behind": result.data["found_nowhere"]["hubs_used_through_behind"],
            } == expected, place_id


async def test_a_hub_counts_behind_within_what_its_page_says(
    hass: HomeAssistant, home: dict[str, str]
) -> None:
    """Test the places behind a hub are among those its page says lean on it.

    The page of a hub, and the side of one picked in a room, says how many
    places lean on it: those that name something behind it in its own
    network, and those that name it. A room says "of those, through a device
    behind it", so that count can never be more. The same home as the cases.
    """
    _add_cellar(hass, home["access_point"])
    usages = await async_get_xray_usage(hass).async_usages()
    model = await async_get_xray(hass).async_index()
    counts = async_usage_counts(hass, model, usages)
    assert counts["behind"]

    for hub, behind in counts["behind"].items():
        impact = async_impact(hass, model, usages, device_id=hub)
        assert impact is not None
        own = {
            (kind, row["id"])
            for kind, rows in impact["behind"]["uses"].items()
            for row in rows
            if not row.get("another_network")
        }
        # Naming the hub is naming the device or one of its entities.
        names_hub = {
            (kind, row["id"])
            for kind, rows in impact["uses"].items()
            for row in rows
            if row["device"] or row["entities"]
        }
        total = own | names_hub
        assert behind["places"] == len(own), hub
        assert behind["places"] <= len(total), hub

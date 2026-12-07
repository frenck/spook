"""Tests for X-ray's Problems: what wants a look in the home, and where."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from datetime import timedelta
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.const import DOMAIN
from custom_components.spook.exclusions import IssueOwner, async_get_issue_owners
from custom_components.spook.xray import (
    CHANGED_PROBLEMS,
    DATA_XRAY,
    SIGNAL_XRAY_CHANGED,
    async_get_xray,
    async_overview,
)
from custom_components.spook.xray_problems import (
    LOW_AT_FROM,
    MARK_LOW,
    MARK_UNREACHABLE,
    PLACED_BY_NAMED,
    PLACED_BY_OWNER,
    REPAIRS_PAGE,
    NotFoundError,
    async_problems,
    thing_places,
    read_things,
)
from tests.xray_problems_house import EXPECTED, ProblemsHouse, by_name

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

CASES = Path(__file__).parent / "xray_problems_cases.json"

# What the panel's readers read of a device row. The rest, like the name
# Home Assistant gives an integration, is no business of a count.
_READ: tuple[str, ...] = (
    "id",
    "kind",
    "state",
    "battery",
    "battery_low",
    "twin_of",
    "same_as",
)


@pytest.fixture(autouse=True)
def stop_xray(hass: HomeAssistant) -> Iterator[None]:
    """Stop the model following the home, after the test."""
    yield
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


@pytest.fixture
async def house(hass: HomeAssistant) -> ProblemsHouse:
    """Return the home with every kind of problem, settled."""
    house = ProblemsHouse(hass)
    await hass.async_block_till_done()
    return house


def _issue(
    hass: HomeAssistant,
    domain: str,
    issue_id: str,
    *,
    owner: IssueOwner | None = None,
    **kwargs: Any,
) -> None:
    """File a repair, and note what it is about the way Spook's repairs do."""
    if owner is not None:
        async_get_issue_owners(hass)[issue_id] = owner
    ir.async_create_issue(
        hass,
        domain,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=kwargs.pop("translation_key", issue_id),
        **kwargs,
    )


async def _problems(hass: HomeAssistant, **scope: Any) -> dict[str, Any]:
    """Return what wants a look, as JSON says it."""
    model = await async_get_xray(hass).async_index()
    found = await async_problems(hass, model, **scope)
    return json.loads(json.dumps(found))


async def test_rooms_and_problems_count_the_same(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test every room counts what Rooms marks, from the home the panel reads.

    The heart of it: `xray_problems_cases.json` is this home's overview,
    and the panel's test reads it with `readHome` and `readRoom`. Both
    halves hold the same expected counts, so neither can drift alone.
    """
    model = await async_get_xray(hass).async_index()
    overview = async_overview(hass, model)
    cases = json.loads(CASES.read_text(encoding="utf-8"))

    named = by_name(overview, house.devices)
    assert [{field: row[field] for field in _READ} for row in named["devices"]] == [
        {field: row[field] for field in _READ} for row in cases["overview"]["devices"]
    ]
    assert named["areas"] == cases["overview"]["areas"]
    assert named["no_room"] == cases["overview"]["no_room"]
    assert cases["expected"] == EXPECTED

    found = await _problems(hass)
    places = {
        str(place["area"]).replace("None", "null"): place for place in found["places"]
    }
    for area, expected in EXPECTED.items():
        marks = [found["devices"][device]["mark"] for device in places[area]["devices"]]
        assert {
            "total": places[area]["total"],
            "unreachable": marks.count(MARK_UNREACHABLE),
            "low": marks.count(MARK_LOW),
        } == expected, area
        assert places[area]["fine"] == expected["total"] - len(marks)

    assert found["counts"]["devices"] == 7  # noqa: PLR2004
    assert found["counts"]["unreachable"] == 4  # noqa: PLR2004
    assert found["counts"]["low"] == 3  # noqa: PLR2004


def test_the_cases_read_without_registries() -> None:
    """Test the overview in the cases alone gives the expected counts."""
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    things = read_things(cases["overview"])
    places = thing_places(cases["overview"])

    for area, expected in cases["expected"].items():
        drawn = places[None if area == "null" else area]
        marks = [things[thing].mark for thing in drawn]
        assert {
            "total": len(drawn),
            "unreachable": marks.count(MARK_UNREACHABLE),
            "low": marks.count(MARK_LOW),
        } == expected, area


async def test_a_device_says_every_reason(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a device with two problems carries both, and counts once."""
    found = await _problems(hass)
    tv = found["devices"][house.devices["TV"]]

    assert tv["mark"] == MARK_UNREACHABLE
    # Nothing wrote down since when: a test without the tracker.
    assert tv["unreachable"] == {"at": None, "exact": False}
    assert tv["low"] == {
        "entity_id": "sensor.tv_remote_battery",
        "level": 8,
        "said_by": "level",
    }
    assert tv["on_battery"] is True
    assert found["devices"][house.devices["Door"]]["on_battery"] is False


async def test_a_battery_says_which_entity_and_the_level_it_is_low_at(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a low battery names its entity, and the level, with where it comes from."""
    found = await _problems(hass)

    assert found["low_at"] == {"level": 20, "from": LOW_AT_FROM}
    assert found["devices"][house.devices["Thermostat"]]["low"] == {
        "entity_id": "binary_sensor.thermostat_battery",
        "level": None,
        "said_by": "low_sensor",
    }
    assert found["devices"][house.devices["Remote"]]["low"]["level"] == 5  # noqa: PLR2004


async def test_a_switched_off_leader_takes_what_its_twin_does(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a switched off plug whose twin is not reachable is not reachable."""
    found = await _problems(hass)

    assert found["devices"][house.devices["Plug"]]["mark"] == MARK_UNREACHABLE
    assert house.devices["Heater"] not in found["devices"]
    assert house.devices["Plug router"] not in found["devices"]


async def test_a_floor_and_a_room(hass: HomeAssistant, house: ProblemsHouse) -> None:
    """Test a floor has its rooms, a room itself, and no room yet its devices."""
    floor = await _problems(hass, floor_id="first", whole=False)
    room = await _problems(hass, area_id="hall", whole=False)
    no_room = await _problems(hass, area_id=None, whole=False)

    assert [place["area"] for place in floor["places"]] == ["attic"]
    assert set(floor["devices"]) == {house.devices["Thermostat"]}
    assert [place["area"] for place in room["places"]] == ["hall"]
    assert set(room["devices"]) == {house.devices["TV"], house.devices["Door"]}
    assert set(no_room["devices"]) == {house.devices["Remote"]}
    assert room["not_in_house"] == []


async def test_a_floor_or_room_that_is_not_there(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a floor or room the home does not have is said so."""
    _ = house
    model = await async_get_xray(hass).async_index()

    with pytest.raises(NotFoundError, match="no floor 'cellar'"):
        await async_problems(hass, model, floor_id="cellar", whole=False)
    with pytest.raises(NotFoundError, match="no area 'cellar'"):
        await async_problems(hass, model, area_id="cellar", whole=False)


async def test_a_repair_sits_in_the_room_of_what_it_is_about(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair about an automation with a room sits there, by its owner."""
    _ = house
    er.async_get(hass).async_get_or_create(
        "automation", "automation", "night", suggested_object_id="night"
    )
    er.async_get(hass).async_update_entity("automation.night", area_id="attic")
    _issue(
        hass,
        DOMAIN,
        "automation_unknown_entity_references_night",
        owner=IssueOwner("entity", "automation.night", ("light.gone",)),
    )

    found = await _problems(hass)
    (repair,) = found["repairs"].values()

    assert repair["placed_by"] == PLACED_BY_OWNER
    assert repair["areas"] == ["attic"]
    assert repair["owner"] == {"kind": "entity", "id": "automation.night"}
    # What is gone places nothing.
    assert repair["gone"] == ["light.gone"]
    assert repair["link"] == REPAIRS_PAGE
    assert repair["spook"] is True
    attic = next(place for place in found["places"] if place["area"] == "attic")
    assert attic["repairs"] == [f"{DOMAIN}.automation_unknown_entity_references_night"]


async def test_a_finding_that_says_more_than_an_id(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test only the ID in a finding counts, the words around it never as gone."""
    _ = house
    _issue(
        hass,
        DOMAIN,
        "unknown_area_sensors_hall",
        owner=IssueOwner(
            "area",
            "hall",
            (
                "temperature_entity_id:sensor.hall_temperature",
                "humidity_entity_id:binary_sensor.door",
            ),
        ),
    )

    found = await _problems(hass)
    repair = found["repairs"][f"{DOMAIN}.unknown_area_sensors_hall"]

    assert repair["gone"] == ["sensor.hall_temperature"]
    assert repair["names"] == ["binary_sensor.door"]
    assert repair["areas"] == ["hall"]


async def test_a_repair_in_several_rooms_counts_once(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an automation without a room sits where what it names is, once.

    It names the lamp in the kitchen and the door in the hall, and a light
    that is gone, which places nothing.
    """
    _ = house
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "evening",
                "alias": "Evening",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {
                        "action": "light.turn_on",
                        "target": {
                            "entity_id": [
                                "light.lamp",
                                "binary_sensor.door",
                                "light.gone",
                            ]
                        },
                    }
                ],
            }
        },
    )
    _issue(
        hass,
        DOMAIN,
        "automation_unknown_entity_references_evening",
        owner=IssueOwner("entity", "automation.evening", ("light.gone",)),
    )

    found = await _problems(hass)
    key = f"{DOMAIN}.automation_unknown_entity_references_evening"
    repair = found["repairs"][key]

    assert repair["placed_by"] == PLACED_BY_NAMED
    assert repair["areas"] == ["hall", "kitchen"]
    assert repair["gone"] == ["light.gone"]
    assert set(repair["names"]) == {"light.lamp", "binary_sensor.door"}
    assert found["counts"]["repairs"] == 1
    rooms = {place["area"]: place["repairs"] for place in found["places"]}
    assert rooms["kitchen"] == [key]
    assert rooms["hall"] == [key]
    # The door is a problem itself, so it says the repair names it.
    assert found["devices"][house.devices["Door"]]["repairs"] == [key]


async def test_a_repair_sits_in_a_room_its_automation_names(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an automation without a room that names a room by its ID sits there.

    One that names a room by its name names a word: that places nothing.
    """
    _ = house
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": f"upstairs_{number}",
                    "alias": f"Upstairs {number}",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [
                        {"action": "light.turn_off", "target": {"area_id": area}}
                    ],
                }
                for number, area in enumerate(("attic", "Attic"))
            ]
        },
    )
    for number in range(2):
        _issue(
            hass,
            DOMAIN,
            f"automation_unknown_entity_references_upstairs_{number}",
            owner=IssueOwner(
                "entity", f"automation.upstairs_{number}", ("light.gone",)
            ),
        )

    found = await _problems(hass)
    by_id = found["repairs"][
        f"{DOMAIN}.automation_unknown_entity_references_upstairs_0"
    ]
    by_name = found["repairs"][
        f"{DOMAIN}.automation_unknown_entity_references_upstairs_1"
    ]

    assert (by_id["placed_by"], by_id["areas"]) == (PLACED_BY_NAMED, ["attic"])
    assert (by_name["placed_by"], by_name["areas"]) == (None, [])


async def test_a_repair_of_home_assistant_sits_by_an_exact_id_only(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test Home Assistant's own repair sits by an ID it names, never by a word."""
    _issue(
        hass,
        "zha",
        "door_battery",
        translation_placeholders={"entity": "binary_sensor.door"},
    )
    _issue(
        hass,
        "zha",
        "by_its_device",
        data={"device_id": house.devices["Lamp"]},
    )
    _issue(
        hass,
        "zha",
        "only_a_word",
        translation_placeholders={"room": "kitchen", "what": "light.nowhere"},
    )
    _issue(hass, "hue", "bridge_firmware")

    found = await _problems(hass)
    repairs = found["repairs"]

    assert repairs["zha.door_battery"]["placed_by"] == PLACED_BY_NAMED
    assert repairs["zha.door_battery"]["areas"] == ["hall"]
    assert repairs["zha.by_its_device"]["areas"] == ["kitchen"]
    assert repairs["zha.by_its_device"]["devices"] == [house.devices["Lamp"]]
    assert repairs["zha.only_a_word"]["placed_by"] is None
    assert repairs["zha.only_a_word"]["areas"] == []
    assert found["not_in_house"] == [
        {"domain": "hue", "repairs": ["hue.bridge_firmware"]},
        {"domain": "zha", "repairs": ["zha.only_a_word"]},
    ]
    assert found["counts"]["not_in_house"] == 2  # noqa: PLR2004
    assert found["counts"]["repairs"] == 4  # noqa: PLR2004


async def test_an_id_inside_a_longer_text_sits_by_the_whole_id_only(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an ID inside a sentence or a list places, a longer ID around it never.

    `light.bulb` is in the kitchen. `light.bulb_2`, `light.bulb.extra` and
    `Alight.bulb` are not in the house, so a repair about them sits nowhere,
    not in the kitchen.
    """
    _ = house
    _issue(
        hass,
        "zha",
        "in_a_sentence",
        translation_placeholders={"what": "binary_sensor.door is gone"},
    )
    _issue(
        hass,
        "zha",
        "in_a_list",
        translation_placeholders={"what": "light.bulb, climate.thermostat"},
    )
    _issue(
        hass,
        "zha",
        "a_longer_id",
        translation_placeholders={"what": "light.bulb_2 is gone"},
        data={"entities": "light.bulb_2, light.bulb.extra, Alight.bulb"},
    )

    repairs = (await _problems(hass))["repairs"]

    assert repairs["zha.in_a_sentence"]["areas"] == ["hall"]
    assert repairs["zha.in_a_list"]["names"] == ["climate.thermostat", "light.bulb"]
    assert repairs["zha.in_a_list"]["areas"] == ["attic", "kitchen"]
    assert repairs["zha.a_longer_id"]["placed_by"] is None
    assert repairs["zha.a_longer_id"]["names"] == []
    assert repairs["zha.a_longer_id"]["areas"] == []


async def test_a_floor_or_room_counts_only_the_repairs_there(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test asking for a floor or a room counts what sits there, once each."""
    _ = house
    _issue(hass, "zha", "kitchen", translation_placeholders={"what": "light.bulb"})
    _issue(
        hass,
        "zha",
        "attic",
        translation_placeholders={"what": "climate.thermostat"},
    )
    _issue(
        hass,
        "zha",
        "hall_and_kitchen",
        translation_placeholders={"what": "binary_sensor.door, light.bulb"},
    )
    _issue(hass, "hue", "bridge_firmware")

    kitchen = await _problems(hass, area_id="kitchen", whole=False)
    ground = await _problems(hass, floor_id="ground", whole=False)
    first = await _problems(hass, floor_id="first", whole=False)

    assert set(kitchen["repairs"]) == {"zha.kitchen", "zha.hall_and_kitchen"}
    assert kitchen["counts"]["repairs"] == 2  # noqa: PLR2004
    assert kitchen["counts"]["not_in_house"] == 0
    assert set(ground["repairs"]) == {"zha.kitchen", "zha.hall_and_kitchen"}
    assert ground["counts"]["repairs"] == 2  # noqa: PLR2004
    assert set(first["repairs"]) == {"zha.attic"}
    assert first["counts"]["repairs"] == 1


async def test_a_repair_about_a_dashboard_is_not_in_the_house(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair about something outside the house is kept apart, not dropped."""
    _ = house
    _issue(
        hass,
        DOMAIN,
        "lovelace_unknown_entity_references_wall",
        owner=IssueOwner("dashboard", "wall", ("light.lamp",)),
    )

    found = await _problems(hass)
    key = f"{DOMAIN}.lovelace_unknown_entity_references_wall"

    assert found["repairs"][key]["placed_by"] is None
    assert found["not_in_house"] == [{"domain": DOMAIN, "repairs": [key]}]
    # Only the whole home has it.
    room = await _problems(hass, area_id="kitchen", whole=False)
    assert room["repairs"] == {}


async def test_a_repair_about_a_room_or_a_floor(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair about an area sits in it, one about a floor on it."""
    _ = house
    _issue(hass, DOMAIN, "empty_area_hall", owner=IssueOwner("area", "hall"))
    _issue(hass, DOMAIN, "empty_floor_first", owner=IssueOwner("floor", "first"))

    found = await _problems(hass)
    floor = await _problems(hass, floor_id="first", whole=False)
    ground = await _problems(hass, floor_id="ground", whole=False)

    assert found["repairs"][f"{DOMAIN}.empty_area_hall"]["areas"] == ["hall"]
    on_floor = found["repairs"][f"{DOMAIN}.empty_floor_first"]
    assert (on_floor["placed_by"], on_floor["floors"]) == (PLACED_BY_OWNER, ["first"])
    assert list(floor["repairs"]) == [f"{DOMAIN}.empty_floor_first"]
    assert list(ground["repairs"]) == [f"{DOMAIN}.empty_area_hall"]


async def test_ignored_and_hidden_repairs_are_skipped(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an ignored repair is skipped, the same as the repairs dashboard."""
    _ = house
    _issue(hass, "zha", "ignored")
    ir.async_ignore_issue(hass, "zha", "ignored", ignore=True)

    found = await _problems(hass)

    assert found["repairs"] == {}
    assert found["counts"]["repairs"] == 0


async def test_a_repair_ticks(
    hass: HomeAssistant, house: ProblemsHouse, freezer: FrozenDateTimeFactory
) -> None:
    """Test a repair that came or was ignored ticks once, naming no area."""
    _ = house
    await async_get_xray(hass).async_index()
    ticks: list[tuple[list[str], set[str | None]]] = []
    async_dispatcher_connect(
        hass, SIGNAL_XRAY_CHANGED, lambda changed, areas: ticks.append((changed, areas))
    )

    _issue(hass, "zha", "new")
    ir.async_ignore_issue(hass, "zha", "new", ignore=True)
    freezer.tick(timedelta(seconds=2))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert ticks == [([CHANGED_PROBLEMS], set())]


async def test_an_area_named_by_a_word_is_never_placed(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an area ID alone in a placeholder places nothing: a word is no ID."""
    _ = house
    assert ar.async_get(hass).async_get_area("kitchen") is not None
    _issue(hass, "zha", "a_word", translation_placeholders={"area": "kitchen"})

    found = await _problems(hass)

    assert found["repairs"]["zha.a_word"]["placed_by"] is None

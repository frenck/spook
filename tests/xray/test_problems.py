"""Tests for X-ray's Problems: what wants a look in the home, and where."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import ast
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.const import PERCENTAGE, STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.homeassistant.repairs.unknown_area_sensors import (
    SpookRepair as UnknownAreaSensorsRepair,
)
from custom_components.spook.xray import problems as xray_problems
from custom_components.spook.base.settings import async_get_settings
from custom_components.spook.const import DOMAIN
from custom_components.spook.base.core_compat import async_is_issue_hidden
from custom_components.spook.issues.exclusions import (
    FindingsKind,
    IssueOwner,
    async_get_issue_owners,
)
from custom_components.spook.xray.model import (
    CHANGED_PROBLEMS,
    CHANGED_USAGES,
    DATA_XRAY,
    SIGNAL_XRAY_CHANGED,
    async_get_xray,
    async_overview,
)
from custom_components.spook.xray.problems import (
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
from custom_components.spook.xray.unreachable import UNKNOWN, Unreachable
from custom_components.spook.xray.usage import async_get_xray_usage, async_reach
from tests.battery_device_helpers import async_follow_exclusions
from tests.dispatcher_helpers import listen
from tests.home_battery_helpers import async_make_home_battery
from tests.xray.xray_problems_house import (
    EXPECTED,
    EXPECTED_FLOORS,
    ProblemsHouse,
    by_name,
)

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
    halves hold the same expected counts, so neither can drift alone. The
    cases hold this home's Problems answer too, which the panel's Problems
    lens draws next to Rooms.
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
    # The panel's Problems lens draws this very answer, next to Rooms
    # reading the overview: the same number on both is then a fact.
    assert by_name(found, house.devices) == cases["problems"]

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

    assert found["counts"]["devices"] == 8  # noqa: PLR2004
    assert found["counts"]["unreachable"] == 5  # noqa: PLR2004
    assert found["counts"]["low"] == 3  # noqa: PLR2004


async def test_a_floor_counts_the_same(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test every floor counts what Rooms marks on it, the sum of its rooms.

    The panel's page of one floor draws these very answers, next to Rooms
    on that floor, and the tool for the AI agent reads the same function.
    """
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    assert cases["expected_floors"] == EXPECTED_FLOORS

    for floor, expected in EXPECTED_FLOORS.items():
        found = await _problems(hass, floor_id=floor, whole=False)
        assert by_name(found, house.devices) == cases["problems_floors"][floor]

        assert {
            "total": sum(place["total"] for place in found["places"]),
            "unreachable": found["counts"]["unreachable"],
            "low": found["counts"]["low"],
        } == expected, floor
        # The rooms of a floor are the sum of what Rooms counts in them.
        rooms = [EXPECTED[str(place["area"])] for place in found["places"]]
        assert expected == {
            count: sum(room[count] for room in rooms) for count in expected
        }, floor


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


_GONE_DEVICE: Final = "0123456789abcdef0123456789abcdef"

# What a real automation names that is gone, one of each kind, written
# the way Home Assistant stores each: an entity ID, a device registry ID,
# and the ID of an area, floor and label. And an action that is no thing.
_GONE_OF_EACH_KIND: Final = {
    "id": "evening",
    "alias": "Evening",
    "triggers": [{"trigger": "state", "entity_id": "binary_sensor.door"}],
    "actions": [
        {
            "action": "light.turn_on",
            "target": {
                "entity_id": "light.gone",
                "device_id": _GONE_DEVICE,
                "area_id": "gone_area",
                "floor_id": "gone_floor",
                "label_id": "gone_label",
            },
        },
        # Gone as an area and as a label both.
        {"action": "light.turn_off", "target": {"area_id": "shed", "label_id": "shed"}},
        {"action": "light.turn_onn"},
    ],
}


async def test_a_repair_says_the_kind_of_what_is_gone(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test each gone thing has the kind the repair that found it says.

    One repair per kind, the way Spook files them for an automation, and
    one about actions, which are no thing: None. `shed` is gone as an area
    and as a label, and each repair says which it found. The IDs are the
    ones the automation's reach lists as gone, the same strings.
    """
    _ = house
    assert await async_setup_component(
        hass, "automation", {"automation": _GONE_OF_EACH_KIND}
    )
    found_by: dict[str, tuple[FindingsKind | None, tuple[str, ...]]] = {
        "entity": ("entity", ("light.gone",)),
        "device": ("device", (_GONE_DEVICE,)),
        "area": ("area", ("gone_area", "shed")),
        "floor": ("floor", ("gone_floor",)),
        "label": ("label", ("gone_label", "shed")),
        "service": (None, ("light.turn_onn",)),
    }
    for name, (kind, findings) in found_by.items():
        _issue(
            hass,
            DOMAIN,
            f"automation_unknown_{name}_references_evening",
            owner=IssueOwner("entity", "automation.evening", findings, kind),
        )

    found = await _problems(hass)

    said: set[tuple[str, str]] = set()
    for name, (kind, findings) in found_by.items():
        repair = found["repairs"][
            f"{DOMAIN}.automation_unknown_{name}_references_evening"
        ]
        assert repair["gone"] == sorted(findings)
        assert repair["gone_kinds"] == dict.fromkeys(sorted(findings), kind)
        said |= {(value, kind) for value in findings if kind is not None}

    # The same IDs as the reach of the automation: the strip counts by them.
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    reach = async_reach(hass, model, usages, ("automation", "automation.evening"))
    assert {(row["id"], row["kind"]) for row in reach["gone_named"]} == said


async def test_a_repair_that_says_no_kind_has_none_for_each_gone_thing(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair that said no kind has a key for every gone ID: None.

    Like an owner noted before repairs said the kind of what they found.
    """
    _ = house
    _issue(
        hass,
        DOMAIN,
        "automation_unknown_references_nowhere",
        owner=IssueOwner("entity", "automation.nowhere", ("light.gone", "shed")),
    )

    found = await _problems(hass)
    repair = found["repairs"][f"{DOMAIN}.automation_unknown_references_nowhere"]

    assert repair["gone_kinds"] == {"light.gone": None, "shed": None}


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


async def test_the_floors_do_not_add_up_to_the_home(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair on two floors counts on both, one not in the house on none.

    What the panel's page of one floor says under its rooms.
    """
    _ = house
    _issue(
        hass,
        "zha",
        "kitchen_and_attic",
        translation_placeholders={"what": "light.bulb, climate.thermostat"},
    )
    _issue(
        hass,
        DOMAIN,
        "lovelace_unknown_entity_references_wall",
        owner=IssueOwner("dashboard", "wall", ("light.lamp",)),
    )

    home = await _problems(hass)
    floors = [
        await _problems(hass, floor_id=floor, whole=False)
        for floor in ("ground", "first")
    ]

    assert [list(floor["repairs"]) for floor in floors] == [
        ["zha.kitchen_and_attic"],
        ["zha.kitchen_and_attic"],
    ]
    assert [floor["counts"]["not_in_house"] for floor in floors] == [0, 0]
    assert home["counts"]["repairs"] == 2  # noqa: PLR2004
    assert home["counts"]["not_in_house"] == 1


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
    listen(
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


async def test_an_id_at_the_end_of_a_sentence_places(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a full stop after an ID ends the sentence, not the ID."""
    _ = house
    _issue(
        hass,
        "zha",
        "a_sentence",
        translation_placeholders={"what": "Check binary_sensor.door."},
    )
    _issue(
        hass,
        "zha",
        "more_of_an_id",
        translation_placeholders={"what": "Check light.bulb.extra."},
    )

    repairs = (await _problems(hass))["repairs"]

    assert repairs["zha.a_sentence"]["areas"] == ["hall"]
    assert repairs["zha.more_of_an_id"]["placed_by"] is None


async def test_an_id_in_a_list_or_a_mapping_places(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an ID in a list or a mapping of a repair's data places, like one alone."""
    _ = house
    _issue(hass, "zha", "a_list", data={"entity_ids": ["light.bulb"]})
    _issue(
        hass,
        "zha",
        "a_mapping",
        data={"target": {"entity_id": ["binary_sensor.door"], "count": 1}},
    )

    repairs = (await _problems(hass))["repairs"]

    assert repairs["zha.a_list"]["areas"] == ["kitchen"]
    assert repairs["zha.a_mapping"]["areas"] == ["hall"]


async def test_a_template_entity_or_group_sits_where_what_it_names_is(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair about a YAML template entity or a group sits by what it names.

    Neither has a room of its own, nor a registry entry to give it one. A
    template entity names the room it counts by its ID, the group its door.
    """
    _ = house
    assert await async_setup_component(
        hass,
        "template",
        {
            "template": [
                {
                    "sensor": [
                        {
                            "name": "Kitchen count",
                            "state": "{{ area_entities('kitchen') | count }}",
                        }
                    ]
                }
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": [
                {
                    "platform": "group",
                    "name": "Doors",
                    "entities": ["binary_sensor.door"],
                }
            ]
        },
    )
    await hass.async_block_till_done()
    for entity_id in ("sensor.kitchen_count", "binary_sensor.doors"):
        _issue(
            hass,
            DOMAIN,
            f"unknown_references_{entity_id}",
            owner=IssueOwner("entity", entity_id, ("light.gone",)),
        )

    repairs = (await _problems(hass))["repairs"]

    template = repairs[f"{DOMAIN}.unknown_references_sensor.kitchen_count"]
    group = repairs[f"{DOMAIN}.unknown_references_binary_sensor.doors"]
    assert (template["placed_by"], template["areas"]) == (PLACED_BY_NAMED, ["kitchen"])
    assert (group["placed_by"], group["areas"]) == (PLACED_BY_NAMED, ["hall"])


async def test_a_repair_sits_on_a_floor_its_automation_names(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test an automation without a room that names a floor by its ID sits there.

    One that names only what is gone still sits nowhere.
    """
    _ = house
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "upstairs",
                    "alias": "Upstairs",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [
                        {
                            "action": "light.turn_off",
                            "target": {"floor_id": "first", "entity_id": "light.gone"},
                        }
                    ],
                },
                {
                    "id": "nowhere",
                    "alias": "Nowhere",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [
                        {
                            "action": "light.turn_off",
                            "target": {"entity_id": "light.gone"},
                        }
                    ],
                },
            ]
        },
    )
    for automation in ("upstairs", "nowhere"):
        _issue(
            hass,
            DOMAIN,
            f"automation_unknown_entity_references_{automation}",
            owner=IssueOwner("entity", f"automation.{automation}", ("light.gone",)),
        )
    upstairs = f"{DOMAIN}.automation_unknown_entity_references_upstairs"
    nowhere = f"{DOMAIN}.automation_unknown_entity_references_nowhere"

    whole = await _problems(hass)
    first = await _problems(hass, floor_id="first", whole=False)

    assert whole["repairs"][upstairs]["placed_by"] == PLACED_BY_NAMED
    assert whole["repairs"][upstairs]["floors"] == ["first"]
    assert whole["repairs"][nowhere]["placed_by"] is None
    assert whole["not_in_house"] == [{"domain": DOMAIN, "repairs": [nowhere]}]
    assert set(first["repairs"]) == {upstairs}
    assert first["counts"]["repairs"] == 1


async def test_unreachable_since_is_when_the_last_working_twin_went(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a switched off plug is not reachable since its last twin went.

    Its router twin went at ten, a mesh twin at noon: until noon the mesh
    twin answered for it. A twin without a moment makes the moment unknown.
    """
    entry = MockConfigEntry(domain="mqtt")
    entry.add_to_hass(hass)
    mesh = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("mqtt", "plug_mesh")},
        name="Plug mesh",
        connections={(dr.CONNECTION_NETWORK_MAC, "aa:bb:cc:dd:ee:01")},
    )
    sensor = er.async_get(hass).async_get_or_create(
        "sensor",
        "mqtt",
        "plug_mesh",
        config_entry=entry,
        device_id=mesh.id,
        suggested_object_id="plug_mesh",
    )
    hass.states.async_set(sensor.entity_id, STATE_UNAVAILABLE)
    await hass.async_block_till_done()
    ten = Unreachable(at=datetime(2026, 12, 7, 10, tzinfo=UTC), exact=True)
    noon = Unreachable(at=datetime(2026, 12, 7, 12, tzinfo=UTC), exact=True)
    moments = {house.devices["Plug router"]: ten, mesh.id: noon}

    async def plug() -> dict[str, Any]:
        with patch(
            "custom_components.spook.xray.problems.async_unreachable_since",
            side_effect=lambda _hass, device_id: moments.get(device_id),
        ):
            found = await _problems(hass)
        return found["devices"][house.devices["Plug"]]

    assert (await plug())["unreachable"] == noon.as_dict()

    moments[mesh.id] = UNKNOWN
    assert (await plug())["unreachable"] == UNKNOWN.as_dict()


async def test_a_rechargeable_device_runs_on_a_battery(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a phone that stopped answering runs on a battery, and is never low."""
    entry = MockConfigEntry(domain="mobile_app")
    entry.add_to_hass(hass)
    phone = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("mobile_app", "phone")},
        name="Phone",
    )
    dr.async_get(hass).async_update_device(phone.id, area_id="hall")
    battery = er.async_get(hass).async_get_or_create(
        "sensor",
        "mobile_app",
        "phone_battery",
        config_entry=entry,
        device_id=phone.id,
        suggested_object_id="phone_battery",
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    hass.states.async_set(battery.entity_id, STATE_UNAVAILABLE)
    await hass.async_block_till_done()

    found = await _problems(hass)

    assert found["devices"][phone.id]["mark"] == MARK_UNREACHABLE
    assert found["devices"][phone.id]["on_battery"] is True
    assert found["devices"][phone.id]["low"] is None
    assert found["devices"][house.devices["Door"]]["on_battery"] is False


async def test_a_home_battery_is_no_problem(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test the battery of the energy dashboard at 5 percent wants no look.

    It is run down on purpose. The remote at 5 percent still does.
    """
    entry = MockConfigEntry(domain="inverter")
    entry.add_to_hass(hass)
    home_battery = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("inverter", "home_battery")},
        name="Home battery",
    )
    dr.async_get(hass).async_update_device(home_battery.id, area_id="hall")
    level = er.async_get(hass).async_get_or_create(
        "sensor",
        "inverter",
        "home_battery_level",
        config_entry=entry,
        device_id=home_battery.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
    )
    hass.states.async_set(level.entity_id, "5")
    await async_make_home_battery(hass, home_battery.id)
    await hass.async_block_till_done()

    found = await _problems(hass)

    assert home_battery.id not in found["devices"]
    assert found["devices"][house.devices["Remote"]]["mark"] == MARK_LOW


async def test_a_mark_and_its_reason_are_read_at_once(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a battery that changes while the repairs are read keeps mark and reason one.

    Both are read before the repairs: a mark of low always says why.
    """
    read_repairs = xray_problems._async_repairs  # noqa: SLF001  # pylint: disable=protected-access

    async def repairs_while_charged(*args: Any, **kwargs: Any) -> Any:
        hass.states.async_set("sensor.sensor_battery", "90")
        return await read_repairs(*args, **kwargs)

    with patch.object(xray_problems, "_async_repairs", repairs_while_charged):
        found = await _problems(hass)

    sensor = found["devices"][house.devices["Sensor"]]
    assert sensor["mark"] == MARK_LOW
    assert sensor["low"] == {
        "entity_id": "sensor.sensor_battery",
        "level": 10,
        "said_by": "level",
    }


async def test_a_repair_moves_with_its_automation_on_a_usages_tick(
    hass: HomeAssistant, house: ProblemsHouse, freezer: FrozenDateTimeFactory
) -> None:
    """Test an automation pointed at another room ticks `usages`, and its repair moves.

    The tick a Problems client asks again on, next to `problems` and `states`.
    """
    _ = house

    def evening(entity_id: str) -> dict[str, Any]:
        return {
            "automation": {
                "id": "evening",
                "alias": "Evening",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {
                        "action": "light.turn_on",
                        "target": {"entity_id": [entity_id, "light.gone"]},
                    }
                ],
            }
        }

    assert await async_setup_component(hass, "automation", evening("light.bulb"))
    _issue(
        hass,
        DOMAIN,
        "automation_unknown_entity_references_evening",
        owner=IssueOwner("entity", "automation.evening", ("light.gone",)),
    )
    key = f"{DOMAIN}.automation_unknown_entity_references_evening"
    assert (await _problems(hass))["repairs"][key]["areas"] == ["kitchen"]
    for _ in range(2):
        freezer.tick(timedelta(seconds=2))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    ticks: list[list[str]] = []
    listen(hass, SIGNAL_XRAY_CHANGED, lambda changed, _areas: ticks.append(changed))

    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value=evening("binary_sensor.door"),
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    for _ in range(2):
        freezer.tick(timedelta(seconds=2))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    assert [CHANGED_USAGES] in ticks
    assert (await _problems(hass))["repairs"][key]["areas"] == ["hall"]


async def test_a_hidden_repair_is_skipped(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair Home Assistant hides, of a disabled config entry, is skipped."""
    _ = house
    entry = MockConfigEntry(domain="hue", disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)
    _issue(
        hass,
        "hue",
        "bridge_gone",
        config_entry_id=entry.entry_id,
        translation_placeholders={"what": "light.bulb"},
    )
    assert async_is_issue_hidden(
        ir.async_get(hass), ir.async_get(hass).async_get_issue("hue", "bridge_gone")
    )

    found = await _problems(hass)

    assert found["repairs"] == {}
    assert found["counts"]["repairs"] == 0


async def test_the_area_sensors_repair_says_its_gone_sensor_is_an_entity(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test a repair about a room, not an automation, says what is gone.

    The real repair: the kitchen points at a temperature sensor that is not
    there anymore. It finds `temperature_entity_id:sensor.kitchen_temp`,
    and the ID in that is what is gone, an entity, as the repair says.
    """
    _ = house
    area_registry = ar.async_get(hass)
    kitchen = area_registry.async_get_area_by_name("Kitchen")
    assert kitchen is not None
    hass.states.async_set("sensor.kitchen_temp", "20", {"device_class": "temperature"})
    area_registry.async_update(kitchen.id, temperature_entity_id="sensor.kitchen_temp")
    hass.states.async_remove("sensor.kitchen_temp")

    await UnknownAreaSensorsRepair(hass).async_inspect()

    found = await _problems(hass)
    (repair,) = (
        repair
        for key, repair in found["repairs"].items()
        if key.startswith(f"{DOMAIN}.unknown_area_sensors_{kitchen.id}")
    )
    assert repair["gone"] == ["sensor.kitchen_temp"]
    assert repair["gone_kinds"] == {"sensor.kitchen_temp": "entity"}


async def test_notes_spook_has_about_itself_are_skipped(
    hass: HomeAssistant, house: ProblemsHouse
) -> None:
    """Test Spook's welcome and the restart it asks for are no repair in the home.

    A person's own repair, from Spook's create action, still is.
    """
    _ = house
    _issue(
        hass,
        DOMAIN,
        "lovelace_unknown_entity_references_wall",
        owner=IssueOwner("dashboard", "wall", ("light.lamp",)),
    )
    _issue(hass, DOMAIN, "welcome", translation_placeholders={"count": "1"})
    _issue(hass, DOMAIN, "restart_required")
    _issue(
        hass,
        DOMAIN,
        "user_garage_door",
        translation_key="user_issue",
        translation_placeholders={"title": "Garage door", "description": "Sticks"},
    )

    found = await _problems(hass)

    assert set(found["repairs"]) == {
        f"{DOMAIN}.lovelace_unknown_entity_references_wall",
        f"{DOMAIN}.user_garage_door",
    }
    assert found["counts"]["repairs"] == 2  # noqa: PLR2004
    assert found["counts"]["not_in_house"] == 2  # noqa: PLR2004


def test_every_note_spook_raises_about_itself_is_known() -> None:
    """Test each issue Spook raises outside its repairs is sorted for X-ray.

    Spook's repairs are findings, raised through `repairs.py`. Anything it
    raises on its own is either a note about itself, skipped, or listed
    here as counting. A new one is neither until somebody says which.
    """
    counts_in_xray = {"user_issue", "user_issue_not_fixable"}

    raised = _keys_raised_outside_repairs()

    assert raised == xray_problems.NOTES_ABOUT_SPOOK | counts_in_xray
    assert not xray_problems.NOTES_ABOUT_SPOOK & counts_in_xray


def _keys_raised_outside_repairs() -> set[str]:
    """Return the translation key of every issue Spook raises on its own.

    Read from the source: every call to something named `async_create_issue`,
    however it is reached, outside `repairs.py` and other than on `self.`,
    which is the base of Spook's repairs. Its key is a string, a constant of
    the same module, or one of two strings.
    """
    package = Path(xray_problems.__file__).parent.parent
    keys: set[str] = set()
    for path in package.rglob("*.py"):
        if path == package / "repairs.py":
            continue

        tree = ast.parse(path.read_text(encoding="utf-8"))
        constants = {
            target.id: node.value.value
            for node in tree.body
            if isinstance(node, (ast.Assign, ast.AnnAssign))
            and isinstance(node.value, ast.Constant)
            for target in (
                node.targets if isinstance(node, ast.Assign) else [node.target]
            )
            if isinstance(target, ast.Name)
        }
        for call in ast.walk(tree):
            if not isinstance(call, ast.Call) or not _creates_an_issue(call.func):
                continue

            key = next(
                (
                    keyword.value
                    for keyword in call.keywords
                    if keyword.arg == "translation_key"
                ),
                None,
            )
            assert key is not None, f"{path}:{call.lineno} has no translation_key"
            if isinstance(key, ast.Name):
                keys.add(constants[key.id])
                continue

            choices = [key.body, key.orelse] if isinstance(key, ast.IfExp) else [key]
            for choice in choices:
                assert isinstance(choice, ast.Constant), f"{path}:{call.lineno}"
                keys.add(choice.value)
    return keys


def _creates_an_issue(func: ast.expr) -> bool:
    """Return whether a call raises an issue, other than through `self.`."""
    if isinstance(func, ast.Name):
        return func.id == "async_create_issue"
    return (
        isinstance(func, ast.Attribute)
        and func.attr == "async_create_issue"
        and not (isinstance(func.value, ast.Name) and func.value.id == "self")
    )


@pytest.mark.parametrize("way", ["label", "list"])
async def test_a_skipped_device_that_went_wants_no_look(
    hass: HomeAssistant, house: ProblemsHouse, way: str
) -> None:
    """Test #3374: a device Spook's label or list keeps out is not unreachable.

    Not in the room's problems, nor in the counts. It stays in the room:
    skipping says not to report it, not to hide it. Taken off again, it
    wants a look again.
    """
    await async_follow_exclusions(hass)
    door = house.devices["Door"]
    settings = async_get_settings(hass)
    label_id = settings.exclusion_label_id
    assert label_id is not None

    def skip(*, skipped: bool) -> None:
        if way == "label":
            dr.async_get(hass).async_update_device(
                door, labels={label_id} if skipped else set()
            )
        elif skipped:
            settings.async_add_exclusion("device", door)
        else:
            settings.async_remove_exclusion("device", door)

    skip(skipped=True)
    await hass.async_block_till_done()
    found = await _problems(hass)

    assert door not in found["devices"]
    (hall,) = (place for place in found["places"] if place["area"] == "hall")
    assert door not in hall["devices"]
    assert hall["total"] == EXPECTED["hall"]["total"]
    assert hall["fine"] == 1
    assert found["counts"]["unreachable"] == 4  # noqa: PLR2004
    overview = async_overview(hass, await async_get_xray(hass).async_index())
    assert overview["counts"]["unavailable"] == 4  # noqa: PLR2004

    skip(skipped=False)
    await hass.async_block_till_done()
    found = await _problems(hass)

    assert found["devices"][door]["mark"] == MARK_UNREACHABLE
    assert found["counts"]["unreachable"] == 5  # noqa: PLR2004

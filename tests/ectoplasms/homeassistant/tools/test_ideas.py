"""Tests for what spook__start_idea and spook__list_ideas know about a house.

Every idea is an idea of the catalogue. What Spook knows about the house
comes with it: which entities can play each part, what is missing, what a
sensor reads now, the script the house notifies with, devices that count
their own maintenance, and what in the house may do the idea already.

The houses are made up: states with the attributes their integrations
would give them, in areas the way the person put them there.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, Mock, patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    category_registry as cr,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.homeassistant.tools.start_idea import (
    PURPOSE_FIRST,
)
from custom_components.spook.ideas.category import ICON_NOTE
from custom_components.spook.ideas.finding import CREDIT
from custom_components.spook.llm_tools.base import CREDIT_ASK
from tests.energy_settings_helpers import held
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_LIST = "spook__list_ideas"
_START = "spook__start_idea"

_POWER = {"device_class": "power", "unit_of_measurement": "W"}

# Every entity of the house: entity ID, state, attributes, area.
_HOUSE: list[tuple[str, str, dict[str, Any], str | None]] = [
    ("sensor.washing_machine_power", "3.2", _POWER, "laundry"),
    ("sensor.desk_plug_power", "40", _POWER, "office"),
    ("binary_sensor.kitchen_motion", "off", {"device_class": "motion"}, "kitchen"),
    ("light.kitchen", "on", {}, "kitchen"),
    (
        "binary_sensor.living_room_window",
        "off",
        {"device_class": "window"},
        "living_room",
    ),
    ("climate.living_room", "heat", {"hvac_modes": ["off", "heat"]}, "living_room"),
    ("binary_sensor.sink_leak", "off", {"device_class": "moisture"}, "kitchen"),
    ("binary_sensor.front_door", "off", {"device_class": "door"}, None),
    ("vacuum.robot", "docked", {}, None),
    ("person.frenck", "home", {"device_trackers": ["device_tracker.phone"]}, None),
]

_AREAS = {
    "laundry": "Laundry",
    "office": "Office",
    "kitchen": "Kitchen",
    "living_room": "Living room",
}


def _put(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    entity_id: str,
    state: str,
    attributes: dict[str, Any],
    area_id: str | None,
    *,
    entity_category: EntityCategory | None = None,
) -> None:
    """Put one entity in the house, in its area, by the name a person gives it.

    Its device class goes in the entity registry too, the way an integration
    registers it.
    """
    domain, object_id = entity_id.split(".")
    registry = er.async_get(hass)
    entry = registry.async_get_or_create(
        domain,
        "test",
        object_id,
        suggested_object_id=object_id,
        original_device_class=attributes.get("device_class"),
        entity_category=entity_category,
    )
    assert entry.entity_id == entity_id
    if area_id:
        registry.async_update_entity(entity_id, area_id=area_id)

    name = object_id.replace("_", " ").capitalize()
    hass.states.async_set(entity_id, state, {"friendly_name": name, **attributes})


@pytest.fixture(autouse=True)
async def services(hass: HomeAssistant) -> None:
    """Set up what a house has anyway: notifications in the sidebar."""
    assert await async_setup_component(hass, "persistent_notification", {})


@pytest.fixture
def areas(hass: HomeAssistant) -> None:
    """Make the areas of the house."""
    registry = ar.async_get(hass)
    for area_id, name in _AREAS.items():
        assert registry.async_create(name).id == area_id


@pytest.fixture
def house(
    hass: HomeAssistant,
    areas: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Make the house."""
    for entity_id, state, attributes, area_id in _HOUSE:
        _put(hass, entity_id, state, attributes, area_id)


async def _start(call: CallTool, user: MockUser, idea: str) -> dict[str, Any]:
    """Return one idea in full, for this house."""
    result = await call(_START, user, idea=idea)
    assert not result.error, result.data
    return result.data


async def _rows(
    call: CallTool, user: MockUser, **args: Any
) -> dict[str, dict[str, Any]]:
    """Return the ideas of a list, by their ID."""
    result = await call(_LIST, user, **args)
    assert not result.error, result.data
    return {row["id"]: row for row in result.data["ideas"]}


def _need(data: dict[str, Any], what: str) -> dict[str, Any]:
    """Return one need of an idea in full, by what it asks for."""
    return next(need for need in data["needs"] if need["what"] == what)


def _ids(need: dict[str, Any]) -> list[str]:
    """Return the entity IDs that can play a need."""
    return [entity["entity_id"] for entity in need.get("entities", [])]


_APPLIANCE = "a power sensor on a washing machine, dryer or dishwasher"
_LEAK = "a moisture or leak sensor"
_DOOR = "a door or garage door sensor"
_WINDOW = "a window sensor"
_BATTERY = "a battery level sensor"


@pytest.mark.usefixtures("house")
async def test_start_idea_tells_the_idea_for_this_house(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a former drafted idea is an ordinary idea, with the house in it.

    The plug named after the washing machine plays the part, with what it
    reads now to pick a level by. The plug of the desk is a power sensor
    too, and nothing says it is on a machine.
    """
    data = await _start(call, hass_admin_user, "appliance_done")

    assert data["idea"] == "appliance_done"
    assert data["kind"] == "automation"
    assert data["fit"] == "full"
    assert "draft" not in data

    need = _need(data, _APPLIANCE)
    assert _ids(need) == ["sensor.washing_machine_power"]
    assert need["named"] == ["sensor.washing_machine_power"]
    assert need["entities"][0]["reading"] == "3.2 W"

    assert "power" in data["how_to_build"]
    assert "triggers in order" in data["why_spook"]
    assert data["credit"].startswith("This idea comes from Spook's idea catalogue")
    assert data["build_with"] == ["spook__check_draft", "spook__save_config"]


@pytest.mark.usefixtures("house")
async def test_start_idea_suggests_a_category_and_points_to_icons(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the category comes as the house spells it, once it has one.

    No icon is picked: the person may have drawn their own.
    """
    data = await _start(call, hass_admin_user, "leak_alert")

    assert data["category"] == {"name": "Water", "exists": False, "scope": "automation"}
    assert data["icon"] == ICON_NOTE
    assert "spook__search_icons" in data["icon"]

    cr.async_get(hass).async_create(scope="automation", name="water", icon=None)
    data = await _start(call, hass_admin_user, "leak_alert")

    assert data["category"] == {"name": "water", "exists": True, "scope": "automation"}


@pytest.mark.usefixtures("house")
async def test_a_dashboard_idea_has_no_category(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a dashboard idea suggests no category: Home Assistant has none for those."""
    rows = await _rows(call, hass_admin_user, kind="dashboard", fit="any", limit=1)
    data = await _start(call, hass_admin_user, next(iter(rows)))

    assert "category" not in data
    assert "icon" not in data
    assert PURPOSE_FIRST not in data["next"]


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize("idea", ["leak_alert", "vacuum_maintenance"])
async def test_next_sends_the_agent_to_purpose_specific_triggers(
    hass_admin_user: MockUser, call: CallTool, idea: str
) -> None:
    """Test an automation or helper idea says to build with the triggers named after the thing."""
    data = await _start(call, hass_admin_user, idea)

    assert data["next"].endswith(PURPOSE_FIRST)
    assert "spook__search_catalog" in PURPOSE_FIRST
    assert "spook__best_practices" in PURPOSE_FIRST
    assert "door.opened" in PURPOSE_FIRST


@pytest.mark.usefixtures("areas")
async def test_a_name_on_the_energy_dashboard_makes_a_plug_the_machine(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a plug called anything is the washing machine when the energy dashboard says so.

    A lamp in the laundry room is no washing machine: words count whole.
    Without a name, only the person can tell.
    """
    _put(hass, "sensor.laundry_room_lamp_power", "8", _POWER, None)
    _put(hass, "sensor.plug_7_power", "2", _POWER, None)

    data = await _start(call, hass_admin_user, "appliance_done")
    assert data["fit"] == "check"
    assert "check" in _need(data, _APPLIANCE)

    hass.config.components.add("energy")
    manager = Mock(
        data=held(
            {
                "device_consumption": [
                    {"stat_consumption": "sensor.plug_7_power", "name": "Wasmachine"}
                ]
            }
        )
    )
    with patch(
        "custom_components.spook.ideas.naming.async_get_manager",
        AsyncMock(return_value=manager),
    ):
        data = await _start(call, hass_admin_user, "appliance_done")

    assert data["fit"] == "full"
    assert _need(data, _APPLIANCE)["named"] == ["sensor.plug_7_power"]


@pytest.mark.usefixtures("areas")
async def test_a_moisture_sensor_in_the_garden_is_no_leak_sensor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a moisture sensor outside tells rain, not a leak."""
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.garden_moisture", "on", moisture, None)

    data = await _start(call, hass_admin_user, "leak_alert")
    assert data["fit"] == "none"
    assert data["missing"] == [_LEAK]

    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")
    data = await _start(call, hass_admin_user, "leak_alert")

    assert data["fit"] == "full"
    assert _ids(_need(data, _LEAK)) == ["binary_sensor.sink_leak"]


@pytest.mark.usefixtures("areas")
async def test_the_door_of_a_dishwasher_or_a_car_is_no_door_of_the_house(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the doors of appliances and cars are left out, by name and by integration."""
    door = {"device_class": "door"}
    _put(hass, "binary_sensor.dishwasher_door", "off", door, None)

    entry = MockConfigEntry(domain="renault")
    entry.add_to_hass(hass)
    car = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("renault", "zoe")}
    )
    _put(hass, "binary_sensor.zoe_rear_door", "off", door, None)
    er.async_get(hass).async_update_entity(
        "binary_sensor.zoe_rear_door", device_id=car.id
    )

    data = await _start(call, hass_admin_user, "door_left_open")
    assert data["fit"] == "none"

    _put(hass, "binary_sensor.front_door", "off", door, None)
    data = await _start(call, hass_admin_user, "door_left_open")

    assert _ids(_need(data, _DOOR)) == ["binary_sensor.front_door"]


async def test_a_battery_counts_while_it_is_diagnostic(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a battery level is diagnostic on most devices, and still a battery.

    The power use of a washing machine's own wifi module is no washing
    machine: diagnostic entities only count where an idea asks for them.
    """
    _put(
        hass,
        "sensor.remote_battery",
        "14",
        {"device_class": "battery", "unit_of_measurement": "%"},
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    _put(
        hass,
        "sensor.washer_wifi_power",
        "1",
        _POWER,
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )

    data = await _start(call, hass_admin_user, "low_battery_digest")
    assert _ids(_need(data, _BATTERY)) == ["sensor.remote_battery"]
    assert _need(data, _BATTERY)["entities"][0]["reading"] == "14 %"

    data = await _start(call, hass_admin_user, "appliance_done")
    assert data["fit"] == "none"


@pytest.mark.usefixtures("house")
async def test_advice_sends_a_notification_through_the_persons_own_script(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the house's own notification script comes first.

    It knows where the notifications of the house go.
    """
    data = await _start(call, hass_admin_user, "door_left_open")
    assert any(
        "persistent_notification.create" in advice and "sidebar" in advice
        for advice in data["advice"]
    )

    hass.services.async_register("notify", "mobile_app_pixel", lambda _call: None)
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "send_it": {
                    "alias": "Melding sturen",
                    "fields": {"message": {}, "title": {}},
                    "sequence": [],
                }
            }
        },
    )
    await hass.async_block_till_done()

    data = await _start(call, hass_admin_user, "door_left_open")

    assert len(data["advice"]) == 1
    assert "Melding sturen (script.send_it)" in data["advice"][0]
    assert "message, title" in data["advice"][0]


async def test_advice_says_a_phone_follows_a_person_only_when_one_does(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a companion app nobody is linked to is not said to follow a person.

    It runs on a wall tablet too, and a warning there reaches nobody who is out.
    """
    hass.services.async_register("notify", "mobile_app_pixel", lambda _call: None)

    data = await _start(call, hass_admin_user, "door_left_open")
    assert any("none is linked to a person" in advice for advice in data["advice"])
    assert not any("follows a person" in advice for advice in data["advice"])

    entry = MockConfigEntry(domain="mobile_app", data={"device_name": "Pixel"})
    entry.add_to_hass(hass)
    tracker = entity_registry.async_get_or_create(
        "device_tracker", "mobile_app", "pixel", config_entry=entry
    )
    hass.states.async_set(
        "person.frenck", "home", {"device_trackers": [tracker.entity_id]}
    )

    data = await _start(call, hass_admin_user, "door_left_open")
    assert any("the first follows a person" in advice for advice in data["advice"])


async def test_advice_builds_on_a_vacuum_that_counts_its_own_maintenance(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a vacuum's own counters come before a reminder every 30 days."""
    duration = {"device_class": "duration", "unit_of_measurement": "h"}
    _put(hass, "vacuum.roborock", "docked", {}, None)
    _put(hass, "sensor.roborock_filter_time_left", "0", duration, None)

    data = await _start(call, hass_admin_user, "vacuum_maintenance")

    assert data["kind"] == "helper"
    assert [entity["entity_id"] for entity in data["own_counters"]] == [
        "sensor.roborock_filter_time_left"
    ]
    assert data["own_counters"][0]["reading"] == "0 h"
    assert "repairs.create" in data["advice"][0]
    assert data["category"]["scope"] == "helpers"


@pytest.mark.usefixtures("house")
async def test_no_maintenance_advice_without_counters_or_for_other_ideas(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test counters are only advice for an idea about maintenance."""
    data = await _start(call, hass_admin_user, "vacuum_maintenance")
    assert "own_counters" not in data

    duration = {"device_class": "duration", "unit_of_measurement": "h"}
    _put(hass, "sensor.robot_filter_time_left", "10", duration, None)

    data = await _start(call, hass_admin_user, "leak_alert")
    assert "own_counters" not in data


@pytest.mark.usefixtures("house")
async def test_start_idea_with_an_area_counts_only_that_area(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only what is in the area counts, and an idea about the whole house refuses one."""
    result = await call(_START, hass_admin_user, idea="leak_alert", area="office")
    assert not result.error, result.data
    assert result.data["area"] == "office"
    assert result.data["fit"] == "none"

    result = await call(_START, hass_admin_user, idea="leak_alert", area="kitchen")
    assert result.data["fit"] == "full"

    result = await call(_START, hass_admin_user, idea="leak_alert", area="attic")
    assert result.error
    assert "no area 'attic'" in result.data["error"]


async def test_start_idea_refuses_an_unknown_idea(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea that does not exist says where to find one."""
    result = await call(_START, hass_admin_user, idea="make_coffee_by_telepathy")

    assert result.error
    assert "spook__list_ideas" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_ideas_are_for_administrators(paulus: User, call: CallTool) -> None:
    """Test somebody who is no administrator gets no ideas."""
    for name, args in ((_LIST, {}), (_START, {"idea": "leak_alert"})):
        result = await call(name, paulus, **args)
        assert result.error
        assert "administrators only" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_ideas_tell_nothing_without_a_user(call: CallTool) -> None:
    """Test a request without a user hears nothing about the people of the house.

    A voice satellite in the hallway does not tell whoever walks by.
    """
    for name, args in ((_LIST, {}), (_START, {"idea": "everyone_left"})):
        result = await call(name, None, **args)

        assert result.error
        assert set(result.data) == {"error"}
        assert "signed-in administrator" in result.data["error"]
        assert "person." not in str(result.data)


async def _automations(hass: HomeAssistant, *automations: dict[str, Any]) -> None:
    """Give the house its own automations."""
    assert await async_setup_component(
        hass, "automation", {"automation": list(automations)}
    )
    await hass.async_block_till_done()


def _notify_on(automation_id: str, alias: str, entity_id: str) -> dict[str, Any]:
    """Return an automation that notifies when an entity turns on."""
    return {
        "id": automation_id,
        "alias": alias,
        "triggers": [{"trigger": "state", "entity_id": entity_id, "to": "on"}],
        "actions": [
            {"action": "persistent_notification.create", "data": {"message": "!"}}
        ],
    }


@pytest.mark.usefixtures("house")
async def test_an_automation_on_the_same_entities_and_job_may_cover_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that notifies about the leak sensor may do the idea already.

    With a name that says the same, Spook is surer. One that does something
    else with the same sensor, or notifies about another, does not count.
    """
    await _automations(
        hass,
        _notify_on("tell_me", "Tell me", "binary_sensor.sink_leak"),
        _notify_on("leak_alarm", "Leak alert", "binary_sensor.sink_leak"),
        _notify_on("front_door", "Front door", "binary_sensor.front_door"),
        {
            # The idea flashes the lights, and closes the valve: a fan is
            # another job.
            "id": "fan_on",
            "alias": "Fan on",
            "triggers": [{"trigger": "state", "entity_id": "binary_sensor.sink_leak"}],
            "actions": [{"action": "fan.turn_on", "target": {"entity_id": "all"}}],
        },
    )

    data = await _start(call, hass_admin_user, "leak_alert")
    covered = {item["id"]: item for item in data["already_covered_by"]}

    assert set(covered) == {"automation.leak_alert", "automation.tell_me"}
    assert covered["automation.tell_me"]["sure"] == "low"
    assert covered["automation.leak_alert"]["sure"] == "high"
    assert "name says much the same" in covered["automation.leak_alert"]["why"]
    assert data["already_covered_by"][0]["id"] == "automation.leak_alert"
    assert "binary_sensor.sink_leak" in covered["automation.tell_me"]["why"]
    assert "already_covered_by" in data["next"]

    # The list says the same, and ranks it a little lower for it.
    rows = await _rows(call, hass_admin_user, query="leak alert")
    assert rows["leak_alert"]["already_covered_by"] == data["already_covered_by"]
    assert "seems there already" in rows["leak_alert"]["score_why"]


@pytest.mark.usefixtures("house")
async def test_nothing_found_is_said_as_nothing(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea nothing in the house does has an empty list, and a plain next."""
    data = await _start(call, hass_admin_user, "leak_alert")

    assert data["already_covered_by"] == []
    assert "already_covered_by" not in data["next"]


@pytest.mark.usefixtures("house")
async def test_an_appliance_that_says_it_is_done_covers_the_idea(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation on the operation state of a washer covers the idea.

    Home Connect says when a run is done, so the automation reads no power
    at all. The power sensor of the idea is beside the point.
    """
    hass.states.async_set("sensor.washer_operation_state", "run")
    await _automations(
        hass,
        {
            "id": "wash_ready",
            "alias": "Wash ready",
            "triggers": [
                {
                    "trigger": "state",
                    "entity_id": "sensor.washer_operation_state",
                    "to": "finished",
                }
            ],
            "actions": [
                {"action": "persistent_notification.create", "data": {"message": "!"}}
            ],
        },
    )

    data = await _start(call, hass_admin_user, "appliance_done")

    assert [item["id"] for item in data["already_covered_by"]] == [
        "automation.wash_ready"
    ]
    assert "washer_operation_state" in data["already_covered_by"][0]["why"]


@pytest.mark.usefixtures("house")
async def test_list_ideas_rows_are_compact_and_scored(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test every row has a score, what made it, and only counts of the house.

    Best first. How to build it is in spook__start_idea.
    """
    result = await call(_LIST, hass_admin_user)
    assert not result.error, result.data
    rows = result.data["ideas"]

    assert len(rows) == 10  # noqa: PLR2004
    assert result.data["credit"] == f"{CREDIT} {CREDIT_ASK}"
    scores = [row["score"] for row in rows]
    assert scores == sorted(scores, reverse=True)
    for row in rows:
        assert 0 <= row["score"] <= 100  # noqa: PLR2004
        assert row["fit"] == "full"
        assert row["score_why"].startswith("fit full (100), popularity ")
        assert "how_to_build" not in row
        assert "draft" not in row
        for found in row.get("found", {}).values():
            assert len(found["examples"]) <= 2  # noqa: PLR2004

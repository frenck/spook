"""Tests for the spook__list_ideas and spook__start_idea tools.

Every idea is pinned three ways: a house that has what it needs gets it, a
house without it does not, and the draft it starts passes spook__check_draft
without a single finding. The houses are made up: states with the
attributes their integrations would give them, in areas the way the user
put them there.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, Mock, patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.automation.config import async_validate_config_item
from homeassistant.components.persistent_notification.helpers import (
    _async_get_or_create_notifications,
)
from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    category_registry as cr,
    condition,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
    template,
)
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.writing import draft_checking
from custom_components.spook.icons import checking as icon_checking
from custom_components.spook.ideas.house_ideas import IDEAS_PATH, load_ideas
from custom_components.spook.house.matching import wanted_states
from custom_components.spook.ideas.looks import CATEGORY_LOOKS
from custom_components.spook.writing.lint_rules import RULES_BY_ID, Hit
from custom_components.spook.integrations.spook_calibration.config_flow import (
    CONFIG_SCHEMA as CALIBRATION_SCHEMA,
)
from custom_components.spook.integrations.spook_recurring_task.config_flow import (
    CONFIG_SCHEMA as RECURRING_TASK_SCHEMA,
)
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant, ServiceCall

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

# The em dash and the en dash, by their code points.
_DASHES = {chr(0x2014), chr(0x2013)}

_LIST = "spook__list_ideas"
_START = "spook__start_idea"

IDEAS = {idea.id: idea for idea in load_ideas()}

# What validates the options of each helper an idea makes.
_HELPER_SCHEMAS = {
    "spook_calibration": CALIBRATION_SCHEMA,
    "spook_recurring_task": RECURRING_TASK_SCHEMA,
}

# Every entity of the house that has it all: entity ID, state, attributes,
# area. Enough for every idea, and no more than one idea needs at a time.
_HOUSE: list[tuple[str, str, dict[str, Any], str | None]] = [
    (
        "sensor.washing_machine_power",
        "3.2",
        {"device_class": "power", "unit_of_measurement": "W"},
        "laundry",
    ),
    (
        "sensor.desk_plug_power",
        "40",
        {"device_class": "power", "unit_of_measurement": "W"},
        "office",
    ),
    ("binary_sensor.kitchen_motion", "off", {"device_class": "motion"}, "kitchen"),
    ("light.kitchen", "on", {}, "kitchen"),
    ("light.porch", "off", {}, None),
    (
        "sensor.remote_battery",
        "14",
        {"device_class": "battery", "unit_of_measurement": "%"},
        None,
    ),
    (
        "binary_sensor.living_room_window",
        "off",
        {"device_class": "window"},
        "living_room",
    ),
    (
        "climate.living_room",
        "heat",
        {"hvac_modes": ["off", "heat"]},
        "living_room",
    ),
    (
        "sensor.living_room_temperature",
        "21.4",
        {"device_class": "temperature", "unit_of_measurement": "°C"},
        "living_room",
    ),
    (
        "sensor.living_room_thermostat_temperature",
        "22.9",
        {"device_class": "temperature", "unit_of_measurement": "°C"},
        "living_room",
    ),
    ("binary_sensor.sink_leak", "off", {"device_class": "moisture"}, "kitchen"),
    ("binary_sensor.front_door", "off", {"device_class": "door"}, None),
    (
        "sensor.bathroom_humidity",
        "58",
        {"device_class": "humidity", "unit_of_measurement": "%"},
        "bathroom",
    ),
    ("fan.bathroom", "off", {}, "bathroom"),
    ("vacuum.robot", "docked", {}, None),
    ("person.frenck", "home", {"device_trackers": ["device_tracker.phone"]}, None),
]

# What a person with a phone to follow has.
_TRACKED = {"device_trackers": ["device_tracker.phone"]}

_AREAS = {
    "laundry": "Laundry",
    "office": "Office",
    "kitchen": "Kitchen",
    "living_room": "Living room",
    "bathroom": "Bathroom",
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
async def services(hass: HomeAssistant) -> list[ServiceCall]:
    """Set up what the drafts call: notifications, and the actions of devices.

    The actions of a light, fan or vacuum come with their integration; here
    they stand in, so a draft is checked against what a house would have.
    Returns the calls they got.
    """
    assert await async_setup_component(hass, "persistent_notification", {})
    assert await async_setup_component(hass, "zone", {})

    calls: list[ServiceCall] = []
    for domain, action in (
        ("light", "turn_off"),
        ("fan", "turn_on_for"),
        ("vacuum", "start"),
    ):
        hass.services.async_register(domain, action, calls.append)
    return calls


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
    """Make the house that has what every idea needs."""
    for entity_id, state, attributes, area_id in _HOUSE:
        _put(hass, entity_id, state, attributes, area_id)


def _rows(result: Any) -> dict[str, dict[str, Any]]:
    """Return the drafted ideas of a list, by their ID.

    The ideas of the catalogue are tested in `test_idea_catalogue`.
    """
    assert not result.error, result.data
    return {row["id"]: row for row in result.data["ideas"] if row["draft"]}


def test_there_are_ten_to_twelve_ideas() -> None:
    """Test the list starts with a handful, each with a draft or a helper."""
    assert 10 <= len(IDEAS) <= 12  # noqa: PLR2004
    for idea in IDEAS.values():
        assert idea.spook, f"{idea.id} says which of Spook's features it uses"
        assert (idea.kind == "helper") == (idea.helper is not None)


def test_no_dashes_in_what_people_read() -> None:
    """Test the texts of the ideas use no em or en dash, like everything Spook says."""
    for path in sorted(IDEAS_PATH.glob("*.yaml")):
        text = path.read_text(encoding="utf-8")
        assert not set(text) & _DASHES, path.name


@pytest.mark.parametrize("idea_id", sorted(IDEAS))
def test_every_template_of_an_idea_is_formatted(idea_id: str) -> None:
    """Test the templates Spook hands out are written the way it tells agents to."""
    assert not draft_checking.templates_to_format(IDEAS[idea_id].template)


@pytest.mark.usefixtures("house")
async def test_every_idea_fits_the_house_that_has_it(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house with everything gets every idea, in full."""
    result = await call(_LIST, hass_admin_user, fit="all", limit=50, draft=True)

    rows = _rows(result)
    assert set(rows) == set(IDEAS)
    assert {row["fit"] for row in rows.values()} == {"full"}
    assert result.data["total"] == len(IDEAS)
    assert result.data["ideas_known"] > len(IDEAS)


@pytest.mark.parametrize("idea_id", sorted(IDEAS))
@pytest.mark.usefixtures("house")
async def test_an_idea_does_not_fit_without_what_it_needs(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, idea_id: str
) -> None:
    """Test the same house, without anything one idea needs, does not get it."""
    for need in IDEAS[idea_id].needs:
        for state in wanted_states(hass, need.wanted):
            hass.states.async_remove(state.entity_id)

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", limit=50, draft=True))

    assert idea_id not in rows


async def test_an_empty_house_gets_no_ideas(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house with nothing gets nothing, and is told so."""
    result = await call(_LIST, hass_admin_user, draft=True)

    assert result.data["ideas"] == []
    assert result.data["total"] == 0
    assert "None of Spook's ideas" in result.data["hint"]


@pytest.mark.usefixtures("areas")
async def test_a_partial_fit_says_what_is_missing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a house with half of an idea gets it, with what it lacks.

    Lights in the kitchen but no motion sensor there, and a person but no
    robot vacuum.
    """
    _put(hass, "light.kitchen", "on", {}, "kitchen")
    _put(hass, "person.frenck", "home", _TRACKED, None)

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))

    lights_off = rows["lights_off_when_empty"]
    assert lights_off["fit"] == "partial"
    assert lights_off["areas"] == [
        {
            "area_id": "kitchen",
            "area": "Kitchen",
            "missing": ["a motion, occupancy or presence sensor in the same area"],
        }
    ]
    vacuum = rows["vacuum_when_away"]
    assert vacuum["fit"] == "partial"
    assert vacuum["missing"] == ["a robot vacuum"]
    assert vacuum["found"]["people"]["count"] == 1
    # Both lights and a person: that one fits in full.
    assert rows["everyone_left"]["fit"] == "full"

    # By default only the full fits, with a count of the others.
    result = await call(_LIST, hass_admin_user, draft=True)
    assert set(_rows(result)) == {"everyone_left"}
    assert "2 more fit in part" in result.data["next"]

    rows = _rows(await call(_LIST, hass_admin_user, fit="partial", draft=True))
    assert set(rows) == {"lights_off_when_empty", "vacuum_when_away"}

    result = await call(_START, hass_admin_user, idea="vacuum_when_away")
    assert result.error
    assert "a robot vacuum" in result.data["error"]

    result = await call(_START, hass_admin_user, idea="lights_off_when_empty")
    assert result.error
    assert "No area has everything" in result.data["error"]


@pytest.mark.usefixtures("areas")
async def test_a_guess_is_said_to_be_one(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea that guesses what a plug powers says so.

    A plug named for a washing machine is named, first; a plug named for
    nothing is only a guess.
    """
    _put(
        hass,
        "sensor.desk_plug_power",
        "40",
        {"device_class": "power", "unit_of_measurement": "W"},
        "office",
    )

    row = _rows(await call(_LIST, hass_admin_user, draft=True))["appliance_done"]
    assert row["assumes"] == {"appliance": "your washing machine, dryer or dishwasher"}
    assert row["named"] == {"appliance": []}

    _put(
        hass,
        "sensor.plug_3_power",
        "1",
        {
            "device_class": "power",
            "unit_of_measurement": "W",
            "icon": "mdi:washing-machine",
        },
        "laundry",
    )

    row = _rows(await call(_LIST, hass_admin_user, draft=True))["appliance_done"]
    assert row["named"] == {"appliance": ["sensor.plug_3_power"]}
    assert row["found"]["appliance"]["count"] == 2  # noqa: PLR2004
    assert row["found"]["appliance"]["examples"][0] == {
        "entity_id": "sensor.plug_3_power",
        "name": "Plug 3 power",
        "device": None,
        "area": "Laundry",
    }

    result = await call(_START, hass_admin_user, idea="appliance_done")
    assert result.data["filled_in"] == {"appliance": ["sensor.plug_3_power"]}
    assert result.data["others"] == {"appliance": ["sensor.desk_plug_power"]}
    assert result.data["assumes"] == {
        "appliance": "your washing machine, dryer or dishwasher"
    }


@pytest.mark.usefixtures("house")
async def test_limit_and_offset(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the list is read in pages, and says how to read on."""
    first = await call(_LIST, hass_admin_user, limit=5, draft=True)
    second = await call(_LIST, hass_admin_user, limit=5, offset=5, draft=True)

    assert len(first.data["ideas"]) == 5  # noqa: PLR2004
    assert "offset 5" in first.data["next"]
    assert not set(_rows(first)) & set(_rows(second))

    last = await call(
        _LIST, hass_admin_user, limit=5, offset=len(IDEAS) - 1, draft=True
    )
    assert len(last.data["ideas"]) == 1
    assert "offset" not in last.data["next"]


@pytest.mark.usefixtures("house")
async def test_a_draft_that_breaks_a_rule_in_this_house_says_where_to_read(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what the linter finds in a started draft names the topic of its rule.

    No draft breaks a rule in the house of these tests, the test below holds
    them to that. So the linter is told to find one.
    """
    rule = RULES_BY_ID["light_mireds"]
    found = [(rule, Hit("actions[0]", "color_temp"))]

    with patch.object(draft_checking, "lint", return_value=found):
        result = await call(_START, hass_admin_user, idea="lights_off_when_empty")

    assert not result.error, result.data
    assert result.data["lint"] == [
        {"rule": "light_mireds", "where": "actions[0]", "found": "color_temp"}
    ]
    assert set(result.data["rules"]) == {"light_mireds"}
    assert result.data["next"].endswith(
        "The draft breaks a rule in this house, see lint. "
        "Read spook__best_practices for how to write this today: "
        f"topic {rule.topic} for light_mireds."
    )


def _an_iphone(hass: HomeAssistant) -> None:
    """Give the house an iPhone with the companion app, which reads no alert_once."""

    def _nothing(_call: ServiceCall) -> None:
        return None

    hass.services.async_register("notify", "mobile_app_iphone", _nothing)
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "iPhone", "os_name": "iOS"}
    ).add_to_hass(hass)


@pytest.mark.parametrize("phone", [False, True], ids=["sidebar", "iphone"])
@pytest.mark.parametrize(
    "idea_id", sorted(idea.id for idea in IDEAS.values() if idea.kind != "helper")
)
@pytest.mark.usefixtures("house")
async def test_every_draft_passes_check_draft(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    idea_id: str,
    *,
    phone: bool,
) -> None:
    """Test every draft an idea starts names only what is there, written well.

    Told in the sidebar, and on an iPhone: the phone that reads no
    alert_once, so the one the linter is strictest about. Spook's own ideas
    pass Spook's own linter, wherever they notify.
    """
    if phone:
        _an_iphone(hass)

    result = await call(_START, hass_admin_user, idea=idea_id)

    assert not result.error, result.data
    assert "${" not in str(result.data["draft"])
    assert "spook__save_config" in result.data["next"]

    # Nothing found, so nothing to read up on, and no rows about it.
    assert "spook__best_practices" not in result.data["next"]
    assert "lint" not in result.data

    checked = await call(
        "spook__check_draft",
        hass_admin_user,
        kind=result.data["kind"],
        config=result.data["draft"],
    )

    assert not checked.error, checked.data
    assert "invalid" not in checked.data
    assert checked.data["unknown"] == {}
    assert checked.data["lint"] == []
    assert checked.data["clean"] is True

    # And Home Assistant takes it, with every option of Spook's triggers and
    # conditions checked by their own schemas.
    validated = await async_validate_config_item(hass, idea_id, result.data["draft"])
    assert validated is not None
    assert validated.validation_error is None, validated.validation_error


@pytest.mark.parametrize(
    "idea_id", sorted(idea.id for idea in IDEAS.values() if idea.kind == "helper")
)
@pytest.mark.usefixtures("house")
async def test_every_helper_takes_its_options(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, idea_id: str
) -> None:
    """Test every helper an idea starts gets options its setup takes."""
    result = await call(_START, hass_admin_user, idea=idea_id)

    assert not result.error, result.data
    assert "spook__create_helper" in result.data["next"]
    options = result.data["options"]
    assert "${" not in str(options)
    _HELPER_SCHEMAS[result.data["helper"]](options)

    # What it is about is there, and its reading comes along.
    for entity_ids in result.data["filled_in"].values():
        for entity_id in entity_ids:
            assert hass.states.get(entity_id) is not None
            assert entity_id in result.data["readings"]


@pytest.mark.usefixtures("house")
async def test_start_idea_fills_in_the_house(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a draft about an area is filled in with that area, and its entities."""
    result = await call(_START, hass_admin_user, idea="window_open_heating")

    assert result.data["area"] == {"area_id": "living_room", "area": "Living room"}
    assert result.data["filled_in"] == {
        "windows": ["binary_sensor.living_room_window"],
        "thermostat": ["climate.living_room"],
    }
    assert result.data["notify"]["via"] == "persistent_notification"
    assert "companion app" in result.data["notify"]["why"]
    assert "notify_choices" not in result.data
    draft = result.data["draft"]
    assert draft["actions"][0]["action"] == "persistent_notification.create"
    assert draft["alias"] == "Window open in Living room while heating"
    condition = draft["triggers"][0]["options"]["condition"]
    assert condition[0]["entity_id"] == ["binary_sensor.living_room_window"]
    # Set to heat, or heating in a mode that cools as well.
    assert condition[1] == {
        "condition": "or",
        "conditions": [
            {"condition": "state", "entity_id": "climate.living_room", "state": "heat"},
            {
                "condition": "state",
                "entity_id": "climate.living_room",
                "attribute": "hvac_action",
                "state": "heating",
            },
        ],
    }


@pytest.mark.usefixtures("house")
async def test_start_idea_takes_a_phone_to_notify(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a phone with the companion app gets the notification."""

    def _nothing(_call: ServiceCall) -> None:
        return None

    hass.services.async_register("notify", "mobile_app_pixel", _nothing)
    hass.services.async_register("notify", "mobile_app_iphone", _nothing)

    result = await call(_START, hass_admin_user, idea="leak_alert")

    assert result.data["notify"] == {"via": "notify.mobile_app_iphone"}
    assert result.data["notify_choices"] == [
        "notify.mobile_app_iphone",
        "notify.mobile_app_pixel",
    ]
    assert _notify_steps(result.data["draft"]) == [
        "notify.mobile_app_iphone",
        "notify.mobile_app_iphone",
    ]

    # A phone to tell: the list has nothing to say about notifications.
    rows = _rows(await call(_LIST, hass_admin_user, limit=50, draft=True))
    assert "notify" not in rows["leak_alert"]


@pytest.mark.usefixtures("house")
async def test_list_says_when_a_notification_goes_to_the_sidebar(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea that notifies says so when no phone would hear it."""
    rows = _rows(await call(_LIST, hass_admin_user, limit=50, draft=True))

    assert rows["leak_alert"]["notify"]["via"] == "persistent_notification"
    # One that notifies nobody has nothing to say about it.
    assert "notify" not in rows["lights_off_when_empty"]


@pytest.mark.usefixtures("house")
async def test_start_idea_takes_other_entities(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the entities can be picked, and only ones that fit the role."""
    result = await call(
        _START,
        hass_admin_user,
        idea="appliance_done",
        entities={"appliance": "sensor.desk_plug_power"},
    )
    assert result.data["filled_in"] == {"appliance": ["sensor.desk_plug_power"]}
    assert result.data["draft"]["alias"] == "Desk plug is done"

    result = await call(
        _START,
        hass_admin_user,
        idea="appliance_done",
        entities={"appliance": "sensor.remote_battery"},
    )
    assert result.error
    assert "is not a power sensor" in result.data["error"]

    result = await call(
        _START,
        hass_admin_user,
        idea="appliance_done",
        entities={"dryer": "sensor.desk_plug_power"},
    )
    assert result.error
    assert "only: appliance" in result.data["error"]

    # In the area of the idea, or not at all.
    result = await call(
        _START,
        hass_admin_user,
        idea="calibrate_temperature",
        area="living_room",
        entities={"temperature": "sensor.living_room_thermostat_temperature"},
    )
    assert result.data["options"]["entity_id"] == (
        "sensor.living_room_thermostat_temperature"
    )
    _put(
        hass,
        "binary_sensor.office_window",
        "off",
        {"device_class": "window"},
        "office",
    )
    result = await call(
        _START,
        hass_admin_user,
        idea="window_open_heating",
        entities={"windows": ["binary_sensor.office_window"]},
    )
    assert result.error
    assert "is not in Living room" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_start_idea_refuses_a_pick_the_draft_would_not_use(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a pick for a role the draft picks by area itself is refused.

    The draft turns off every light of the area; taking one light and
    quietly turning off all of them is not what was asked.
    """
    result = await call(
        _START,
        hass_admin_user,
        idea="lights_off_when_empty",
        entities={"lights": ["light.kitchen"]},
    )

    assert result.error
    assert "does not name entities for lights" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_start_idea_refuses_an_empty_pick(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an empty list for a role is no pick, and no draft without it."""
    result = await call(
        _START, hass_admin_user, idea="window_open_heating", entities={"windows": []}
    )

    assert result.error
    assert "windows needs at least one entity" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_start_idea_refuses_what_it_cannot_fill(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an unknown idea, or an area without what it needs, is said so."""
    result = await call(_START, hass_admin_user, idea="make_tea_on_mars")
    assert result.error
    assert "spook__list_ideas" in result.data["error"]

    result = await call(
        _START, hass_admin_user, idea="lights_off_when_empty", area="bathroom"
    )
    assert result.error
    assert "bathroom has nothing" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_start_idea_refuses_an_area_for_the_whole_house(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area for an idea about the whole house is refused, not ignored.

    Everybody leaving is about the whole house: a draft for the living room
    would still turn off every light, whatever the person asked for.
    """
    result = await call(
        _START, hass_admin_user, idea="everyone_left", area="living_room"
    )

    assert result.error
    assert "about the whole house" in result.data["error"]
    assert "leave area out" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_ideas_are_for_administrators(paulus: User, call: CallTool) -> None:
    """Test somebody who is no administrator gets no ideas, nor drafts."""
    for name, args in ((_LIST, {}), (_START, {"idea": "leak_alert"})):
        result = await call(name, paulus, **args)
        assert result.error
        assert "administrators only" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_ideas_tell_nothing_without_a_user(call: CallTool) -> None:
    """Test a request without a user hears nothing about the people of the house.

    Both only read, but what fits names the people, and a voice satellite in
    the hallway does not tell whoever walks by.
    """
    for name, args in ((_LIST, {}), (_START, {"idea": "everyone_left"})):
        result = await call(name, None, **args)

        assert result.error
        assert set(result.data) == {"error"}
        assert "signed-in administrator" in result.data["error"]
        assert "person." not in str(result.data)


async def _run_draft(
    hass: HomeAssistant, user: MockUser, call: CallTool, idea_id: str
) -> dict[str, Any]:
    """Start an idea and run its draft as an automation, as if it was saved."""
    result = await call(_START, user, idea=idea_id)
    assert not result.error, result.data
    draft = result.data["draft"]

    assert await async_setup_component(
        hass, "automation", {"automation": [{"id": idea_id, **draft}]}
    )
    await hass.async_block_till_done()
    return draft


def _notify_steps(draft: dict[str, Any]) -> list[str]:
    """Return the actions the leak alert notifies with: the warning, then the clear."""
    return [
        option["sequence"][0]["action"] for option in draft["actions"][-1]["choose"]
    ]


def _warnings(services: list[ServiceCall]) -> list[str]:
    """Return what was said, without taking a notification away."""
    return [
        service.data["message"]
        for service in services
        if service.data["message"] != "clear_notification"
    ]


async def _wait(hass: HomeAssistant, minutes: int) -> None:
    """Let some minutes go by."""
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=minutes))
    await hass.async_block_till_done()


@pytest.mark.usefixtures("areas")
async def test_everybody_away_includes_somebody_at_work(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test the lights go off when one is at work and the other leaves.

    At work is a zone of its own, not `not_home`: away all the same.
    """
    _put(hass, "light.kitchen", "on", {}, "kitchen")
    _put(hass, "person.frenck", "Work", _TRACKED, None)
    _put(hass, "person.paulus", "home", _TRACKED, None)
    await _run_draft(hass, hass_admin_user, call, "everyone_left")

    hass.states.async_set("person.paulus", "not_home", _TRACKED)
    await hass.async_block_till_done()
    await _wait(hass, 6)

    assert [service.service for service in services] == ["turn_off"]


@pytest.mark.usefixtures("areas")
async def test_people_without_a_tracker_do_not_count(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person nothing follows is no person to wait for.

    Their state is unknown forever, so nobody would ever be away.
    """
    _put(hass, "light.kitchen", "on", {}, "kitchen")
    _put(hass, "vacuum.robot", "docked", {}, None)
    _put(hass, "person.guest", "unknown", {"device_trackers": []}, None)

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))

    assert rows["everyone_left"]["fit"] == "partial"
    assert rows["everyone_left"]["missing"] == [
        "a person, so Home Assistant knows who is away"
    ]
    assert rows["vacuum_when_away"]["fit"] == "partial"


@pytest.mark.usefixtures("areas")
async def test_lights_off_watches_every_sensor_of_the_area(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test the draft picks the sensors by area, also one unavailable now.

    One sensor is unavailable while the idea is started. There is no list of
    entity IDs to leave it out of: the area and the device classes pick. The
    one that is up going clear turns the lights off.
    """
    _put(hass, "light.kitchen", "on", {}, "kitchen")
    _put(
        hass,
        "binary_sensor.kitchen_motion",
        "on",
        {"device_class": "motion"},
        "kitchen",
    )
    _put(
        hass,
        "binary_sensor.kitchen_presence",
        "unavailable",
        {"device_class": "presence"},
        "kitchen",
    )

    draft = await _run_draft(hass, hass_admin_user, call, "lights_off_when_empty")

    trigger = draft["triggers"][0]
    assert trigger["target"] == {"area_id": "kitchen"}
    assert trigger["options"]["device_class"] == ["motion", "occupancy", "presence"]
    assert draft["actions"][0]["target"] == {"area_id": "kitchen"}

    hass.states.async_set(
        "binary_sensor.kitchen_motion", "off", {"device_class": "motion"}
    )
    await hass.async_block_till_done()
    await _wait(hass, 11)

    assert [service.service for service in services] == ["turn_off"]


@pytest.mark.usefixtures("areas")
async def test_by_device_class_goes_by_the_entity_registry(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a leak sensor Spook's state trigger would not pick does not count.

    The trigger picks leak sensors by the device class in the entity
    registry, so a new one joins by itself. One that only has it in its
    state is never picked, so it does not make the idea fit.
    """
    hass.states.async_set(
        "binary_sensor.yaml_leak", "off", {"device_class": "moisture"}
    )
    assert "leak_alert" not in _rows(
        await call(_LIST, hass_admin_user, fit="all", draft=True)
    )

    _put(hass, "binary_sensor.sink_leak", "off", {"device_class": "moisture"}, None)
    row = _rows(await call(_LIST, hass_admin_user, draft=True))["leak_alert"]
    assert row["found"]["leak"]["count"] == 1


@pytest.mark.usefixtures("areas")
async def test_entities_about_the_device_itself_do_not_count(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a diagnostic entity is no washing machine.

    A battery level is diagnostic on most devices, and still a battery.
    """
    _put(
        hass,
        "sensor.washer_wifi_power",
        "1",
        {"device_class": "power", "unit_of_measurement": "W"},
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    _put(
        hass,
        "sensor.remote_battery",
        "14",
        {"device_class": "battery", "unit_of_measurement": "%"},
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))

    assert "appliance_done" not in rows
    assert rows["low_battery_digest"]["found"]["batteries"]["count"] == 1


@pytest.mark.usefixtures("areas")
async def test_a_guess_goes_by_whole_words_and_the_energy_dashboard(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a lamp in the laundry room is not named a washing machine.

    A plug called anything is, when the energy dashboard calls it the
    washing machine.
    """
    power = {"device_class": "power", "unit_of_measurement": "W"}
    _put(hass, "sensor.laundry_room_lamp_power", "8", power, None)
    _put(hass, "sensor.plug_7_power", "2", power, None)

    row = _rows(await call(_LIST, hass_admin_user, draft=True))["appliance_done"]
    assert row["named"] == {"appliance": []}

    hass.config.components.add("energy")
    manager = Mock(
        data={
            "device_consumption": [
                {"stat_consumption": "sensor.plug_7_power", "name": "Wasmachine"}
            ]
        }
    )
    with patch(
        "custom_components.spook.ideas.house_ideas.async_get_manager",
        AsyncMock(return_value=manager),
    ):
        row = _rows(await call(_LIST, hass_admin_user, draft=True))["appliance_done"]

    assert row["named"] == {"appliance": ["sensor.plug_7_power"]}


@pytest.mark.usefixtures("areas")
async def test_start_idea_says_when_its_pick_is_a_guess(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a pick nothing names is said to be one, with what to ask."""
    power = {"device_class": "power", "unit_of_measurement": "W"}
    _put(hass, "sensor.desk_plug_power", "40", power, None)

    result = await call(_START, hass_admin_user, idea="appliance_done")

    assert result.data["named"] == {"appliance": []}
    assert result.data["unsure"] == {
        "appliance": (
            "Nothing in this house is named as your washing machine, dryer or "
            "dishwasher. sensor.desk_plug_power was picked by name only."
        )
    }
    assert "First ask the person which entity is appliance" in result.data["next"]

    # Named by the person, it is no guess anymore.
    result = await call(
        _START,
        hass_admin_user,
        idea="appliance_done",
        entities={"appliance": "sensor.desk_plug_power"},
    )
    assert "unsure" not in result.data
    assert "First ask" not in result.data["next"]

    # Named by its own name, neither.
    _put(hass, "sensor.washing_machine_power", "3", power, None)
    result = await call(_START, hass_admin_user, idea="appliance_done")
    assert result.data["named"] == {"appliance": ["sensor.washing_machine_power"]}
    assert "unsure" not in result.data


@pytest.mark.parametrize(
    ("thermostat", "passes"),
    [
        (("heat", None), True),
        (("heat", "idle"), True),
        (("cool", None), False),
        (("fan_only", None), False),
        (("unavailable", None), False),
        # A mode that heats and cools: only while it heats.
        (("heat_cool", "heating"), True),
        (("heat_cool", "cooling"), False),
        (("auto", "cooling"), False),
        (("auto", None), False),
    ],
)
@pytest.mark.usefixtures("house")
async def test_window_open_only_counts_while_heating(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    thermostat: tuple[str, str | None],
    passes: bool,  # noqa: FBT001
) -> None:
    """Test an open window is only a problem while the thermostat heats.

    The thermostat is its mode, and what it is doing in it.
    """
    mode, action = thermostat
    result = await call(_START, hass_admin_user, idea="window_open_heating")
    conditions = result.data["draft"]["triggers"][0]["options"]["condition"]
    config = await condition.async_validate_condition_config(
        hass, {"condition": "and", "conditions": conditions}
    )
    check = await condition.async_from_config(hass, config)

    hass.states.async_set(
        "binary_sensor.living_room_window", "on", {"device_class": "window"}
    )
    hass.states.async_set(
        "climate.living_room",
        mode,
        {"hvac_action": action} if action else {},
    )

    assert check(hass) is passes


@pytest.mark.usefixtures("house")
async def test_an_offset_past_the_end_says_so(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test reading on past the last idea is told, not an empty page."""
    result = await call(_LIST, hass_admin_user, offset=40, draft=True)

    assert result.data["ideas"] == []
    assert "past the end" in result.data["hint"]


@pytest.mark.usefixtures("areas")
async def test_nobody_is_away_while_somebody_is_unknown(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test somebody Home Assistant lost track of keeps the lights on.

    Unknown is not knowing where they are, not away. Once they turn up
    away, everybody is.
    """
    _put(hass, "light.kitchen", "on", {}, "kitchen")
    _put(hass, "person.frenck", "home", _TRACKED, None)
    _put(hass, "person.paulus", "unknown", _TRACKED, None)
    await _run_draft(hass, hass_admin_user, call, "everyone_left")

    hass.states.async_set("person.frenck", "not_home", _TRACKED)
    await hass.async_block_till_done()
    await _wait(hass, 6)
    assert services == []

    hass.states.async_set("person.paulus", "Work", _TRACKED)
    await hass.async_block_till_done()
    await _wait(hass, 12)
    assert [service.service for service in services] == ["turn_off"]


@pytest.mark.usefixtures("areas")
async def test_the_vacuum_waits_for_somebody_unknown(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the vacuum does not start while somebody could still be home."""
    _put(hass, "vacuum.robot", "docked", {}, None)
    _put(hass, "person.frenck", "not_home", _TRACKED, None)
    _put(hass, "person.paulus", "unknown", _TRACKED, None)

    result = await call(_START, hass_admin_user, idea="vacuum_when_away")
    conditions = result.data["draft"]["conditions"]
    unknown = next(item for item in conditions if item["condition"] == "not")
    config = await condition.async_validate_condition_config(hass, unknown)
    check = await condition.async_from_config(hass, config)

    assert check(hass) is False
    hass.states.async_set("person.paulus", "Work", _TRACKED)
    assert check(hass) is True


@pytest.mark.usefixtures("areas")
async def test_a_thermostat_that_only_cools_does_not_fit(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an air conditioner is no heating to leave a window open for."""
    _put(
        hass,
        "binary_sensor.office_window",
        "off",
        {"device_class": "window"},
        "office",
    )
    _put(hass, "climate.office", "cool", {"hvac_modes": ["off", "cool"]}, "office")

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))
    assert rows["window_open_heating"]["fit"] == "partial"

    result = await call(_START, hass_admin_user, idea="window_open_heating")
    assert result.error


@pytest.mark.usefixtures("areas")
@pytest.mark.parametrize("modes", [["off", "heat_cool"], ["off", "cool", "auto"]])
async def test_a_thermostat_that_heats_in_another_mode_fits(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, modes: list[str]
) -> None:
    """Test a heat pump without a plain heat mode is heating all the same."""
    _put(
        hass,
        "binary_sensor.office_window",
        "off",
        {"device_class": "window"},
        "office",
    )
    _put(hass, "climate.office", modes[-1], {"hvac_modes": modes}, "office")

    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))
    assert rows["window_open_heating"]["fit"] == "full"


@pytest.mark.usefixtures("areas")
async def test_a_draft_watches_what_is_unavailable_now_too(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a window that is down while the draft is made is in it all the same.

    It comes back, and then an open window is an open window. A temperature
    sensor that is down now is exactly the one a staleness watch is for.
    """
    window = {"device_class": "window"}
    _put(hass, "binary_sensor.living_room_window", "off", window, "living_room")
    _put(
        hass,
        "binary_sensor.living_room_door_window",
        "unavailable",
        window,
        "living_room",
    )
    _put(hass, "climate.living_room", "heat", {"hvac_modes": ["heat"]}, "living_room")
    temperature = {"device_class": "temperature", "unit_of_measurement": "°C"}
    _put(hass, "sensor.attic_temperature", "unavailable", temperature, None)
    _put(hass, "sensor.hall_temperature", "19", temperature, None)

    result = await call(_START, hass_admin_user, idea="window_open_heating")
    assert result.data["filled_in"]["windows"] == [
        "binary_sensor.living_room_door_window",
        "binary_sensor.living_room_window",
    ]

    result = await call(_START, hass_admin_user, idea="sensor_fell_silent")
    assert result.data["filled_in"]["sensors"] == [
        "sensor.attic_temperature",
        "sensor.hall_temperature",
    ]


@pytest.mark.usefixtures("areas")
async def test_readings_include_every_pick(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the reading of a pick past the first ten comes along too."""
    temperature = {"device_class": "temperature", "unit_of_measurement": "°C"}
    for number in range(12):
        _put(
            hass,
            f"sensor.office_{number:02}_temperature",
            "20",
            temperature,
            "office",
        )

    result = await call(
        _START,
        hass_admin_user,
        idea="calibrate_temperature",
        entities={"temperature": "sensor.office_11_temperature"},
    )

    assert result.data["readings"]["sensor.office_11_temperature"] == "20 °C"


@pytest.mark.usefixtures("areas")
async def test_the_battery_digest_only_lists_percentages(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a battery in volts is not low at 3: it is no percentage at all."""
    _put(
        hass,
        "sensor.remote_battery",
        "14",
        {"device_class": "battery", "unit_of_measurement": "%"},
        None,
    )
    _put(
        hass,
        "sensor.doorbell_battery_voltage",
        "3.1",
        {"device_class": "battery", "unit_of_measurement": "V"},
        None,
    )

    result = await call(_START, hass_admin_user, idea="low_battery_digest")
    low = result.data["draft"]["actions"][0]["variables"]["low"]

    assert template.Template(low, hass).async_render() == ["Remote battery (14%)"]


@pytest.mark.usefixtures("areas")
async def test_an_energy_dashboard_name_stays_with_its_meter(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the other channel of the same plug is not the washing machine.

    A plug with two channels has two appliances on it. The dashboard names
    the meter it counts, and nothing else on the device.
    """
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "plug")}
    )
    power = {"device_class": "power", "unit_of_measurement": "W"}
    registry = er.async_get(hass)
    for channel in ("plug_channel_1_power", "plug_channel_2_power"):
        _put(hass, f"sensor.{channel}", "2", power, None)
        registry.async_update_entity(f"sensor.{channel}", device_id=device.id)

    hass.config.components.add("energy")
    manager = Mock(
        data={
            "device_consumption": [
                {
                    "stat_consumption": "sensor.plug_channel_1_power",
                    "name": "Wasmachine",
                }
            ]
        }
    )
    with patch(
        "custom_components.spook.ideas.house_ideas.async_get_manager",
        AsyncMock(return_value=manager),
    ):
        row = _rows(await call(_LIST, hass_admin_user, draft=True))["appliance_done"]

    assert row["named"] == {"appliance": ["sensor.plug_channel_1_power"]}


def _phone_of(hass: HomeAssistant, person: str, device_name: str, tracker: str) -> None:
    """Give a person a phone with the companion app, the way the app sets it up.

    The app's entry holds the name of the phone, which names its notify
    action, and its device tracker is the one the person follows.
    """
    entry = MockConfigEntry(domain="mobile_app", data={"device_name": device_name})
    entry.add_to_hass(hass)
    er.async_get(hass).async_get_or_create(
        "device_tracker",
        "mobile_app",
        tracker,
        suggested_object_id=tracker,
        config_entry=entry,
    )
    hass.states.async_set(
        f"person.{person}",
        "home",
        {"device_trackers": [f"device_tracker.{tracker}"]},
    )


@pytest.mark.usefixtures("house")
async def test_a_warning_goes_to_the_phone_of_a_person(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the phone of a person is picked over a display with the app.

    A display at a desk has the companion app too, and comes first by name.
    Nobody carries it: a leak reported there reaches nobody who is out.
    """

    def _nothing(_call: ServiceCall) -> None:
        return None

    hass.services.async_register("notify", "mobile_app_desk_display", _nothing)
    hass.services.async_register("notify", "mobile_app_frenck_s_phone", _nothing)
    _phone_of(hass, "frenck", "Frenck's Phone", "frenck_s_phone")

    result = await call(_START, hass_admin_user, idea="leak_alert")

    assert result.data["notify"] == {"via": "notify.mobile_app_frenck_s_phone"}
    assert result.data["notify_choices"] == [
        "notify.mobile_app_frenck_s_phone",
        "notify.mobile_app_desk_display",
    ]
    assert _notify_steps(result.data["draft"]) == [
        "notify.mobile_app_frenck_s_phone",
        "notify.mobile_app_frenck_s_phone",
    ]


@pytest.mark.usefixtures("areas")
async def test_a_moisture_sensor_outside_is_no_leak_sensor(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test a rain sensor is left out of the leak alert, and never warns.

    Outside by its name, by its area, or by the floor of its area: each
    tells rain, not a leak. The draft picks by device class, so it has to
    leave them out by entity ID, or a shower would set it off.
    """
    floor = fr.async_get(hass).async_create("Outside")
    area_registry = ar.async_get(hass)
    garden = area_registry.async_create("Garden")
    shed = area_registry.async_create("Shed", floor_id=floor.floor_id)

    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.rain_detector", "off", moisture, None)
    _put(hass, "binary_sensor.water_sensor", "off", moisture, garden.id)
    _put(hass, "binary_sensor.shed_moisture", "off", moisture, shed.id)
    outside = [
        "binary_sensor.rain_detector",
        "binary_sensor.shed_moisture",
        "binary_sensor.water_sensor",
    ]

    # Only sensors outside: there is no leak sensor in this house.
    assert "leak_alert" not in _rows(
        await call(_LIST, hass_admin_user, fit="all", draft=True)
    )

    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")
    hass.services.async_register("notify", "mobile_app_pixel", services.append)
    # An Android phone, which alerts once for a notification it replaces.
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "Pixel", "os_name": "Android"}
    ).add_to_hass(hass)

    result = await call(_START, hass_admin_user, idea="leak_alert")
    assert not result.error, result.data
    assert result.data["filled_in"] == {"leak": ["binary_sensor.sink_leak"]}
    draft = result.data["draft"]
    assert draft["variables"] == {"left_out": outside}
    assert draft["triggers"][0]["options"]["exclude_target"] == {"entity_id": outside}
    assert "unknown" not in result.data
    assert "lint" not in result.data

    validated = await async_validate_config_item(hass, "leak_alert", draft)
    assert validated is not None
    assert validated.validation_error is None, validated.validation_error

    await _run_draft(hass, hass_admin_user, call, "leak_alert")

    # It rains: nothing to warn about.
    for entity_id in outside:
        hass.states.async_set(entity_id, "on", moisture)
    await hass.async_block_till_done()
    assert services == []

    # The sink leaks: only the sink is named.
    sink = {**moisture, "friendly_name": "Sink leak"}
    hass.states.async_set("binary_sensor.sink_leak", "on", sink)
    await hass.async_block_till_done()
    assert [service.data["message"] for service in services] == [
        "Water detected by Sink leak."
    ]


@pytest.mark.usefixtures("areas")
async def test_a_leak_while_nothing_watched_is_still_told(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test the leak alert looks at the house again after a reload.

    The sink started leaking while Home Assistant was down, or before the
    automation was saved. No sensor changes after: an alert that only waits
    for a change would never say a word about it. Run at any moment, the
    draft says what is wet now, and nothing when nothing is.
    """
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "on", moisture, "kitchen")
    _put(hass, "binary_sensor.boiler_leak", "off", moisture, "kitchen")
    hass.services.async_register("notify", "mobile_app_pixel", services.append)
    await _run_draft(hass, hass_admin_user, call, "leak_alert")

    hass.bus.async_fire("automation_reloaded")
    await hass.async_block_till_done()
    assert [service.data["message"] for service in services] == [
        "Water detected by Sink leak."
    ]

    # Dry again: the notification is taken away, by its tag.
    services.clear()
    sink = {**moisture, "friendly_name": "Sink leak"}
    hass.states.async_set("binary_sensor.sink_leak", "off", sink)
    await hass.async_block_till_done()
    assert [service.data for service in services] == [
        {"message": "clear_notification", "data": {"tag": "water_leak"}}
    ]


@pytest.mark.usefixtures("areas")
async def test_a_leak_without_a_phone_keeps_one_notification_in_the_sidebar(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the leak alert without a phone replaces its notification, and dismisses it.

    Home Assistant's own notifications take no tag: the draft goes by the
    ID of the notification instead. Another look while it is wet keeps one.
    """
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")
    draft = await _run_draft(hass, hass_admin_user, call, "leak_alert")
    assert _notify_steps(draft) == [
        "persistent_notification.create",
        "persistent_notification.dismiss",
    ]

    sink = {**moisture, "friendly_name": "Sink leak"}
    hass.states.async_set("binary_sensor.sink_leak", "on", sink)
    await hass.async_block_till_done()
    hass.bus.async_fire("automation_reloaded")
    await hass.async_block_till_done()
    shown = _async_get_or_create_notifications(hass)
    assert list(shown) == ["water_leak"]
    assert shown["water_leak"]["message"] == "Water detected by Sink leak."

    hass.states.async_set("binary_sensor.sink_leak", "off", sink)
    await hass.async_block_till_done()
    assert not _async_get_or_create_notifications(hass)


@pytest.mark.usefixtures("house")
async def test_an_automation_that_does_it_already_is_named(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a leak alert written by hand is named, and only that one.

    One that triggers on the same sensor and does something else, one that
    only hands an action name on as data, and one that notifies about
    another sensor, do not cover the idea. Entity IDs split by commas count.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "kitchen_leak_detected",
                    "alias": "Kitchen leak detected",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "binary_sensor.front_door, binary_sensor.sink_leak",
                            "to": "on",
                        }
                    ],
                    "actions": [
                        {
                            "action": "persistent_notification.create",
                            "data": {"message": "Leak!"},
                        }
                    ],
                },
                {
                    "id": "close_the_water",
                    "alias": "Close the water",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "binary_sensor.sink_leak",
                            "to": "on",
                        }
                    ],
                    "actions": [
                        {"action": "light.turn_off", "target": {"entity_id": "all"}}
                    ],
                },
                {
                    "id": "tell_the_hub",
                    "alias": "Tell the hub",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "binary_sensor.sink_leak",
                            "to": "on",
                        }
                    ],
                    "actions": [
                        {
                            "event": "leak",
                            "event_data": {"action": "persistent_notification.create"},
                        }
                    ],
                },
                {
                    "id": "front_door_open",
                    "alias": "Front door open",
                    "triggers": [
                        {"trigger": "state", "entity_id": "binary_sensor.front_door"}
                    ],
                    "actions": [
                        {
                            "action": "persistent_notification.create",
                            "data": {"message": "Door!"},
                        }
                    ],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    result = await call(_START, hass_admin_user, idea="leak_alert")

    assert result.data["already_covered_by"] == [
        {
            "entity_id": "automation.kitchen_leak_detected",
            "name": "Kitchen leak detected",
            "why": (
                "It triggers on binary_sensor.sink_leak and calls "
                "persistent_notification.create, like this draft."
            ),
        }
    ]
    assert "already_covered_by" in result.data["next"]
    # And why the draft goes by Spook's trigger, for whoever reads it.
    assert "device class" in result.data["why_spook"]

    # The list says so too, before anything is started.
    rows = _rows(await call(_LIST, hass_admin_user, limit=50, draft=True))
    assert (
        rows["leak_alert"]["already_covered_by"] == (result.data["already_covered_by"])
    )
    # None found is an answer too, and said as one.
    assert rows["lights_off_when_empty"]["already_covered_by"] == []

    result = await call(_START, hass_admin_user, idea="lights_off_when_empty")
    assert result.data["already_covered_by"] == []
    assert "already_covered_by" not in result.data["next"]


@pytest.mark.usefixtures("areas")
async def test_a_leak_sensor_gone_missing_clears_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test a sensor that dropped off the network is not taken for a dry one.

    Once it is back, and dry, that is what lets the notification go.
    """
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "on", moisture, "kitchen")
    _put(hass, "binary_sensor.boiler_leak", "off", moisture, "kitchen")
    hass.services.async_register("notify", "mobile_app_pixel", services.append)
    await _run_draft(hass, hass_admin_user, call, "leak_alert")
    cleared = {"message": "clear_notification", "data": {"tag": "water_leak"}}

    hass.states.async_set("binary_sensor.boiler_leak", "unavailable", moisture)
    hass.states.async_set("binary_sensor.sink_leak", "off", moisture)
    await hass.async_block_till_done()
    assert cleared not in [service.data for service in services]

    hass.states.async_set("binary_sensor.boiler_leak", "off", moisture)
    await hass.async_block_till_done()
    assert [service.data for service in services][-1:] == [cleared]


@pytest.mark.usefixtures("areas")
async def test_every_moisture_sensor_outside_is_left_out(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    services: list[ServiceCall],
) -> None:
    """Test the leak alert leaves out every sensor outside it can come across.

    Spook's state trigger watches every moisture sensor in the entity
    registry, of every entity category, with a state or without. The draft's
    template reads every state that says moisture. A sensor outside that
    only one of them sees still tells rain: it is left out all the same.
    """
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")

    # In the registry, but without a state yet: its integration is still
    # starting.
    er.async_get(hass).async_get_or_create(
        "binary_sensor",
        "test",
        "roof_moisture",
        suggested_object_id="roof_moisture",
        original_device_class="moisture",
    )
    # About the device itself, and wet.
    _put(
        hass,
        "binary_sensor.garden_valve_rain",
        "on",
        moisture,
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    # Not in the registry at all, and wet.
    hass.states.async_set(
        "binary_sensor.outdoor_moisture",
        "on",
        {"friendly_name": "Outdoor moisture", **moisture},
    )
    hass.services.async_register("notify", "mobile_app_pixel", services.append)

    draft = await _run_draft(hass, hass_admin_user, call, "leak_alert")
    outside = [
        "binary_sensor.garden_valve_rain",
        "binary_sensor.outdoor_moisture",
        "binary_sensor.roof_moisture",
    ]
    assert draft["variables"] == {"left_out": outside}

    # Another look at the house: only rain is wet, nothing to warn about.
    hass.bus.async_fire("automation_reloaded")
    await hass.async_block_till_done()
    assert _warnings(services) == []

    # The roof sensor comes up: it rains on it, still nothing.
    hass.states.async_set("binary_sensor.roof_moisture", "on", moisture)
    await hass.async_block_till_done()
    assert _warnings(services) == []


@pytest.mark.usefixtures("areas")
async def test_start_idea_refuses_a_pick_of_what_it_watches_by_device_class(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a leak sensor cannot be picked: the draft watches every one.

    The draft names the sensors it leaves out, not those it watches. Taking
    one sensor and quietly watching all of them is not what was asked.
    """
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")
    _put(hass, "binary_sensor.boiler_leak", "off", moisture, "kitchen")

    result = await call(
        _START,
        hass_admin_user,
        idea="leak_alert",
        entities={"leak": ["binary_sensor.sink_leak"]},
    )

    assert result.error
    assert "does not name entities for leak" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_a_draft_that_names_what_is_not_there_says_so(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a started draft comes with what spook__check_draft finds in it.

    Each draft is made to be clean, and the test above holds them to that
    in the house of these tests. A house can still differ, so the check is
    told to find a ghost, and the answer has to carry it.
    """
    with patch.object(
        draft_checking,
        "async_check_draft",
        AsyncMock(return_value={"services": ["notify.mobile_app_gone"]}),
    ):
        result = await call(_START, hass_admin_user, idea="leak_alert")

    assert not result.error, result.data
    assert result.data["unknown"] == {"services": ["notify.mobile_app_gone"]}
    assert "lint" not in result.data
    assert result.data["next"].endswith(
        "The draft names what this house does not have, see unknown: "
        "fix it before saving."
    )


def _on_device(
    hass: HomeAssistant,
    entity_ids: list[str],
    *,
    integration: str = "test",
    name: str = "Device",
) -> dr.DeviceEntry:
    """Put entities on one device, of an integration, by the name it has."""
    entry = MockConfigEntry(domain=integration)
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(integration, name)},
        name=name,
    )
    for entity_id in entity_ids:
        er.async_get(hass).async_update_entity(entity_id, device_id=device.id)
    return device


@pytest.mark.usefixtures("areas")
async def test_a_leak_alert_on_a_floor_covers_the_idea(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that targets a floor watches the sensors on it.

    Written for the floor, it names no sensor at all. The floor stands for
    every sensor in its areas, the way Home Assistant works it out, and a
    label does the same for what carries it.
    """
    floor = fr.async_get(hass).async_create("Ground floor")
    ar.async_get(hass).async_update("kitchen", floor_id=floor.floor_id)
    moisture = {"device_class": "moisture"}
    _put(hass, "binary_sensor.sink_leak", "off", moisture, "kitchen")
    _put(hass, "binary_sensor.boiler_leak", "off", moisture, None)
    label = lr.async_get(hass).async_create("Leak sensors")
    er.async_get(hass).async_update_entity(
        "binary_sensor.boiler_leak", labels={label.label_id}
    )

    def _leak(automation_id: str, target: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": automation_id,
            "alias": automation_id.replace("_", " ").capitalize(),
            "triggers": [
                {
                    "trigger": "spook.state_changed",
                    "target": target,
                    "options": {"to": "on"},
                }
            ],
            "actions": [
                {"action": "persistent_notification.create", "data": {"message": "!"}}
            ],
        }

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _leak("leak_detected", {"floor_id": floor.floor_id}),
                _leak("boiler_leak", {"label_id": label.label_id}),
                _leak("upstairs", {"floor_id": "upstairs"}),
            ]
        },
    )
    await hass.async_block_till_done()

    rows = _rows(await call(_LIST, hass_admin_user, limit=50, draft=True))

    covered = rows["leak_alert"]["already_covered_by"]
    assert [found["entity_id"] for found in covered] == [
        "automation.boiler_leak",
        "automation.leak_detected",
    ]
    assert "binary_sensor.sink_leak" in covered[1]["why"]


@pytest.mark.usefixtures("house")
async def test_an_appliance_that_says_it_is_done_covers_the_idea(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation on the operation state of a washer covers the idea.

    Home Connect says when a run is done, so the automation reads no power
    at all, and notifies through the person's own script. A power sensor
    for the idea is beside the point.
    """
    hass.states.async_set("sensor.washer_operation_state", "run")
    hass.states.async_set("event.dishwasher_program_finished", "unknown")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "washer_done",
                    "alias": "Washer done",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "sensor.washer_operation_state",
                            "to": "finished",
                        }
                    ],
                    "actions": [
                        {
                            "action": "script.notify_everyone",
                            "data": {"message": "Washer done"},
                        }
                    ],
                },
                {
                    "id": "dishwasher_done",
                    "alias": "Dishwasher done",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "event.dishwasher_program_finished",
                        }
                    ],
                    "actions": [{"action": "tts.speak", "data": {"message": "Done"}}],
                },
                {
                    # Reads the operation state, and only turns a light off.
                    "id": "washer_light",
                    "alias": "Washer light",
                    "triggers": [
                        {
                            "trigger": "state",
                            "entity_id": "sensor.washer_operation_state",
                        }
                    ],
                    "actions": [{"action": "light.turn_off"}],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    rows = _rows(await call(_LIST, hass_admin_user, limit=50, draft=True))

    covered = rows["appliance_done"]["already_covered_by"]
    assert [found["entity_id"] for found in covered] == [
        "automation.dishwasher_done",
        "automation.washer_done",
    ]
    assert covered[1]["why"] == (
        "It triggers on sensor.washer_operation_state and calls "
        "script.notify_everyone, like this draft."
    )


async def _notify_script(hass: HomeAssistant) -> None:
    """Give the house its own notification script, with a message and a title."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "send_it": {
                    "alias": "Melding sturen",
                    "fields": {"message": {}, "title": {}},
                    "sequence": [],
                },
                "notify_lights": {
                    # Says notify, but takes no message.
                    "fields": {"color": {}},
                    "sequence": [],
                },
                "notify_person": {
                    # Takes a message, but requires who to send it to: a
                    # draft hands it only its message and title.
                    "fields": {"message": {}, "recipient": {"required": True}},
                    "sequence": [],
                },
            }
        },
    )
    await hass.async_block_till_done()


@pytest.mark.usefixtures("house")
async def test_a_draft_notifies_through_the_persons_own_script(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the person's own notification script is used over a phone.

    It knows where the notifications of the house go. Only what it takes is
    handed to it.
    """
    hass.services.async_register("notify", "mobile_app_pixel", lambda _call: None)
    await _notify_script(hass)

    result = await call(_START, hass_admin_user, idea="door_left_open")

    assert not result.error, result.data
    assert result.data["notify"]["via"] == "script.send_it"
    assert "Melding sturen" in result.data["notify"]["why"]
    assert result.data["notify_choices"] == [
        "script.send_it",
        "notify.mobile_app_pixel",
    ]
    assert result.data["draft"]["actions"] == [
        {
            "action": "script.send_it",
            "data": {
                "title": "Door open",
                "message": "{{ trigger.to_state.name }} has been open for ten minutes.",
            },
        }
    ]
    assert "unknown" not in result.data
    assert "lint" not in result.data


@pytest.mark.usefixtures("house")
async def test_a_draft_that_clears_its_notification_skips_the_script(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a draft that takes its notification back notifies directly.

    A script only sends: the all clear of the leak alert cannot go through
    it. The answer says why the script was passed over.
    """
    hass.services.async_register("notify", "mobile_app_pixel", lambda _call: None)
    await _notify_script(hass)

    result = await call(_START, hass_admin_user, idea="leak_alert")

    assert result.data["notify"]["via"] == "notify.mobile_app_pixel"
    assert "Melding sturen is not used" in result.data["notify"]["why"]
    assert _notify_steps(result.data["draft"]) == [
        "notify.mobile_app_pixel",
        "notify.mobile_app_pixel",
    ]


@pytest.mark.usefixtures("areas")
async def test_door_left_open_only_takes_doors_of_the_building(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the doors of appliances and cars, and what only says door, are left out.

    A dishwasher opens its door after every run, a car on every trip, an
    oven is no way in. A sensor that says airing at night is possible is no
    door, whatever its device class.
    """
    door = {"device_class": "door"}
    _put(hass, "binary_sensor.front_door", "off", door, None)
    _put(hass, "binary_sensor.door", "off", door, None)
    _on_device(hass, ["binary_sensor.door"], integration="home_connect", name="Bosch")
    _put(hass, "binary_sensor.oven_door", "off", door, None)
    # A car of no integration Spook knows, called anything: GPS follows it.
    _put(hass, "binary_sensor.back_door", "off", door, None)
    _put(hass, "device_tracker.location", "home", {"source_type": "gps"}, None)
    _on_device(
        hass, ["binary_sensor.back_door", "device_tracker.location"], name="Model 3"
    )
    # A door sensor on the wifi, that the router tracks too: it stays put.
    _put(hass, "binary_sensor.garden_door", "off", door, None)
    _put(hass, "device_tracker.shelly", "home", {"source_type": "router"}, None)
    _on_device(
        hass, ["binary_sensor.garden_door", "device_tracker.shelly"], name="Shelly"
    )
    _put(hass, "binary_sensor.fridge", "off", door, None)
    _on_device(hass, ["binary_sensor.fridge"], name="Koelkast")
    _put(hass, "binary_sensor.nachtventilatie_mogelijk", "off", door, None)

    result = await call(_START, hass_admin_user, idea="door_left_open")

    assert not result.error, result.data
    assert result.data["filled_in"] == {
        "doors": ["binary_sensor.front_door", "binary_sensor.garden_door"]
    }


@pytest.mark.usefixtures("areas")
async def test_a_vacuum_that_counts_its_own_maintenance_gets_a_repair(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a vacuum's own counters come before a reminder every 30 days.

    A Roborock knows how long its filter and brushes have left; a device can
    say maintenance is needed outright. The draft raises a repair while one
    is due, and removes it once the counter is reset.
    """
    duration = {"device_class": "duration", "unit_of_measurement": "h"}
    _put(hass, "vacuum.roborock", "docked", {}, None)
    _put(
        hass,
        "sensor.roborock_filter_time_left",
        "0",
        duration,
        None,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    _put(hass, "sensor.roborock_main_brush_time_left", "120", duration, None)
    _put(hass, "binary_sensor.roborock_onderhoud_nodig", "off", {}, None)
    # On the vacuum, but no counter.
    _put(
        hass,
        "sensor.roborock_battery",
        "80",
        {"device_class": "battery", "unit_of_measurement": "%"},
        None,
    )
    _on_device(
        hass,
        [
            "vacuum.roborock",
            "sensor.roborock_filter_time_left",
            "sensor.roborock_main_brush_time_left",
            "binary_sensor.roborock_onderhoud_nodig",
            "sensor.roborock_battery",
        ],
        integration="roborock",
        name="Roborock",
    )
    # Spook's own, standing in like the actions of the fixture.
    for action in ("create", "remove"):
        hass.services.async_register("repairs", action, lambda _call: None)

    result = await call(_START, hass_admin_user, idea="vacuum_maintenance")

    assert not result.error, result.data
    assert result.data["kind"] == "automation"
    assert result.data["instead_of"]["helper"] == "spook_recurring_task"
    assert [found["entity_id"] for found in result.data["own_counters"]] == [
        "binary_sensor.roborock_onderhoud_nodig",
        "sensor.roborock_filter_time_left",
        "sensor.roborock_main_brush_time_left",
    ]
    draft = result.data["draft"]
    assert draft["actions"][0]["repeat"]["for_each"] == [
        "binary_sensor.roborock_onderhoud_nodig",
        "sensor.roborock_filter_time_left",
        "sensor.roborock_main_brush_time_left",
    ]
    assert "unknown" not in result.data
    assert "lint" not in result.data

    validated = await async_validate_config_item(hass, "vacuum_counters", draft)
    assert validated is not None
    assert validated.validation_error is None, validated.validation_error


@pytest.mark.usefixtures("areas")
async def test_a_vacuum_without_counters_keeps_the_fixed_interval(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a vacuum that counts nothing gets the recurring task, and a litter box none.

    A self-cleaning litter box shows up as a vacuum. It is no robot vacuum.
    """
    _put(hass, "vacuum.litter_robot_4", "docked", {}, None)
    rows = _rows(await call(_LIST, hass_admin_user, fit="all", draft=True))
    assert "vacuum_maintenance" not in rows

    _put(hass, "vacuum.robot", "docked", {}, None)
    result = await call(_START, hass_admin_user, idea="vacuum_maintenance")

    assert not result.error, result.data
    assert result.data["helper"] == "spook_recurring_task"
    assert result.data["filled_in"] == {"vacuum": ["vacuum.robot"]}
    assert "own_counters" not in result.data


@pytest.mark.usefixtures("areas")
async def test_a_filter_idea_points_at_the_counters_of_the_house(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea of the catalogue about a filter names the counters there are."""
    _put(
        hass,
        "sensor.cooker_hood_filter_remaining",
        "12",
        {"unit_of_measurement": "d"},
        None,
    )
    _put(hass, "sensor.living_room_temperature", "21", {}, None)

    result = await call(_START, hass_admin_user, idea="filter_change_reminder")

    assert [found["entity_id"] for found in result.data["own_counters"]] == [
        "sensor.cooker_hood_filter_remaining"
    ]
    assert "own_counters" in result.data["next"]


@pytest.mark.usefixtures("house")
async def test_every_answer_suggests_an_icon_and_a_category(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a started idea leads with an icon and a category to save it with.

    One the house has already is used as the house spells it.
    """
    cr.async_get(hass).async_create(scope="automation", name="water")

    result = await call(_START, hass_admin_user, idea="leak_alert")

    assert list(result.data)[:2] == ["icon", "category"]
    assert result.data["icon"] == "spook:water-leak-sensor-alert"
    assert result.data["category"] == "water"
    assert "has the automation category water already" in result.data["looks"]

    result = await call(_START, hass_admin_user, idea="filter_change_reminder")
    assert result.data["icon"] == "mdi:thermostat"
    assert result.data["category"] == "Climate"
    assert result.data["idea_category"] == "climate"


def test_every_icon_of_an_idea_is_drawn() -> None:
    """Test every icon an idea or category suggests is one there is.

    Spook's own are read from its icon set. The `mdi:` ones are checked
    against the frontend's list when it is installed.
    """
    # The readers the icon repair uses, for the same lists.
    # pylint: disable-next=protected-access
    spook_icons = icon_checking._load_spook_icons()  # noqa: SLF001
    # pylint: disable-next=protected-access
    mdi_icons = icon_checking._load_mdi_icons()  # noqa: SLF001
    assert spook_icons is not None

    icons = {idea.icon for idea in IDEAS.values()} | {
        icon for _name, icon in CATEGORY_LOOKS.values()
    }
    assert None not in icons, "every idea has an icon"
    for icon in icons:
        prefix, _, name = str(icon).partition(":")
        if prefix == "spook":
            assert name in spook_icons, icon
        else:
            assert prefix == "mdi", icon
            if mdi_icons is not None:
                assert name in mdi_icons.names, icon

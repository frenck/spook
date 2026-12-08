"""Tests for the spook__describe tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    issue_registry as ir,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.tools.describe import _next
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners
from custom_components.spook.llm_tools.base import MAX_LIMIT
from custom_components.spook.house.things import Thing
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__describe"

# More automations naming the lamp than a limit of one shows.
_LAMP_AUTOMATIONS = ("one", "two")

_ISSUE = "automation_unknown_attribute_references_automation.wake_up_1a2b3c4d"


@pytest.fixture
async def house(hass: HomeAssistant) -> dr.DeviceEntry:
    """Return a lamp in the bedroom upstairs, used by an automation.

    The light has no area of its own, so it is where its device is. One
    automation switches it on, one only names the lamp, a dashboard shows it.
    """
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    bedroom = ar.async_get(hass).async_create("Bedroom", floor_id=upstairs.floor_id)
    cosy = lr.async_get(hass).async_create("Cosy")

    entry = MockConfigEntry(domain="hue", title="Hue bridge")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    lamp = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "lamp")},
        name="Bedside lamp",
        manufacturer="Signify",
        model="Hue Go",
    )
    lamp = device_registry.async_update_device(lamp.id, area_id=bedroom.id)

    entity_registry = er.async_get(hass)
    light = entity_registry.async_get_or_create(
        "light",
        "hue",
        "lamp",
        suggested_object_id="bedside",
        config_entry=entry,
        device_id=lamp.id,
    )
    entity_registry.async_update_entity(light.entity_id, labels={cosy.label_id})
    hass.states.async_set("light.bedside", "on", {"friendly_name": "Bedside lamp"})

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "wake_up",
                    "alias": "Wake up",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "light.bedside"},
                        }
                    ],
                },
                {
                    "id": "lamp_off",
                    "alias": "Lamp off",
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {
                            "action": "light.turn_off",
                            "target": {"device_id": lamp.id},
                        }
                    ],
                },
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    return lamp


@pytest.mark.usefixtures("house")
async def test_describe_an_entity(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an entity comes with its device, area, floor, labels and usages."""
    result = await call(_NAME, hass_admin_user, reference="light.bedside")

    assert not result.error
    data = result.data
    assert data["kind"] == "entity"
    assert data["name"] == "Bedside lamp"
    assert data["state"]["state"] == "on"
    assert data["integration"] == "hue"
    assert data["config_entry"]["title"] == "Hue bridge"
    assert data["device"]["name"] == "Bedside lamp"
    assert data["area"] == {
        "area_id": "bedroom",
        "name": "Bedroom",
        "from_device": True,
    }
    assert data["floor"] == {"floor_id": "upstairs", "name": "Upstairs"}
    assert data["labels"] == [{"label_id": "cosy", "name": "Cosy"}]
    assert data["used_in"]["total"] == 1
    assert data["used_in"]["usages"][0]["id"] == "automation.wake_up"
    assert data["spook_issues"] == []
    assert "spook__rename_impact" in data["next"]


@pytest.mark.usefixtures("house")
async def test_describe_an_automation(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation is an entity, with where to edit it."""
    result = await call(_NAME, hass_admin_user, reference="automation.wake_up")

    assert result.data["edit_url"] == "/config/automation/edit/wake_up"


@pytest.mark.usefixtures("house")
async def test_describe_names_spook_issues(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an issue is about the automation, and names the entity it found."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        _ISSUE,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_attribute_references",
    )
    async_get_issue_owners(hass)[_ISSUE] = IssueOwner(
        "entity", "automation.wake_up", ("light.bedside",)
    )

    automation = await call(_NAME, hass_admin_user, reference="automation.wake_up")
    light = await call(_NAME, hass_admin_user, reference="light.bedside")

    assert [issue["role"] for issue in automation.data["spook_issues"]] == ["about_it"]
    assert [issue["role"] for issue in light.data["spook_issues"]] == ["names_it"]
    assert light.data["spook_issues"][0]["issue_id"] == _ISSUE
    assert "spook__explain_ghost" in light.data["next"]


async def test_describe_a_device(
    hass_admin_user: MockUser,
    call: CallTool,
    house: dr.DeviceEntry,
) -> None:
    """Test a device comes with its entities, and the automations naming it."""
    result = await call(_NAME, hass_admin_user, reference=house.id)

    data = result.data
    assert data["kind"] == "device"
    assert data["manufacturer"] == "Signify"
    assert data["area"] == {"area_id": "bedroom", "name": "Bedroom"}
    assert data["entities"] == {
        "total": 1,
        "rows": [{"entity_id": "light.bedside", "state": "on"}],
    }
    assert [usage["id"] for usage in data["used_in"]["usages"]] == [
        "automation.lamp_off"
    ]
    # Only automations and scripts are read for a device, and it says so.
    assert "Dashboards." in data["used_in"]["not_looked_at"]


@pytest.mark.usefixtures("house")
async def test_describe_an_area_by_name(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area is found by its name, with what is in it."""
    result = await call(_NAME, hass_admin_user, reference="bedroom ")

    data = result.data
    assert data["kind"] == "area"
    assert data["floor"] == {"floor_id": "upstairs", "name": "Upstairs"}
    assert data["devices"]["total"] == 1
    assert data["entities"] == {"total": 1, "entity_ids": ["light.bedside"]}

    by_name = await call(_NAME, hass_admin_user, reference="Bedroom")
    assert by_name.data["area_id"] == "bedroom"


@pytest.mark.usefixtures("house")
async def test_describe_a_floor_and_a_label(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a floor lists its areas, and a label what carries it."""
    floor = await call(_NAME, hass_admin_user, reference="upstairs")
    label = await call(_NAME, hass_admin_user, reference="Cosy")

    assert floor.data["areas"] == {
        "total": 1,
        "rows": [{"area_id": "bedroom", "name": "Bedroom"}],
    }
    assert label.data["carried_by"]["entities"] == {
        "total": 1,
        "entity_ids": ["light.bedside"],
    }


async def test_describe_asks_which_one_when_ids_are_shared(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area and a label with the same ID are not picked between."""
    ar.async_get(hass).async_create("Garden")
    lr.async_get(hass).async_create("Garden")

    result = await call(_NAME, hass_admin_user, reference="garden")
    assert result.error
    assert "area and label" in result.data["error"]

    result = await call(_NAME, hass_admin_user, reference="garden", kind="label")
    assert result.data["kind"] == "label"


async def test_describe_what_is_not_there(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a reference to nothing says so, and where to look instead."""
    for reference in ("light.nowhere", "attic"):
        result = await call(_NAME, hass_admin_user, reference=reference)

        assert result.error
        assert "spook__search" in result.data["error"]


async def test_describe_asks_which_one_when_a_name_is_shared(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an ID in another case is no ID for sure, next to a device's name."""
    ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    speaker = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "k")}, name="Kitchen"
    )

    result = await call(_NAME, hass_admin_user, reference="Kitchen")
    assert result.error
    assert "area 'kitchen'" in result.data["error"]
    assert f"device {speaker.id!r}" in result.data["error"]

    result = await call(_NAME, hass_admin_user, reference="kitchen")
    assert result.data["kind"] == "area"


async def test_describe_wants_a_user(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a request without a user is refused: states tell where people are."""
    hass.states.async_set("person.paulus", "home")

    result = await call(_NAME, None, reference="person.paulus")

    assert result.error
    assert result.data["error"].startswith(
        "Spook only tells about people to a signed-in administrator"
    )
    assert "state" not in result.data

    result = await call(_NAME, hass_admin_user, reference="person.paulus")

    assert not result.error
    assert result.data["state"]["state"] == "home"


async def test_describe_leaves_an_unknown_integration_out(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an entity without a registry entry gets no integration made up."""
    hass.states.async_set("sensor.from_rest", "12")

    result = await call(_NAME, hass_admin_user, reference="sensor.from_rest")

    assert "integration" not in result.data
    assert result.data["in_entity_registry"] is False


def _file_issue(hass: HomeAssistant, issue_id: str, owner: IssueOwner) -> None:
    """Raise an issue of Spook's, with what it is about."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=issue_id.rsplit("_", 1)[0],
    )
    async_get_issue_owners(hass)[issue_id] = owner


async def test_describe_a_helper_with_an_issue_on_its_entry(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an issue filed on a helper's config entry is about the helper."""
    entry = MockConfigEntry(domain="template", title="Words")
    entry.add_to_hass(hass)
    er.async_get(hass).async_get_or_create(
        "sensor", "template", "words", suggested_object_id="words", config_entry=entry
    )
    _file_issue(
        hass,
        "template_unknown_entity_references_1",
        IssueOwner("config_entry", entry.entry_id, ("sensor.gone",)),
    )

    result = await call(_NAME, hass_admin_user, reference="sensor.words")

    assert [issue["role"] for issue in result.data["spook_issues"]] == ["about_it"]


@pytest.mark.usefixtures("house")
async def test_describe_finds_attribute_and_state_findings(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the ways a finding writes an entity down name it, a longer ID not."""
    _file_issue(
        hass,
        "automation_unknown_attribute_references_1",
        IssueOwner("entity", "automation.wake_up", ("light.bedside:brightnesss",)),
    )
    _file_issue(
        hass,
        "automation_unknown_state_references_2",
        IssueOwner("entity", "automation.wake_up", ('light.bedside[effect]:"x"',)),
    )
    _file_issue(
        hass,
        "automation_unknown_attribute_references_3",
        IssueOwner("entity", "automation.wake_up", ("light.bedside_2:color",)),
    )

    result = await call(_NAME, hass_admin_user, reference="light.bedside")

    assert {issue["issue_id"] for issue in result.data["spook_issues"]} == {
        "automation_unknown_attribute_references_1",
        "automation_unknown_state_references_2",
    }


async def test_describe_keeps_issues_to_their_kind(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an issue about the label garden is not about the area garden."""
    ar.async_get(hass).async_create("Garden")
    lr.async_get(hass).async_create("Garden")
    _file_issue(hass, "unused_labels_garden", IssueOwner("label", "garden"))
    _file_issue(
        hass,
        "automation_unknown_label_references_1",
        IssueOwner("entity", "automation.water", ("garden",)),
    )

    area = await call(_NAME, hass_admin_user, reference="garden", kind="area")
    label = await call(_NAME, hass_admin_user, reference="garden", kind="label")

    assert area.data["spook_issues"] == []
    assert {
        (issue["issue_id"], issue["role"]) for issue in label.data["spook_issues"]
    } == {
        ("unused_labels_garden", "about_it"),
        ("automation_unknown_label_references_1", "names_it"),
    }


async def test_describe_a_device_points_at_itself_for_more(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device used in more places than shown is asked about again.

    spook__find_usages knows no devices, so pointing there would be a dead end.
    """
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "lamp")}, name="Lamp"
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": name,
                    "alias": name,
                    "triggers": [{"trigger": "event", "event_type": "go"}],
                    "actions": [
                        {"action": "light.turn_off", "target": {"device_id": lamp.id}}
                    ],
                }
                for name in _LAMP_AUTOMATIONS
            ]
        },
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, reference=lamp.id, limit=1)

    assert result.data["used_in"]["total"] == len(_LAMP_AUTOMATIONS)
    assert "spook__find_usages" not in result.data["next"]
    assert "spook__describe with a limit of 2" in result.data["next"]


def test_describe_a_device_says_what_no_limit_reaches() -> None:
    """Test a device used in more places than any limit shows says so."""
    more_than_any_limit = MAX_LIMIT + 1

    said = _next(Thing("device", "lamp"), 20, more_than_any_limit, 0)

    assert f"limit of {MAX_LIMIT} for the first {MAX_LIMIT}" in said
    assert "no tool lists the rest" in said


async def test_describe_a_child_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a child device is found by name, and is where its parent is.

    It has no manufacturer or model of its own, and neither does it have an
    area: it is in the area of the device it is part of, and so are its
    entities.
    """
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    device_registry = dr.async_get(hass)
    bridge = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "bridge")},
        name="Bridge",
        manufacturer="Signify",
    )
    device_registry.async_update_device(bridge.id, area_id=kitchen.id)
    child = device_registry.async_get_or_create_child(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "button")},
        name="Wall button",
        parent_device_id=bridge.id,
    )
    er.async_get(hass).async_get_or_create(
        "event",
        "hue",
        "button",
        suggested_object_id="wall_button",
        config_entry=entry,
        device_id=child.id,
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await call(_NAME, hass_admin_user, reference="Wall button")

    data = result.data
    assert data["device_id"] == child.id
    assert data["part_of"] == {"device_id": bridge.id, "name": "Bridge"}
    assert "manufacturer" not in data
    assert data["config_entry"]["entry_id"] == entry.entry_id
    assert data["area"] == {
        "area_id": kitchen.id,
        "name": "Kitchen",
        "from_device": True,
    }

    entity = await call(_NAME, hass_admin_user, reference="event.wall_button")
    assert entity.data["area"]["area_id"] == kitchen.id

    area = await call(_NAME, hass_admin_user, reference=kitchen.id, kind="area")
    assert child.id in [row["device_id"] for row in area.data["devices"]["rows"]]
    assert "event.wall_button" in area.data["entities"]["entity_ids"]


async def test_describe_matches_a_device_id_in_its_own_case(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device ID in another case finds nothing.

    Home Assistant looks a device up by its ID as written, so an ID in
    capitals is somebody else's.
    """
    entry = MockConfigEntry(domain="hue")
    entry.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("hue", "lamp")}, name="Lamp"
    )

    result = await call(_NAME, hass_admin_user, reference=lamp.id.upper())

    assert result.error
    assert "Nothing in this house" in result.data["error"]


async def test_describe_says_which_dashboards_it_could_not_read(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a dashboard that would not load is said, not skipped in silence."""
    ar.async_get(hass).async_create("Kitchen")
    broken = SimpleNamespace(
        url_path="broken",
        config={},
        async_load=AsyncMock(side_effect=HomeAssistantError),
    )
    hass.data["lovelace"] = SimpleNamespace(dashboards={"broken": broken})

    result = await call(_NAME, hass_admin_user, reference="kitchen", kind="area")

    assert result.data["used_in"]["not_looked_at"] == [
        "Dashboards that would not load: broken."
    ]

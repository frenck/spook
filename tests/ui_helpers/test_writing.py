"""Tests for the tools that make, change and delete helpers.

A house with Home Assistant's own pieces: toggles in storage and in YAML,
Spook's create and delete actions for them, and the template integration
for a helper with a config flow of its own.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import probatio

from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.tools import create_helper
from custom_components.spook.ectoplasms.input_boolean.services import create, delete
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from custom_components.spook.ui_helpers.flows import FlowFinished, async_walk_flow
import pytest
from tests.ectoplasms.homeassistant.tools.garden_hub import BrokenDashboard
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

pytestmark = pytest.mark.usefixtures("spook_translations")

_CREATE = "spook__create_helper"
_UPDATE = "spook__update_helper"
_DELETE = "spook__delete_helper"

_TEMPLATE_SENSOR = {"name": "Outside", "state": "{{ 21 }}"}

# The most submissions a flow gets before it is taken as stuck.
_MAX_STEPS = 10

# A counter with every setting it has, for a rename to leave alone.
_CUPS = {
    "id": "cups",
    "name": "Cups",
    "initial": 0,
    "step": 5,
    "minimum": 0,
    "maximum": 100,
    "restore": True,
}


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    return await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


async def _delete(
    hass: HomeAssistant, user: MockUser, entity_id: str, **tool_args: Any
) -> ToolResult:
    """Delete the way a model does: list first, then confirm with its token."""
    listed = await _call(hass, _DELETE, user, entity_id=entity_id)
    if listed.error:
        return listed
    return await _call(
        hass,
        _DELETE,
        user,
        entity_id=entity_id,
        confirm=listed.data["confirm"],
        **tool_args,
    )


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up toggles from the UI and from YAML, and Spook's tools."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass_storage["input_boolean"] = {
        "key": "input_boolean",
        "version": 1,
        "data": {
            "items": [
                {"id": "away", "name": "Away", "icon": "mdi:walk", "initial": True}
            ]
        },
    }
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"from_yaml": {"name": "From YAML"}}}
    )
    await hass.async_block_till_done()
    create.SpookService(hass).async_register()
    delete.SpookService(hass).async_register()

    # Nothing in the dashboards, for the usages to look through.
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


async def _template_sensor(hass: HomeAssistant, user: MockUser) -> str:
    """Make a template sensor with the tool, and return its entity ID."""
    result = await _call(
        hass,
        _CREATE,
        user,
        helper="template",
        menu=["sensor"],
        options=_TEMPLATE_SENSOR,
    )
    await hass.async_block_till_done()
    assert not result.error, result.data
    return result.data["entity_ids"][0]  # type: ignore[no-any-return]


async def test_create_ui_helper(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """A toggle is made by Spook's own create action, its ID following the name."""
    result = await _call(
        hass,
        _CREATE,
        hass_admin_user,
        helper="input_boolean",
        options={"name": "Guest mode"},
    )

    assert not result.error
    assert result.data == {
        "action": "created",
        "helper": "input_boolean",
        "source": "ui",
        "entity_ids": ["input_boolean.guest_mode"],
        "collection_id": "guest_mode",
        "credit": SPOOK_CREDIT,
    }
    assert hass.states.get("input_boolean.guest_mode") is not None


async def test_create_ui_helper_refused_hands_back_the_fields(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A toggle without a name is refused, with the fields to ask about."""
    result = await _call(hass, _CREATE, hass_admin_user, helper="input_boolean")

    assert result.error
    assert "Nothing was made" in result.data["error"]
    assert "name" in {field["name"] for field in result.data["fields"]}
    assert set(hass.states.async_entity_ids("input_boolean")) == {
        "input_boolean.away",
        "input_boolean.from_yaml",
    }


async def test_create_config_entry_helper(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A template sensor runs through the template integration's own flow."""
    result = await _call(
        hass,
        _CREATE,
        hass_admin_user,
        helper="template",
        menu=["sensor"],
        options={**_TEMPLATE_SENSOR, "not_a_field": 1},
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "created"
    assert result.data["source"] == "config_entry"
    assert result.data["title"] == "Outside"
    assert result.data["entity_ids"] == ["sensor.outside"]
    assert result.data["ignored"] == ["not_a_field"]

    entry = hass.config_entries.async_get_entry(result.data["config_entry_id"])
    assert entry is not None
    assert entry.domain == "template"

    state = hass.states.get("sensor.outside")
    assert state is not None
    assert state.state == "21"


async def test_create_asks_for_the_menu(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Without a pick from the menu, nothing is made and the menu comes back."""
    result = await _call(
        hass, _CREATE, hass_admin_user, helper="template", options=_TEMPLATE_SENSOR
    )

    assert not result.error
    assert result.data["action"] == "nothing_saved"
    assert result.data["needs"] == "menu"
    assert "sensor" in result.data["menu"]
    assert not hass.config_entries.async_entries("template")
    assert not hass.config_entries.flow.async_progress()


async def test_create_asks_for_missing_fields(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A required field not given is asked for, never guessed."""
    result = await _call(
        hass,
        _CREATE,
        hass_admin_user,
        helper="template",
        menu=["sensor"],
        options={"name": "Outside"},
    )

    assert not result.error
    assert result.data["needs"] == "fields"
    assert result.data["step"] == "sensor"
    assert result.data["missing"] == ["state"]
    assert "state" in {field["name"] for field in result.data["fields"]}
    assert not hass.config_entries.async_entries("template")
    assert not hass.config_entries.flow.async_progress()


async def test_create_refuses_what_is_no_helper(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An integration that is not a helper is not set up by this tool."""
    result = await _call(hass, _CREATE, hass_admin_user, helper="light")

    assert result.error
    assert "not a helper" in result.data["error"]


async def test_update_ui_helper(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Only the name changes: what was not given stays, and so does the ID."""
    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="input_boolean.away",
        options={"name": "Out of the house"},
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["changed"] == ["name"]
    assert async_get_storage_collection(hass, "input_boolean").data["away"] == {
        "id": "away",
        "name": "Out of the house",
        "icon": "mdi:walk",
        "initial": True,
    }
    state = hass.states.get("input_boolean.away")
    assert state is not None
    assert state.name == "Out of the house"


# A running schedule waits for the end of its next block, past the test.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_update_schedule_keeps_its_blocks(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_storage: dict[str, Any]
) -> None:
    """Renaming a schedule keeps its time blocks."""
    hass_storage["schedule"] = {
        "key": "schedule",
        "version": 1,
        "minor_version": 1,
        "data": {
            "items": [
                {
                    "id": "work",
                    "name": "Work",
                    "monday": [{"from": "09:00:00", "to": "17:00:00"}],
                }
            ]
        },
    }
    assert await async_setup_component(hass, "schedule", {})
    await hass.async_block_till_done()

    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="schedule.work",
        options={"name": "Office"},
    )

    assert not result.error, result.data
    assert result.data["changed"] == ["name"]
    stored = async_get_storage_collection(hass, "schedule").data["work"]
    assert stored["name"] == "Office"
    assert stored["monday"] == [{"from": "09:00:00", "to": "17:00:00"}]


async def test_update_counter_keeps_its_settings(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_storage: dict[str, Any]
) -> None:
    """Renaming a counter keeps its step and its minimum."""
    hass_storage["counter"] = {
        "key": "counter",
        "version": 1,
        "data": {"items": [_CUPS]},
    }
    assert await async_setup_component(hass, "counter", {})
    await hass.async_block_till_done()

    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="counter.cups",
        options={"name": "Coffee"},
    )

    assert not result.error, result.data
    assert result.data["changed"] == ["name"]
    stored = async_get_storage_collection(hass, "counter").data["cups"]
    assert stored == {**_CUPS, "name": "Coffee"}


async def test_update_ui_helper_refuses_its_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """The ID a helper is stored by does not change."""
    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="input_boolean.away",
        options={"id": "elsewhere"},
    )

    assert result.error
    assert "Nothing changed" in result.data["error"]
    assert "away" in async_get_storage_collection(hass, "input_boolean").data


async def test_update_ui_helper_refuses_a_label(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A label is no setting of a helper, so it reaches no other helper either.

    A UI helper is changed where it is stored, not with an entity action a
    label would widen to every helper that has it.
    """
    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="input_boolean.away",
        options={"name": "Gone", "label_id": "family"},
    )

    assert result.error
    assert "Nothing changed" in result.data["error"]
    stored = async_get_storage_collection(hass, "input_boolean").data["away"]
    assert stored["name"] == "Away"


async def test_update_ui_helper_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A field the collection does not take is refused, and nothing changes."""
    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="input_boolean.away",
        options={"colour": "red"},
    )

    assert result.error
    assert "Nothing changed" in result.data["error"]


async def test_update_config_entry_helper(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A template sensor changes through its options flow, the rest kept."""
    entity_id = await _template_sensor(hass, hass_admin_user)

    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id=entity_id,
        options={"state": "{{ 22 }}"},
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["changed"] == ["state"]
    assert result.data["entity_ids"] == [entity_id]

    state = hass.states.get(entity_id)
    assert state is not None
    assert state.state == "22"
    assert state.name == "Outside"
    assert not hass.config_entries.options.async_progress()


async def test_delete_without_confirm_shows_usages(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Without confirm, what uses the helper comes back, and it stays."""
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "leave",
                "alias": "Leave",
                "triggers": [
                    {"trigger": "state", "entity_id": "input_boolean.away", "to": "on"}
                ],
                "actions": [{"delay": 1}],
            }
        },
    )

    result = await _call(hass, _DELETE, hass_admin_user, entity_id="input_boolean.away")

    assert not result.error
    assert result.data["action"] == "nothing_deleted"
    assert result.data["source"] == "ui"
    assert result.data["used_by_total"] == 1
    assert result.data["used_by"][0]["id"] == "automation.leave"
    assert result.data["used_by"][0]["uses"] == "input_boolean.away"
    assert result.data["confirm"]
    assert hass.states.get("input_boolean.away") is not None


async def test_delete_says_which_dashboards_it_could_not_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a dashboard that would not load is said, not skipped in silence."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={"broken": BrokenDashboard()})

    result = await _call(hass, _DELETE, hass_admin_user, entity_id="input_boolean.away")

    assert not result.error
    assert result.data["not_looked_at"] == ["Dashboards that would not load: broken."]
    assert hass.states.get("input_boolean.away") is not None


async def test_delete_with_confirm(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """With confirm, a UI helper goes through Spook's delete action."""
    result = await _delete(hass, hass_admin_user, "input_boolean.away")
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert result.data["entity_ids"] == ["input_boolean.away"]
    assert hass.states.get("input_boolean.away") is None
    assert er.async_get(hass).async_get("input_boolean.away") is None


async def test_delete_refuses_a_confirm_of_another_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A helper changed since the list keeps its confirm token from deleting it."""
    listed = await _call(hass, _DELETE, hass_admin_user, entity_id="input_boolean.away")
    collection = async_get_storage_collection(hass, "input_boolean")
    await collection.async_update_item("away", {"name": "Away", "icon": "mdi:car"})
    await hass.async_block_till_done()

    result = await _call(
        hass,
        _DELETE,
        hass_admin_user,
        entity_id="input_boolean.away",
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "Nothing was deleted" in result.data["error"]
    assert "away" in collection.data
    assert hass.states.get("input_boolean.away") is not None


async def test_delete_takes_no_yes_without_the_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """The old confirm set to true deletes nothing: only a token of a list does."""
    with pytest.raises(probatio.Invalid):
        await _call(
            hass, _DELETE, hass_admin_user, entity_id="input_boolean.away", confirm=True
        )

    assert hass.states.get("input_boolean.away") is not None
    assert "away" in async_get_storage_collection(hass, "input_boolean").data


async def test_delete_config_entry_helper(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """With confirm, a helper with a config entry has that entry removed."""
    entity_id = await _template_sensor(hass, hass_admin_user)
    entry_id = er.async_get(hass).async_get(entity_id).config_entry_id  # type: ignore[union-attr]

    result = await _delete(hass, hass_admin_user, entity_id)
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert result.data["config_entry_id"] == entry_id
    assert hass.config_entries.async_get_entry(entry_id) is None


@pytest.mark.parametrize(
    ("name", "args"),
    [
        (_DELETE, {"confirm": "0123456789ab"}),
        (_UPDATE, {"options": {"name": "Something else"}}),
    ],
)
async def test_yaml_helper_left_alone(
    hass: HomeAssistant, hass_admin_user: MockUser, name: str, args: dict[str, Any]
) -> None:
    """A helper from YAML is reported with where it lives, and left alone."""
    result = await _call(
        hass, name, hass_admin_user, entity_id="input_boolean.from_yaml", **args
    )

    assert result.error
    assert "set up in YAML" in result.data["error"]
    assert "input_boolean:" in result.data["error"]
    state = hass.states.get("input_boolean.from_yaml")
    assert state is not None
    assert state.name == "From YAML"


async def test_unknown_entity(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """An entity that does not exist is said to not exist."""
    result = await _call(hass, _DELETE, hass_admin_user, entity_id="input_boolean.nope")

    assert result.error
    assert "no helper input_boolean.nope" in result.data["error"]


@pytest.mark.parametrize(
    ("name", "args"),
    [
        (_CREATE, {"helper": "input_boolean", "options": {"name": "Sneaky"}}),
        (_UPDATE, {"entity_id": "input_boolean.away", "options": {"name": "Sneaky"}}),
        (_DELETE, {"entity_id": "input_boolean.away", "confirm": "0123456789ab"}),
    ],
)
async def test_non_admin_refused(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    name: str,
    args: dict[str, Any],
) -> None:
    """Somebody who is not an administrator changes nothing, nor does nobody."""
    for user in (hass_read_only_user, None):
        result = await _call(hass, name, user, **args)
        assert result.error

    state = hass.states.get("input_boolean.away")
    assert state is not None
    assert state.name == "Away"
    assert hass.states.get("input_boolean.sneaky") is None


async def test_update_date_and_time_checks_its_initial(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_storage: dict[str, Any]
) -> None:
    """An initial value that does not parse is refused, not stored to fail later."""
    alarm = {"id": "alarm", "name": "Alarm", "has_date": False, "has_time": True}
    hass_storage["input_datetime"] = {
        "key": "input_datetime",
        "version": 1,
        "data": {"items": [alarm]},
    }
    assert await async_setup_component(hass, "input_datetime", {})
    await hass.async_block_till_done()

    result = await _call(
        hass,
        _UPDATE,
        hass_admin_user,
        entity_id="input_datetime.alarm",
        options={"initial": "not a time"},
    )

    assert result.error
    assert "Nothing changed" in result.data["error"]
    assert async_get_storage_collection(hass, "input_datetime").data["alarm"] == alarm


async def test_create_hands_back_the_fields_of_a_refused_value(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A value out of range comes back with the fields, and nothing is made."""
    result = await _call(
        hass,
        _CREATE,
        hass_admin_user,
        helper="threshold",
        options={
            "name": "Cold",
            "entity_id": "sensor.outside",
            "lower": 5,
            "hysteresis": "lots",
        },
    )

    assert not result.error
    assert result.data["needs"] == "fields"
    assert "hysteresis" in result.data["errors"]
    assert result.data["refused"]
    assert "upper" in {field["name"] for field in result.data["fields"]}
    assert not hass.config_entries.async_entries("threshold")
    assert not hass.config_entries.flow.async_progress()


async def test_create_reports_a_misspelled_field_in_a_section(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A field a section does not have is named as ignored, not lost."""
    result = await _call(
        hass,
        _CREATE,
        hass_admin_user,
        helper="template",
        menu=["sensor"],
        options={
            **_TEMPLATE_SENSOR,
            "additional_options": {"availablity": "{{ true }}"},
        },
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["ignored"] == ["additional_options.availablity"]


async def test_cancelled_create_leaves_no_flow(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A call cancelled halfway closes the flow it started."""
    with (
        patch.object(
            hass.config_entries.flow,
            "async_configure",
            side_effect=asyncio.CancelledError,
        ),
        pytest.raises(asyncio.CancelledError),
    ):
        await _call(
            hass,
            _CREATE,
            hass_admin_user,
            helper="template",
            menu=["sensor"],
            options=_TEMPLATE_SENSOR,
        )

    assert not hass.config_entries.flow.async_progress()


async def test_a_flow_that_finishes_on_its_last_step_is_saved() -> None:
    """The answer to the last submission allowed is read, not taken as stuck."""
    form = {"type": FlowResultType.FORM, "flow_id": "walk", "step_id": "step"}
    done = {"type": FlowResultType.CREATE_ENTRY, "flow_id": "walk", "title": "Done"}
    manager = SimpleNamespace(
        async_configure=AsyncMock(side_effect=[form] * 9 + [done]),
        async_abort=lambda _flow_id: None,
    )

    outcome = await async_walk_flow(
        manager,  # type: ignore[arg-type]
        form,  # type: ignore[arg-type]
        {},
        [],
        keep_current=False,
    )

    assert isinstance(outcome, FlowFinished)
    assert manager.async_configure.await_count == _MAX_STEPS


async def test_delete_removes_what_was_looked_up(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An entity ID that moves to another helper meanwhile does not take it down.

    The usages are looked up between the lookup and the delete. Here, in
    that moment, the helper moves away and another takes its entity ID.
    """
    collection = async_get_storage_collection(hass, "input_boolean")
    await collection.async_create_item({"name": "Other"})
    await hass.async_block_till_done()
    registry = er.async_get(hass)
    listed = await _call(hass, _DELETE, hass_admin_user, entity_id="input_boolean.away")

    async def _rename_meanwhile(*_: Any, **__: Any) -> list[dict[str, str]]:
        registry.async_update_entity(
            "input_boolean.away", new_entity_id="input_boolean.moved"
        )
        registry.async_update_entity(
            "input_boolean.other", new_entity_id="input_boolean.away"
        )
        return []

    with patch(
        "custom_components.spook.ectoplasms.homeassistant.tools.delete_helper.async_used_by",
        _rename_meanwhile,
    ):
        result = await _call(
            hass,
            _DELETE,
            hass_admin_user,
            entity_id="input_boolean.away",
            confirm=listed.data["confirm"],
        )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert "away" not in collection.data
    assert "other" in collection.data
    assert registry.async_get("input_boolean.away") is not None


def test_the_create_tool_names_every_helper_of_spook() -> None:
    """Every helper Spook ships is named, or a model never knows to make it."""
    integrations = Path(create_helper.__file__).parents[3] / "integrations"
    helpers = {
        manifest.parent.name
        for manifest in integrations.glob("spook_*/manifest.json")
        if json.loads(manifest.read_text())["integration_type"] == "helper"
    }

    assert helpers
    for helper in helpers:
        assert helper in create_helper.SpookTool.description

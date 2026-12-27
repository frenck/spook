"""Tests for the spook__why tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
import re
from typing import TYPE_CHECKING
from unittest.mock import patch

from pytest_homeassistant.common import (
    async_fire_time_changed,
    setup_test_component_platform,
)
from pytest_homeassistant.components.recorder.common import async_wait_purge_done

from homeassistant.components.person import async_create_person
from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.db_schema import RecorderRuns
from homeassistant.components.recorder.util import session_scope
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.const import EVENT_CALL_SERVICE, EVENT_HOMEASSISTANT_START
from homeassistant.core import Context, CoreState
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util, ulid as ulid_util

from custom_components.spook.runs.investigation import MAX_DEPTH

import pytest
from tests.ectoplasms.homeassistant.tools.why_house import (
    Light,
    async_automations,
    async_lights,
    async_recorded,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__why"

_MOTION = "binary_sensor.hallway_motion"
_HALLWAY = "light.hallway"

_MOTION_AUTOMATION = {
    "id": "hallway_motion",
    "alias": "Hallway motion",
    "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
    "actions": [{"action": "light.turn_on", "target": {"entity_id": _HALLWAY}}],
}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture
async def hallway(hass: HomeAssistant) -> None:
    """Set up the hallway light, and a motion sensor that is off."""
    await async_lights(hass, "Hallway")
    hass.states.async_set(_MOTION, "off", {"friendly_name": "Hallway motion"})
    await hass.async_block_till_done()


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_person_in_the_ui(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a light somebody turned on in the UI ends at that person."""
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, "Frenck", user_id=hass_admin_user.id)

    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": _HALLWAY},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert not result.error
    [change] = result.data["chain"]
    assert change["step"] == "state_change"
    assert change["from"] == "off"
    assert change["to"] == "on"
    assert change["rests_on"] == ["live_state", "recorder_state"]

    end = result.data["end"]
    assert end["kind"] == "person"
    assert end["user"]["user_id"] == hass_admin_user.id
    assert end["person"] == {"entity_id": "person.frenck", "name": "Frenck"}
    # No automation is in this chain, so no trace is what it rests on.
    assert "trace" not in end["rests_on"]
    assert end["explanation"] == (
        f"Asked for by Frenck, signed in as {hass_admin_user.name}."
    )
    assert re.match(
        r"Hallway went from off to on (today|yesterday) at ", result.data["summary"]
    )


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_person_named_like_their_user_is_named_once(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a person and user with the same name are not named twice."""
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, hass_admin_user.name, user_id=hass_admin_user.id)

    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": _HALLWAY},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert result.data["end"]["explanation"] == f"Asked for by {hass_admin_user.name}."


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_an_automation_on_a_motion_sensor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the chain goes through the automation to the motion sensor.

    The sensor changed with a context of its own and no user, which is all
    Home Assistant knows of a device reporting.
    """
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on", {"friendly_name": "Hallway motion"})
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert not result.error
    light, automation, motion = result.data["chain"]
    assert light["entity_id"] == _HALLWAY
    # In the time zone of the house, as ISO in the chain.
    assert dt_util.parse_datetime(light["when"]).utcoffset() == (
        dt_util.now().utcoffset()
    )
    assert light["from"] == "off"
    assert light["to"] == "on"

    assert automation["step"] == "automation"
    assert automation["entity_id"] == "automation.hallway_motion"
    assert automation["trigger"] == f"state of {_MOTION}"
    assert automation["called"] == "light.turn_on"
    assert automation["at_step"] == "action/0"
    assert automation["trace_id"].startswith("automation:")
    assert automation["rests_on"] == ["recorder_event", "trace"]

    assert motion["entity_id"] == _MOTION
    assert motion["from"] == "off"
    assert motion["to"] == "on"
    assert "trace" in motion["rests_on"]
    assert "recorder_state" in motion["rests_on"]

    end = result.data["end"]
    assert end["kind"] == "device"
    assert end["entity_id"] == _MOTION
    assert "cannot tell these apart" in end["explanation"]
    # Today, or yesterday when the test runs over midnight.
    assert re.match(
        r"Hallway went from off to on (today|yesterday) at \d\d:\d\d, because of "
        r"automation Hallway motion, after Hallway motion went from off to on "
        r"(today|yesterday) at ",
        result.data["summary"],
    )


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_an_automation_on_a_time(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation on a time ends the chain at its trigger."""
    at = dt_util.now() + timedelta(hours=1)
    await async_automations(
        hass,
        {
            "id": "hallway_evening",
            "alias": "Hallway evening",
            "triggers": [{"trigger": "time", "at": at.strftime("%H:%M:%S")}],
            "actions": [{"action": "light.turn_on", "target": {"entity_id": _HALLWAY}}],
        },
    )
    async_fire_time_changed(hass, at.replace(microsecond=0))
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert [link["step"] for link in result.data["chain"]] == [
        "state_change",
        "automation",
    ]
    end = result.data["end"]
    assert end["kind"] == "trigger"
    assert end["entity_id"] == "automation.hallway_evening"
    assert end["trigger"] == "time"
    assert end["platform"] == "time"

    # Off again, so the time it waits for tomorrow is not left behind.
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )


@pytest.mark.usefixtures("recorder_mock")
async def test_a_script_from_an_automation_from_a_button(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a chain through a script, an automation and a button, to a person."""
    await async_lights(hass, "Kitchen")
    assert await async_setup_component(
        hass, "input_button", {"input_button": {"doorbell": {"name": "Doorbell"}}}
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "kitchen_on": {
                    "alias": "Kitchen on",
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": {"entity_id": "light.kitchen"},
                        }
                    ],
                }
            }
        },
    )
    await async_automations(
        hass,
        {
            "id": "doorbell",
            "alias": "Doorbell",
            "triggers": [{"trigger": "state", "entity_id": "input_button.doorbell"}],
            "actions": [{"action": "script.kitchen_on"}],
        },
    )
    await async_recorded(hass)

    await hass.services.async_call(
        "input_button",
        "press",
        {"entity_id": "input_button.doorbell"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="light.kitchen")

    chain = result.data["chain"]
    assert [(link["step"], link.get("entity_id")) for link in chain] == [
        ("state_change", "light.kitchen"),
        ("script", "script.kitchen_on"),
        ("automation", "automation.doorbell"),
        ("state_change", "input_button.doorbell"),
    ]
    assert chain[1]["called"] == "light.turn_on"
    assert chain[2]["called"] == "light.turn_on"
    assert chain[2]["at_step"].startswith("action/0 > script.kitchen_on:")

    end = result.data["end"]
    assert end["kind"] == "person"
    assert end["user"]["user_id"] == hass_admin_user.id
    assert end["person"] is None


@pytest.mark.usefixtures("recorder_mock")
async def test_a_loop_is_stopped(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test contexts that point at each other end the chain, not the loop."""
    first, second = ulid_util.ulid_now(), ulid_util.ulid_now()
    hass.states.async_set(
        "sensor.chicken", "1", context=Context(id=second, parent_id=first)
    )
    hass.states.async_set(
        "sensor.egg", "1", context=Context(id=first, parent_id=second)
    )
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.egg")

    assert [link["entity_id"] for link in result.data["chain"]] == [
        "sensor.egg",
        "sensor.chicken",
    ]
    assert result.data["end"]["kind"] == "loop"


@pytest.mark.usefixtures("recorder_mock")
async def test_a_long_chain_stops_at_the_depth(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a chain longer than the depth stops there, and says so."""
    parent = None
    for index in range(8):
        context = Context(id=ulid_util.ulid_now(), parent_id=parent)
        hass.states.async_set(f"sensor.step_{index}", "1", context=context)
        parent = context.id
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.step_7")

    # The change itself, and one step back for each of the depth.
    assert len(result.data["chain"]) == MAX_DEPTH + 1
    assert result.data["end"]["kind"] == "depth_limit"


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_purged_records_are_said_to_be_gone(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a chain whose records were purged stops, and does not guess."""
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)
    hass.states.async_set(_MOTION, "off")
    await async_recorded(hass)

    hass.data[DATA_TRACE].clear()
    await hass.services.async_call("recorder", "purge", {"keep_days": 0}, blocking=True)
    await async_wait_purge_done(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert [link["step"] for link in result.data["chain"]] == ["state_change"]
    end = result.data["end"]
    assert end["kind"] == "records_gone"
    assert "not on record anymore" in end["explanation"]


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_moment_before_the_records(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a moment the recorder has nothing of is refused, not guessed."""
    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY, when="2020-01-01")

    assert result.error
    assert "has no state change" in result.data["error"]


@pytest.mark.usefixtures("hallway")
async def test_without_the_recorder(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the state now and the traces still tell, and it says so."""
    await async_automations(hass, _MOTION_AUTOMATION)
    hass.states.async_set(_MOTION, "on")
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert [link["step"] for link in result.data["chain"]] == [
        "state_change",
        "automation",
        "state_change",
    ]
    assert result.data["chain"][1]["rests_on"] == ["trace"]
    assert result.data["end"]["kind"] == "device"
    assert "recorder is not loaded" in result.data["notes"][0]


@pytest.mark.usefixtures("hallway")
async def test_who_may_ask(
    hass_admin_user: MockUser,
    hass_read_only_user: MockUser,
    call: CallTool,
) -> None:
    """Test an answer that can name a person wants a signed-in administrator."""
    result = await call(_NAME, None, entity_id=_HALLWAY)
    assert result.error
    assert "signed-in administrator" in result.data["error"]

    result = await call(_NAME, hass_read_only_user, entity_id=_HALLWAY)
    assert result.error
    assert "administrators only" in result.data["error"]

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)
    assert not result.error


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_the_call_that_made_the_change_is_named(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a run that turned the light on and then off names the off call."""
    await async_automations(
        hass,
        {
            "id": "blink",
            "alias": "Blink",
            "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
            "actions": [
                {"action": "light.turn_on", "target": {"entity_id": _HALLWAY}},
                {"action": "light.turn_off", "target": {"entity_id": _HALLWAY}},
            ],
        },
    )
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    light, automation, _motion = result.data["chain"]
    assert light["to"] == "off"
    assert automation["called"] == "light.turn_off"
    assert automation["at_step"] == "action/1"


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_script_in_the_same_run_that_did_not_act_is_left_out(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test sharing a context does not make another script a cause."""
    await async_lights(hass, "Bedroom")
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                name: {
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": {
                                "entity_id": f"light.{name.split('_', maxsplit=1)[0]}"
                            },
                        }
                    ]
                }
                for name in ("bedroom_on", "hallway_on")
            }
        },
    )
    await async_automations(
        hass,
        {
            "id": "evening",
            "alias": "Evening",
            "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
            "actions": [
                {"action": "script.bedroom_on"},
                {"action": "script.hallway_on"},
            ],
        },
    )
    hass.states.async_set(_MOTION, "on")
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert [link.get("entity_id") for link in result.data["chain"]] == [
        _HALLWAY,
        "script.hallway_on",
        "automation.evening",
        _MOTION,
    ]


@pytest.mark.usefixtures("hallway")
async def test_a_later_attribute_change_is_not_dated_back(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test without the recorder, a later attribute write is told as itself.

    Its context is of whoever changed the attribute, not of whoever turned
    the light on, so it must not be passed off as the state change.
    """
    hass.states.async_set(_HALLWAY, "on")
    hass.states.async_set(
        _HALLWAY,
        "on",
        {"brightness": 128},
        context=Context(user_id=hass_admin_user.id),
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    [change] = result.data["chain"]
    assert change["step"] == "attribute_change"
    assert change["when"] == dt_util.as_local(
        hass.states.get(_HALLWAY).last_updated
    ).isoformat(timespec="seconds")
    assert "attribute" in result.data["notes"][-1]


@pytest.mark.usefixtures("recorder_mock")
async def test_an_unloaded_light_is_not_the_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the state Home Assistant writes for an unloaded light is told.

    Unloading a registered entity leaves a state Home Assistant writes
    itself: unavailable, marked as restored, in a context of its own and
    without a user, just like what a device reports.
    """
    lights = await async_lights(hass, "Hallway")
    await lights["Hallway"].platform.async_reset()
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert result.data["chain"][0]["to"] == "unavailable"
    end = result.data["end"]
    assert end["kind"] == "not_loaded"
    assert end["entity_id"] == _HALLWAY
    assert end["rests_on"] == ["live_state"]
    assert "marked it unavailable itself, as restored" in end["explanation"]


@pytest.mark.usefixtures("recorder_mock")
async def test_a_reload_of_a_registered_light_is_not_only_the_device(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a light back after a reload says it can be the reload.

    The recorder leaves out the restored mark of the state before, so a
    reload and a device that reconnects cannot be told apart, and both are
    named.
    """
    lights = await async_lights(hass, "Hallway")
    platform = lights["Hallway"].platform
    await platform.async_reset()
    await hass.async_block_till_done()
    await platform.async_add_entities([Light("Hallway")])
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    [change] = result.data["chain"]
    assert change["from"] == "unavailable"
    assert change["to"] == "off"
    end = result.data["end"]
    assert end["kind"] == "back_from_unavailable"
    assert (
        "the device reconnecting, or its integration being set up again"
        in (end["explanation"])
    )


@pytest.mark.usefixtures("recorder_mock")
async def test_a_light_added_again_after_its_removal(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a light without a registry entry, added again, ends at that.

    Unloading it removes its state, and the recorder keeps that removal.
    """
    light = Light("Hallway", registered=False)
    setup_test_component_platform(hass, "light", [light])
    assert await async_setup_component(hass, "light", {"light": {"platform": "test"}})
    await hass.async_block_till_done()

    platform = light.platform
    await platform.async_reset()
    await hass.async_block_till_done()
    assert hass.states.get(_HALLWAY) is None

    await platform.async_add_entities([Light("Hallway", registered=False)])
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    [change] = result.data["chain"]
    assert change["to"] == "off"
    end = result.data["end"]
    assert end["kind"] == "set_up_again"
    assert end["entity_id"] == _HALLWAY
    assert end["removed"]
    assert end["rests_on"] == ["live_state", "recorder_state"]
    assert "added again" in result.data["summary"]


@pytest.mark.usefixtures("recorder_mock")
async def test_an_empty_state_is_not_a_removal(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an entity that was empty and changed is not called added again.

    An empty string is a state like any other, of a text for example. The
    recorder writes a removal as a row without a state, not an empty one.
    """
    hass.states.async_set("input_text.note", "", {"friendly_name": "Note"})
    await hass.async_block_till_done()
    hass.states.async_set("input_text.note", "Buy milk", {"friendly_name": "Note"})
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="input_text.note")

    [change] = result.data["chain"]
    assert change["from"] == ""
    assert change["to"] == "Buy milk"
    assert result.data["end"]["kind"] == "device"


@pytest.mark.usefixtures("recorder_mock")
async def test_a_state_between_a_removal_and_the_change(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a removal with a state after it is not where the change came from.

    All within microseconds: the state in between is what the change came
    from, which the recorder links to it, so it was not added again.
    """
    hass.states.async_set("sensor.power", "10")
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=1))
    hass.states.async_remove("sensor.power")
    await hass.async_block_till_done()
    freezer.tick(timedelta(microseconds=8))
    hass.states.async_set("sensor.power", "11")
    await hass.async_block_till_done()
    freezer.tick(timedelta(microseconds=7))
    hass.states.async_set("sensor.power", "12")
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.power")

    [change] = result.data["chain"]
    assert change["from"] == "11"
    assert change["to"] == "12"
    assert result.data["end"]["kind"] == "device"


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_back_from_unavailable_says_both(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a light that comes back on the network is not called a reload.

    It is not called the device alone either: the records cannot tell.
    """
    light = hass.data["light"].get_entity(_HALLWAY)
    light.make_unavailable()
    await hass.async_block_till_done()
    light.make_available()
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert result.data["chain"][0]["from"] == "unavailable"
    assert result.data["end"]["kind"] == "back_from_unavailable"


_QUIET_AUTOMATION = {
    "id": "hallway_quiet",
    "alias": "Hallway quiet",
    "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "off"}],
    "actions": [{"action": "light.turn_off", "target": {"entity_id": _HALLWAY}}],
}


@pytest.mark.usefixtures("recorder_mock")
async def test_an_automation_set_up_while_home_assistant_starts(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that turned on at startup is not the device.

    Home Assistant sets up its integrations before it fires its start, so
    the first state of the automation is older than the start event.
    """
    hass.set_state(CoreState.not_running)
    await async_automations(hass, _QUIET_AUTOMATION)
    await hass.async_start()
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="automation.hallway_quiet")

    [change] = result.data["chain"]
    assert change["to"] == "on"
    end = result.data["end"]
    assert end["kind"] == "home_assistant_started"
    assert end["rests_on"] == ["recorder_event"]
    assert "set up while Home Assistant started" in end["explanation"]


@pytest.mark.usefixtures("recorder_mock")
async def test_a_first_state_long_after_the_start_is_not_the_start(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a sensor that shows up long after Home Assistant started is not it."""
    hass.set_state(CoreState.not_running)
    await hass.async_start()
    await hass.async_block_till_done()
    freezer.tick(timedelta(minutes=30))
    hass.states.async_set("sensor.power", "10")
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.power")

    assert result.data["end"]["kind"] == "device"


@pytest.mark.usefixtures("recorder_mock")
async def test_an_automation_set_up_again_by_its_reload(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation changed and reloaded ends at the reload.

    A reload takes a changed automation away, which leaves the unavailable
    state Home Assistant writes itself, and adds it again.
    """
    await async_automations(hass, _QUIET_AUTOMATION)
    changed = {**_QUIET_AUTOMATION, "alias": "Hallway gone quiet"}
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"automation": [changed]},
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="automation.hallway_quiet")

    [change] = result.data["chain"]
    assert change["from"] == "unavailable"
    assert change["to"] == "on"
    end = result.data["end"]
    assert end["kind"] == "reload"
    assert end["reload"] == "automation.reload"
    assert end["rests_on"] == ["recorder_event"]
    assert "does not record" in end["explanation"]


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_reload_of_something_else_is_not_the_reload(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a light back from unavailable after an automation reload is not it."""
    await async_automations(hass, _QUIET_AUTOMATION)
    light = hass.data["light"].get_entity(_HALLWAY)
    light.make_unavailable()
    await hass.async_block_till_done()
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"automation": [_QUIET_AUTOMATION]},
    ):
        await hass.services.async_call("automation", "reload", blocking=True)
    light.make_available()
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert result.data["end"]["kind"] == "back_from_unavailable"


@pytest.mark.usefixtures("recorder_mock", "hallway")
async def test_a_reload_called_after_the_light_came_back_is_not_it(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a reload called seconds after a light is back did not bring it back.

    A call of a reload action comes before what it sets up. Only an event
    that says a reload is done can come after.
    """
    light = hass.data["light"].get_entity(_HALLWAY)
    light.make_unavailable()
    await hass.async_block_till_done()
    light.make_available()
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=5))
    hass.bus.async_fire(
        EVENT_CALL_SERVICE,
        {
            "domain": "homeassistant",
            "service": "reload_config_entry",
            "service_data": {"entity_id": [_HALLWAY]},
        },
    )
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_HALLWAY)

    assert result.data["end"]["kind"] == "back_from_unavailable"


@pytest.mark.usefixtures("recorder_mock")
async def test_the_start_of_the_next_run_is_not_this_ones(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a sensor in a run that never got to its start is not the next start.

    Home Assistant was restarted before this run fired its start. The start
    of the run after it, minutes later, did not set the sensor up.
    """
    freezer.tick(timedelta(minutes=1))
    hass.states.async_set("sensor.power", "10")
    await async_recorded(hass)

    freezer.tick(timedelta(minutes=1))
    next_run = dt_util.utcnow()

    def _start_the_next_run() -> None:
        with session_scope(hass=hass) as session:
            session.add(RecorderRuns(start=next_run, created=next_run))

    await get_instance(hass).async_add_executor_job(_start_the_next_run)
    freezer.tick(timedelta(seconds=10))
    hass.bus.async_fire(EVENT_HOMEASSISTANT_START)
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id="sensor.power")

    assert result.data["end"]["kind"] == "device"

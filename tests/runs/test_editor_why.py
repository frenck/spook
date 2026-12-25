"""Tests for why, and why not, as the facts the editor gets."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_recorder_block_till_done,
    async_trigger_db_commit,
)

from homeassistant.components.person import async_create_person
from homeassistant.components.recorder.db_schema import States
from homeassistant.components.recorder.util import session_scope
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.core import Context, CoreState
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.runs import editor_why
from custom_components.spook.runs.editor_why import (
    async_editor_why,
    async_editor_why_not,
)
import pytest
from tests.ectoplasms.homeassistant.tools.why_house import (
    async_automations,
    async_lights,
    async_recorded,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_MOTION: Final = "binary_sensor.motion"
_LUX: Final = "sensor.lux"
_HALL: Final = "light.hall"
_AUTOMATION: Final = "automation.hall"

# What an agent is told in words. The editor words it itself.
_SENTENCES: Final = ("explanation", "detail", "summary", "note", "deduction")


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture
async def hall(hass: HomeAssistant) -> None:
    """Set up the hall light, a motion sensor that is off, and a light meter."""
    await async_lights(hass, "Hall")
    _report(hass, "off")
    hass.states.async_set(
        _LUX,
        "34",
        {
            "friendly_name": "Lux",
            "unit_of_measurement": "lx",
            "device_class": "illuminance",
        },
    )
    await hass.async_block_till_done()


def _report(hass: HomeAssistant, state: str, context: Context | None = None) -> None:
    """Have the motion sensor report."""
    hass.states.async_set(
        _MOTION,
        state,
        {"friendly_name": "Motion", "device_class": "motion"},
        context=context,
    )


async def _motion(hass: HomeAssistant, *states: str) -> None:
    """Have the motion sensor report, and wait for the recorder."""
    for state in states:
        _report(hass, state)
        await hass.async_block_till_done()
    await async_recorded(hass)


def _automation(**extra: Any) -> dict[str, Any]:
    """Return the automation that turns the hall light on for motion."""
    return {
        "id": "hall",
        "alias": "Hall",
        "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
        "actions": [{"action": "light.turn_on", "target": {"entity_id": _HALL}}],
        **extra,
    }


def _said(answer: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return the findings by kind, the newest of each."""
    findings: dict[str, dict[str, Any]] = {}
    for finding in answer["findings"]:
        findings.setdefault(finding["finding"], finding)
    return findings


def _assert_no_sentences(part: Any) -> None:
    """Fail when an answer holds words meant for an agent."""
    if isinstance(part, dict):
        assert not set(part) & set(_SENTENCES)
        for value in part.values():
            _assert_no_sentences(value)
    elif isinstance(part, list):
        for value in part:
            _assert_no_sentences(value)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_from_the_light_to_the_step(hass: HomeAssistant) -> None:
    """Test the chain names the run, its step, its trigger, and what set it off."""
    await async_automations(hass, _automation())
    await _motion(hass, "on")

    answer = await async_editor_why(hass, _HALL, None)

    _assert_no_sentences(answer)
    light, automation, motion = answer["chain"]
    assert (light["from"], light["to"]) == ("off", "on")
    assert automation["step"] == "automation"
    assert automation["item_id"] == "hall"
    assert automation["run_id"]
    assert automation["action"] == "light.turn_on"
    assert automation["at_step"] == "action/0"
    assert automation["trigger"] == {
        "path": "trigger/0",
        "platform": "state",
        "entity_id": _MOTION,
    }
    assert motion["entity_id"] == _MOTION
    assert answer["end"]["kind"] == "device"
    assert answer["entities"][_MOTION] == {
        "name": "Motion",
        "state": "on",
        "device_class": "motion",
    }
    assert answer["limits"] == []
    assert answer["keep_days"] == 10  # noqa: PLR2004


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_moment_of_the_answer_can_be_asked_about(hass: HomeAssistant) -> None:
    """Test the moment of a change, given back as it is, finds that change."""
    await async_automations(hass, _automation())
    await _motion(hass, "on")
    asked = (await async_editor_why(hass, _HALL, None))["chain"][0]["when"]
    await hass.services.async_call(
        "light", "turn_off", {"entity_id": _HALL}, blocking=True
    )
    await async_recorded(hass)

    answer = await async_editor_why(hass, _HALL, editor_why.moment_argument(asked))

    assert answer["chain"][0]["when"] == asked
    assert answer["chain"][0]["to"] == "on"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_step_in_a_script_is_told_for_each(hass: HomeAssistant) -> None:
    """Test the automation gives the step that started the script, not its own."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "welcome": {
                    "sequence": [
                        {"delay": 0},
                        {"action": "light.turn_on", "target": {"entity_id": _HALL}},
                    ]
                }
            }
        },
    )
    await async_automations(hass, _automation(actions=[{"action": "script.welcome"}]))
    await _motion(hass, "on")

    _light, script, automation, _cause = (await async_editor_why(hass, _HALL, None))[
        "chain"
    ]

    assert (script["item_id"], script["at_step"]) == ("welcome", "sequence/1")
    assert (automation["item_id"], automation["at_step"]) == ("hall", "action/0")


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_group_the_light_is_in(hass: HomeAssistant) -> None:
    """Test a step on a group is found from the light, and names the group."""
    hass.states.async_set("light.downstairs", "off", {"entity_id": [_HALL]})
    context = Context()

    async def _turn_on_the_members(call: Any) -> None:
        """Do what a group does: turn on its members, in the same context."""
        hall = hass.data["light"].get_entity(_HALL)
        hall.async_set_context(call.context)
        await hall.async_turn_on()

    hass.services.async_register("group_of", "turn_on", _turn_on_the_members)
    await async_automations(
        hass,
        _automation(
            actions=[
                {
                    "action": "group_of.turn_on",
                    "target": {"entity_id": "light.downstairs"},
                }
            ]
        ),
    )
    _report(hass, "on", context)
    await async_recorded(hass)

    automation = (await async_editor_why(hass, _HALL, None))["chain"][1]

    assert automation["through"] == {"entity_id": "light.downstairs"}
    assert automation["at_step"] == "action/0"


@pytest.mark.usefixtures("recorder_mock")
async def test_a_group_ends_at_its_member(hass: HomeAssistant) -> None:
    """Test a group that followed one of its members points at that member."""
    context = Context()
    hass.states.async_set(_HALL, "off")
    hass.states.async_set("group.lights", "off", {"entity_id": [_HALL]})
    await hass.async_block_till_done()
    hass.states.async_set(_HALL, "on", context=context)
    hass.states.async_set("group.lights", "on", {"entity_id": [_HALL]}, context=context)
    await async_recorded(hass)

    answer = await async_editor_why(hass, "group.lights", None)

    assert [link["step"] for link in answer["chain"]] == ["state_change", "same_moment"]
    assert answer["chain"][1]["entity_id"] == _HALL
    assert answer["end"]["entity_id"] == _HALL


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_person_by_name(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test somebody in the app is called what the home calls them."""
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, "Frenck", user_id=hass_admin_user.id)
    await hass.services.async_call(
        "light",
        "turn_on",
        {"entity_id": _HALL},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    await async_recorded(hass)

    answer = await async_editor_why(hass, _HALL, None)

    assert answer["end"]["kind"] == "person"
    assert answer["end"]["called"] == "Frenck"
    assert answer["end"]["system"] is False
    # Who it is, not the ID of their account.
    assert hass_admin_user.id not in str(answer)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_person_that_no_longer_exists(hass: HomeAssistant) -> None:
    """Test somebody whose account is gone has no name, and is still somebody."""
    hass.states.async_set("light.shed", "on", context=Context(user_id="0" * 32))
    await async_recorded(hass)

    answer = await async_editor_why(hass, "light.shed", None)

    assert answer["end"]["kind"] == "person"
    assert answer["end"]["called"] is None


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_only_a_device_can_do_it_by_itself(hass: HomeAssistant) -> None:
    """Test an entity without a device is not said to have one."""
    entry = MockConfigEntry()
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "hall")}
    )
    assert (await async_editor_why(hass, _HALL, None))["end"]["has_device"] is False

    er.async_get(hass).async_update_entity(_HALL, device_id=device.id)

    assert (await async_editor_why(hass, _HALL, None))["end"]["has_device"] is True


@pytest.mark.usefixtures("recorder_mock")
async def test_an_unavailable_light(hass: HomeAssistant) -> None:
    """Test a light that dropped off the network says what it became."""
    lights = await async_lights(hass, "Hall")
    lights["Hall"].make_unavailable()
    await async_recorded(hass)

    answer = await async_editor_why(hass, _HALL, None)

    assert answer["chain"][0]["to"] == "unavailable"
    assert answer["end"]["kind"] == "device"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_two_automations_in_the_same_second(hass: HomeAssistant) -> None:
    """Test the one that did it is named, not the one that ran beside it."""
    await async_automations(
        hass,
        _automation(id="beside", alias="Beside", actions=[{"event": "beside"}]),
        _automation(),
        _automation(id="after", alias="After", actions=[{"event": "after"}]),
    )
    await _motion(hass, "on")

    answer = await async_editor_why(hass, _HALL, None)

    assert [
        link["entity_id"] for link in answer["chain"] if link["step"] == "automation"
    ] == [_AUTOMATION]


@pytest.mark.usefixtures("recorder_mock")
async def test_a_state_that_came_with_the_start(hass: HomeAssistant) -> None:
    """Test a first state after a restart ends at that restart."""
    hass.set_state(CoreState.not_running)
    await async_automations(hass, _automation())
    await hass.async_start()
    await async_recorded(hass)

    answer = await async_editor_why(hass, _AUTOMATION, None)

    assert answer["end"]["kind"] == "home_assistant_started"
    assert answer["end"]["when"]


async def test_without_a_recorder(hass: HomeAssistant) -> None:
    """Test there is still an answer from the traces, and that it says so."""
    await async_lights(hass, "Hall")
    _report(hass, "off")
    await async_automations(hass, _automation())
    _report(hass, "on")
    await hass.async_block_till_done()

    answer = await async_editor_why(hass, _HALL, None)
    assert answer["chain"][1]["at_step"] == "action/0"
    assert answer["limits"] == ["no_recorder"]
    assert answer["keep_days"] is None

    earlier = dt_util.utcnow() - timedelta(hours=1)
    answer = await async_editor_why(hass, _HALL, earlier)
    assert answer["problem"] == "only_the_last_change"
    assert "chain" not in answer

    answer = await async_editor_why(hass, "light.nothing", None)
    assert answer["problem"] == "no_state"


@pytest.mark.parametrize(
    "recorder_config", [{"exclude": {"entities": [_HALL, _MOTION]}}]
)
@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_an_entity_the_recorder_leaves_out(hass: HomeAssistant) -> None:
    """Test the last change is told, and that no earlier one ever will be."""
    await async_automations(hass, _automation())
    await _motion(hass, "on")

    answer = await async_editor_why(hass, _HALL, None)
    assert answer["left_out"] is True
    assert answer["chain"][1]["at_step"] == "action/0"

    earlier = dt_util.utcnow() - timedelta(hours=1)
    answer = await async_editor_why(hass, _HALL, earlier)
    assert answer["left_out"] is True
    assert answer["problem"] == "not_on_record"

    hass.data[DATA_TRACE].clear()
    await _motion(hass, "off")
    answer = await async_editor_why_not(hass, "automation.hall")
    assert "ran_without_trace" in _said(answer)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_moment_before_the_records(hass: HomeAssistant) -> None:
    """Test a moment the recorder does not keep has no answer, and says why."""
    await async_automations(hass, _automation())
    await async_recorded(hass)
    long_ago = dt_util.utcnow() - timedelta(days=30)

    answer = await async_editor_why(hass, _HALL, long_ago)
    assert answer["problem"] == "not_on_record"
    assert answer["left_out"] is False

    answer = await async_editor_why_not(hass, _AUTOMATION, at=long_ago)
    assert answer["problem"] == "not_kept"
    assert "findings" not in answer


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_change_without_a_context(hass: HomeAssistant) -> None:
    """Test a record that kept no context is no answer, and no error."""
    await async_recorded(hass)
    hass.states.async_remove(_HALL)
    await async_recorded(hass)

    def _forget_contexts() -> None:
        """Take the contexts away, like in a database from long ago."""
        with session_scope(hass=hass) as session:
            session.query(States).update({States.context_id_bin: None})

    await hass.async_add_executor_job(_forget_contexts)

    answer = await async_editor_why(hass, _HALL, None)

    assert answer["problem"] == "not_on_record"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_home_in_another_time_zone(hass: HomeAssistant) -> None:
    """Test moments are told, and taken, in the time of the home."""
    await hass.config.async_set_time_zone("Asia/Tokyo")
    await async_recorded(hass)

    answer = await async_editor_why(hass, _HALL, None)
    assert answer["chain"][0]["when"].endswith("+09:00")

    noon = editor_why.moment_argument("2026-07-01T12:00:00")
    assert noon.isoformat() == "2026-07-01T03:00:00+00:00"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_question_that_takes_too_long(hass: HomeAssistant) -> None:
    """Test the editor hears so, before it gives up on the answer itself."""
    await async_automations(hass, _automation())

    async def _never(*_args: Any) -> None:
        """Take forever."""
        await asyncio.Event().wait()

    with (
        patch.object(editor_why, "ANSWERS_WITHIN", 0.01),
        patch("custom_components.spook.runs.investigation._async_traces", _never),
    ):
        assert (await async_editor_why(hass, _HALL, None))["problem"] == "too_slow"
        answer = await async_editor_why_not(hass, _AUTOMATION)
        assert answer["problem"] == "too_slow"
        assert answer["window"]


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_condition_that_said_no(hass: HomeAssistant) -> None:
    """Test the condition, its place, and what it saw, inside an `and` too."""
    below = {"condition": "numeric_state", "entity_id": _LUX, "below": 20}
    moving = {"condition": "state", "entity_id": _MOTION, "state": "on"}
    await async_automations(
        hass,
        _automation(
            conditions=[moving, {"condition": "and", "conditions": [moving, below]}]
        ),
    )
    await _motion(hass, "on", "off", "on")

    answer = await async_editor_why_not(hass, _AUTOMATION)

    _assert_no_sentences(answer)
    newest, older = answer["findings"]
    assert newest["finding"] == older["finding"] == "condition_said_no"
    assert newest["condition"] == below
    assert newest["at_step"] == "condition/1/conditions/1"
    assert newest["seen"] == {"entity_id": _LUX, "state": 34.0}
    assert newest["rests_on"] == ["trace"]
    assert newest["run_id"] != older["run_id"]
    assert answer["entities"][_LUX]["unit"] == "lx"
    assert answer["runs"] == 0


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_condition_on_the_time(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a condition on the time says what time it was, in the home."""
    noon = dt_util.start_of_local_day() + timedelta(hours=12)
    freezer.move_to(noon)
    await async_automations(
        hass, _automation(conditions=[{"condition": "time", "after": "22:00:00"}])
    )
    await _motion(hass, "on")

    said_no = _said(await async_editor_why_not(hass, _AUTOMATION))["condition_said_no"]

    assert said_no["condition"] == {"condition": "time", "after": "22:00:00"}
    assert said_no["seen"] == {"time": "12:00"}


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_a_template_is_never_shown(hass: HomeAssistant) -> None:
    """Test a condition on a template is told without the template."""
    await async_automations(
        hass, _automation(conditions=["{{ states('sensor.lux') == 'hunter2' }}"])
    )
    await _motion(hass, "on")

    answer = await async_editor_why_not(hass, _AUTOMATION)

    assert _said(answer)["condition_said_no"]["at_step"] == "condition/0"
    assert "hunter2" not in str(answer)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_it_never_triggered(hass: HomeAssistant) -> None:
    """Test each trigger says where it is, and what it waited for in vain."""
    await async_automations(
        hass,
        _automation(
            triggers=[
                {"trigger": "state", "entity_id": _MOTION, "to": "on"},
                {"trigger": "numeric_state", "entity_id": _LUX, "below": 20},
                {"trigger": "time", "at": "03:00:00", "enabled": False},
                {
                    "triggers": [
                        {"trigger": "webhook", "webhook_id": "hunter2"},
                        {"trigger": "state", "entity_id": "sensor.gone"},
                    ]
                },
            ]
        ),
    )
    await _motion(hass, "unavailable", "off")

    answer = await async_editor_why_not(hass, _AUTOMATION)

    _assert_no_sentences(answer)
    motion, lux, time, webhook, gone = _said(answer)["never_triggered"]["triggers"]
    assert motion["path"] == "trigger/0"
    assert motion["watched"][0]["missed"] == {"to": ["on"]}
    # Off when it was set up is where it started, not a change.
    assert motion["watched"][0]["changes"] == 2  # noqa: PLR2004
    assert lux["watched"][0]["missed"] == {"below": 20}
    assert lux["watched"][0]["lowest"] == 34  # noqa: PLR2004
    assert time["enabled"] is False
    # A group of triggers is no trigger itself.
    assert webhook["path"] == "trigger/3"
    assert gone["path"] == "trigger/4"
    assert gone["watched"] == [{"entity_id": "sensor.gone", "not_on_record": True}]
    assert "hunter2" not in str(answer)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_it_was_off(hass: HomeAssistant) -> None:
    """Test an automation that was off says from when until when."""
    await async_automations(hass, _automation())
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": _AUTOMATION}, blocking=True
    )
    await _motion(hass, "on")

    was_off = _said(await async_editor_why_not(hass, _AUTOMATION))["was_off"]

    assert was_off["state"] == "off"
    assert was_off["start"]
    assert was_off["rests_on"] == ["recorder_state"]


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_it_was_still_running(hass: HomeAssistant) -> None:
    """Test a run its mode kept back, after one that did go ahead."""
    await async_automations(
        hass, _automation(mode="single", actions=[{"delay": {"minutes": 10}}])
    )
    for state in ("on", "off", "on"):
        _report(hass, state)
        await asyncio.sleep(0)
    async_trigger_db_commit(hass)
    await async_recorder_block_till_done(hass)

    answer = await async_editor_why_not(hass, _AUTOMATION)

    assert answer["mode"] == "single"
    assert [finding["finding"] for finding in answer["findings"]] == [
        "still_running",
        "ran",
    ]

    # Stopped, so the delay is not left behind.
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_it_did_run(hass: HomeAssistant) -> None:
    """Test runs that went ahead are told, and a condition that ended one."""
    await async_automations(
        hass,
        _automation(
            actions=[
                {"event": "seen"},
                {"condition": "state", "entity_id": _LUX, "state": "0"},
            ]
        ),
    )
    await _motion(hass, "on")

    answer = await async_editor_why_not(hass, _AUTOMATION)
    ran = _said(answer)["ran"]
    assert ran["ended"] == "aborted"
    assert ran["at_step"] == "action/1"
    assert ran["run_id"]
    assert answer["runs"] == 1

    # Traces go in a crash, the recorder still knows it ran.
    hass.data[DATA_TRACE].clear()
    answer = await async_editor_why_not(hass, _AUTOMATION)
    assert _said(answer)["ran_without_trace"]["runs"] == 1
    assert "ran" not in _said(answer)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_an_error_is_cleaned(hass: HomeAssistant) -> None:
    """Test the error comes without what its template read."""
    await async_automations(
        hass, _automation(actions=[{"variables": {"x": "{{ 'hunter2' | float }}"}}])
    )
    await _motion(hass, "on")

    failed = _said(await async_editor_why_not(hass, _AUTOMATION))["error"]

    assert failed["at_step"] == "action/0"
    assert failed["error"]
    assert "hunter2" not in failed["error"]


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_around_a_moment(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a moment is looked around, and nothing outside of that is told."""
    await async_automations(hass, _automation())
    await _motion(hass, "on")
    ran_at = dt_util.utcnow()
    freezer.tick(timedelta(hours=3))
    async_fire_time_changed(hass)
    await _motion(hass, "off")

    answer = await async_editor_why_not(hass, _AUTOMATION, at=ran_at)
    assert "ran" in _said(answer)

    later = ran_at + timedelta(hours=2)
    answer = await async_editor_why_not(hass, _AUTOMATION, at=later)
    assert "never_triggered" in _said(answer)
    start, end = (
        dt_util.parse_datetime(answer["window"][side]) for side in ("start", "end")
    )
    assert (start, end) == (
        later - timedelta(minutes=30),
        later + timedelta(minutes=30),
    )

    ahead = dt_util.utcnow() + timedelta(days=1)
    answer = await async_editor_why_not(hass, _AUTOMATION, at=ahead)
    assert answer["problem"] == "no_window"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_longer_than_is_kept(hass: HomeAssistant) -> None:
    """Test the window starts where the records do, and says so."""
    await async_automations(hass, _automation())
    await async_recorded(hass)

    answer = await async_editor_why_not(hass, _AUTOMATION, hours=24 * 365)

    assert answer["limits"] == ["window_cut"]
    start = dt_util.parse_datetime(answer["window"]["start"])
    assert dt_util.utcnow() - start < timedelta(days=10, minutes=1)


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_an_automation_that_is_not_there(hass: HomeAssistant) -> None:
    """Test an automation Home Assistant did not load is not one that never ran."""
    await async_automations(hass, _automation())

    answer = await async_editor_why_not(hass, "automation.gone")

    assert answer["problem"] == "not_loaded"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_an_automation_home_assistant_refused(hass: HomeAssistant) -> None:
    """Test one with a mistake in it says it was unavailable, not that it waited."""
    await async_automations(
        hass, _automation(actions=[{"action": "not an action at all"}])
    )
    await async_recorded(hass)

    answer = await async_editor_why_not(hass, _AUTOMATION)

    assert answer["entities"][_AUTOMATION]["state"] == "unavailable"
    assert _said(answer)["was_not_on"]["state"] == "unavailable"


@pytest.mark.usefixtures("recorder_mock", "hall")
async def test_long_answers_are_cut_and_say_so(hass: HomeAssistant) -> None:
    """Test an answer keeps to a size, and is not silent about the rest."""
    await async_automations(hass, _automation())
    await _motion(hass, "on", "off", "on", "off", "on")

    with patch.object(editor_why, "_FINDINGS", 2):
        answer = await async_editor_why_not(hass, _AUTOMATION)
    assert len(answer["findings"]) == 2  # noqa: PLR2004
    assert answer["limits"] == ["findings_cut"]

    with patch.object(editor_why, "_LINKS", 2):
        answer = await async_editor_why(hass, _HALL, None)
    assert [link["entity_id"] for link in answer["chain"]] == [_HALL, _MOTION]
    assert answer["limits"] == ["links_cut"]


@pytest.mark.usefixtures("hall")
async def test_who_reads_many_traces_lets_go(hass: HomeAssistant) -> None:
    """Test the traces are read a few at a time."""
    await async_automations(hass, _automation(trace={"stored_traces": 25}))
    for _ in range(25):
        for state in ("on", "off"):
            _report(hass, state)
            await hass.async_block_till_done()

    with patch.object(editor_why.asyncio, "sleep", wraps=asyncio.sleep) as sleep:
        answer = await async_editor_why_not(hass, _AUTOMATION)

    assert sleep.call_count >= 2  # noqa: PLR2004
    assert len(answer["findings"]) >= 25  # noqa: PLR2004

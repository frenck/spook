"""Tests for the spook__why_not tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import json
import re
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.recorder.common import (
    async_recorder_block_till_done,
    async_trigger_db_commit,
)

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.runs import arguments, automations_in_window
from custom_components.spook.runs.words import describe_trigger
import pytest
from tests.ectoplasms.homeassistant.tools.why_house import (
    Light,
    async_automations,
    async_lights,
    async_recorded,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__why_not"

_MOTION = "binary_sensor.porch_motion"
_PORCH = "light.porch"


def _porch_automation(**extra: Any) -> dict[str, Any]:
    """Return the automation that turns the porch light on for motion."""
    return {
        "id": "porch_motion",
        "alias": "Porch motion",
        "triggers": [{"trigger": "state", "entity_id": _MOTION, "to": "on"}],
        "actions": [{"action": "light.turn_on", "target": {"entity_id": _PORCH}}],
        **extra,
    }


def _findings(
    result: Any, automation: str = "automation.porch_motion"
) -> dict[str, JsonObjectType]:
    """Return the findings about one automation, by kind, the newest of each."""
    row = next(
        row for row in result.data["automations"] if row["entity_id"] == automation
    )
    findings: dict[str, JsonObjectType] = {}
    for finding in row["findings"]:
        findings.setdefault(finding["finding"], finding)
    return findings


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
async def porch(hass: HomeAssistant) -> Light:
    """Set up the porch light, and a motion sensor that is off."""
    lights = await async_lights(hass, "Porch")
    hass.states.async_set(_MOTION, "off", {"friendly_name": "Porch motion"})
    await hass.async_block_till_done()
    return lights["Porch"]


async def _motion(hass: HomeAssistant, *states: str) -> None:
    """Have the motion sensor report, and wait for the recorder."""
    for state in states:
        hass.states.async_set(_MOTION, state, {"friendly_name": "Porch motion"})
        await hass.async_block_till_done()
    await async_recorded(hass)


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_the_automation_was_off(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that was off says so, and that it did not run."""
    await async_automations(hass, _porch_automation())
    await hass.services.async_call(
        "automation",
        "turn_off",
        {"entity_id": "automation.porch_motion"},
        blocking=True,
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert not result.error
    assert result.data["deduction"]
    findings = _findings(result)
    assert findings["was_off"]["state"] == "off"
    assert findings["was_off"]["rests_on"] == ["recorder_state"]
    assert "never_triggered" in findings
    assert result.data["automations"][0]["verdict"] == "off"
    assert re.match(
        r"Porch did not change in the window\. "
        r"Porch motion was off from (today|yesterday) at ",
        result.data["summary"],
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_condition_said_no(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the condition that turned the run down is named, with its result."""
    assert await async_setup_component(
        hass,
        "input_boolean",
        {"input_boolean": {"dark": {"name": "Dark", "initial": False}}},
    )
    condition = {"condition": "state", "entity_id": "input_boolean.dark", "state": "on"}
    await async_automations(hass, _porch_automation(conditions=[condition]))
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["condition_said_no"]
    assert finding["detail"] == (
        "It ran, but the condition that Dark is on said no: Dark was off."
    )
    assert finding["condition"] == condition
    assert finding["at_step"] == "condition/0"
    assert finding["result"]["result"] is False
    assert finding["rests_on"] == ["trace"]
    assert finding["trace_id"].startswith("automation:")
    assert "never_triggered" not in _findings(result)
    assert result.data["automations"][0]["verdict"] == "condition_failed"
    assert result.data["summary"] == (
        "Porch did not change in the window. "
        "Porch motion ran, but the condition that Dark is on said no: Dark was off."
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_it_never_triggered(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that never triggered says what its trigger watched."""
    await async_automations(hass, _porch_automation())
    await _motion(hass, "unavailable", "off")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["never_triggered"]
    assert finding["waits_for"] == ["Porch motion to turn on"]
    assert finding["triggers"] == [
        {"trigger": "state", "entity_id": _MOTION, "to": "on"}
    ]
    assert finding["detail"] == (
        "It did not trigger in the window: it waits for Porch motion to turn on, "
        "and Porch motion never became on."
    )
    [watched] = finding["watched"]
    assert watched["entity_id"] == _MOTION
    # Off when it was set up, unavailable, off again: all in the window.
    assert watched["changes"] == 3  # noqa: PLR2004
    assert watched["deduction"] == "Porch motion never became on"
    assert "recorder_state" in finding["rests_on"]
    assert result.data["automations"][0]["runs_in_window"] == 0
    assert result.data["automations"][0]["verdict"] == "did_not_trigger"


@pytest.mark.usefixtures("recorder_mock")
async def test_it_ran_but_the_light_was_unavailable(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    porch: Light,
    call: CallTool,
) -> None:
    """Test a run that called the light while it could not be reached."""
    await async_automations(hass, _porch_automation())
    porch.make_unavailable()
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["target_unavailable"]
    assert finding["action"] == "light.turn_on"
    assert finding["at_step"] == "action/0"
    assert finding["rests_on"] == ["recorder_state", "trace"]
    assert result.data["entity_unavailable"][0]["state"] == "unavailable"
    assert result.data["automations"][0]["runs_in_window"] == 1


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_it_was_still_running(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a run turned away because an earlier one in mode single still ran."""
    await async_automations(
        hass,
        _porch_automation(
            mode="single",
            actions=[
                {"action": "light.turn_on", "target": {"entity_id": _PORCH}},
                {"delay": {"minutes": 10}},
            ],
        ),
    )
    # Not waited for with Home Assistant: the first run is still going, on
    # purpose. Only the recorder is waited for.
    for state in ("on", "off", "on"):
        hass.states.async_set(_MOTION, state)
        await asyncio.sleep(0)
    async_trigger_db_commit(hass)
    await async_recorder_block_till_done(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    findings = _findings(result)
    assert findings["still_running"]["rests_on"] == ["trace"]
    assert findings["acted"]["action"] == "light.turn_on"

    # Stopped, so the delay is not left behind.
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_nothing_acts_on_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an entity no automation acts on says so, and nothing more."""
    await async_automations(
        hass,
        {
            "id": "elsewhere",
            "alias": "Elsewhere",
            "triggers": [{"trigger": "state", "entity_id": _MOTION}],
            "actions": [
                {"action": "light.turn_on", "target": {"entity_id": "light.shed"}}
            ],
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert not result.error
    assert result.data["automations"] == []
    assert result.data["entity_changed"] is False
    assert result.data["summary"].startswith(
        "Porch did not change in the window. No automation acts on Porch"
    )


@pytest.mark.usefixtures("recorder_mock")
async def test_a_window_before_the_first_record_is_not_known(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a window from before the recorder saw the entity is not known.

    No state before the window and none in it: nothing says it stayed the
    same, so "did not change" would be a guess.
    """
    before_it_existed = dt_util.now()
    await async_lights(hass, "Porch")
    await async_recorded(hass)

    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=_PORCH,
        end_time=before_it_existed.isoformat(),
    )

    assert not result.error
    assert result.data["entity_changed"] is None
    assert result.data["summary"].startswith(
        "Whether Porch changed in the window is not on record."
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_through_a_script_and_an_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation reaches the light through a script that targets its area."""
    area = ar.async_get(hass).async_create("Porch")
    er.async_get(hass).async_update_entity(_PORCH, area_id=area.id)
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "welcome": {
                    "sequence": [
                        {"action": "light.turn_on", "target": {"area_id": area.id}}
                    ]
                }
            }
        },
    )
    await async_automations(
        hass, _porch_automation(actions=[{"action": "script.welcome"}])
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["acts_through"] == "script.welcome"
    acted = _findings(result)["acted"]
    assert acted["action"] == "light.turn_on"
    assert acted["at_step"] == "action/0 > script.welcome: sequence/0"


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_lost_run_is_told_next_to_a_trace_its_conditions_stopped(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a run without a trace is told, while another run has one.

    The run that started its actions lost its trace, like in a crash. The
    trace of a later run its condition turned down does not stand in for
    it: the recorder names the run its trace is of.
    """
    hass.states.async_set("input_boolean.allowed", "on")
    await async_automations(
        hass,
        _porch_automation(
            conditions=[
                {
                    "condition": "state",
                    "entity_id": "input_boolean.allowed",
                    "state": "on",
                }
            ]
        ),
    )
    await _motion(hass, "on")
    hass.data[DATA_TRACE].clear()

    hass.states.async_set("input_boolean.allowed", "off")
    await _motion(hass, "off", "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["runs_in_window"] == 1
    finding = _findings(result)["ran_without_trace"]
    assert finding["detail"] == (
        "It started its actions once in the window, and no trace of those "
        "runs is kept, so what they did to Porch is not known."
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_runs_without_a_trace_are_not_nothing_on_record(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test runs the recorder saw are told, when their traces are gone.

    Traces are saved when Home Assistant stops: after a crash, the runs are
    in the recorder and no trace of them is kept. The count and the summary
    come from the same records, so they never disagree.
    """
    await async_automations(hass, _porch_automation())
    await _motion(hass, "on")
    hass.data[DATA_TRACE].clear()

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["runs_in_window"] == 1
    finding = _findings(result)["ran_without_trace"]
    assert finding["detail"] == (
        "It started its actions once in the window, and no trace of those "
        "runs is kept, so what they did to Porch is not known."
    )
    assert finding["rests_on"] == ["recorder_event", "trace"]
    assert row["verdict"] == "cannot_tell"
    assert "nothing on record" not in result.data["summary"]
    assert result.data["summary"] == (
        "Porch did change in the window, once, the last time to on "
        f"{arguments.spoken_time(result.data['entity_changes'][0]['when'])}. "
        "Porch motion started its actions once in the window, and no trace "
        "of those runs is kept, so what they did to Porch is not known."
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_it_acted_and_the_light_changed(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test it first says the light did change, then what turned it on."""
    await async_automations(hass, _porch_automation())
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["entity_changed"] is True
    [change] = result.data["entity_changes"]
    assert change["to"] == "on"
    assert result.data["automations"][0]["verdict"] == "acted"
    assert result.data["summary"].startswith("Porch did change in the window, once")


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_traces_do_not_reach_back(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test it says when the stored traces do not cover the window."""
    await async_automations(hass, _porch_automation(trace={"stored_traces": 1}))
    await _motion(hass, "on", "off", "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["traces_do_not_reach_back"]
    assert finding["runs_without_trace"] == 1
    assert finding["rests_on"] == ["recorder_event", "trace"]
    assert result.data["automations"][0]["runs_in_window"] == 2  # noqa: PLR2004


@pytest.mark.usefixtures("porch")
async def test_who_may_ask(
    hass_admin_user: MockUser,
    hass_read_only_user: MockUser,
    call: CallTool,
) -> None:
    """Test it is for a signed-in administrator only.

    A condition or a trigger can be about where people are, so a request
    without a user, like a voice satellite's, gets nothing.
    """
    result = await call(_NAME, hass_read_only_user, entity_id=_PORCH)
    assert result.error
    assert "administrators only" in result.data["error"]

    result = await call(_NAME, None, entity_id=_PORCH)
    assert result.error
    assert "signed-in administrator" in result.data["error"]

    assert not (await call(_NAME, hass_admin_user, entity_id=_PORCH)).error


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_window_that_ends_before_it_starts(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a window the wrong way around is refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=_PORCH,
        start_time="2026-12-01T20:00:00",
        end_time="2026-12-01T08:00:00",
    )

    assert result.error
    assert "before its end" in result.data["error"]


@pytest.mark.usefixtures("recorder_mock")
async def test_a_secret_in_a_trigger_is_not_shown(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a webhook ID or a template in a trigger never comes back.

    Anyone who knows the ID of a webhook can call it.
    """
    await async_automations(
        hass,
        {
            "id": "porch_webhook",
            "alias": "Porch webhook",
            "triggers": [
                {"trigger": "webhook", "webhook_id": "very-secret-id"},
                {
                    "trigger": "template",
                    "value_template": "{{ states('sensor.secret') == 'x' }}",
                },
            ],
            "actions": [{"action": "light.turn_on", "target": {"entity_id": _PORCH}}],
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert not result.error
    answer = repr(result.data)
    assert "very-secret-id" not in answer
    assert "sensor.secret" not in answer


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_condition_that_reads_the_light_does_not_act_on_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation that only checks the light is not one that acts on it."""
    await async_lights(hass, "Hallway")
    await async_automations(
        hass,
        {
            "id": "hallway_follows",
            "alias": "Hallway follows",
            "triggers": [{"trigger": "state", "entity_id": _MOTION}],
            "actions": [
                {
                    "choose": [
                        {
                            "conditions": [
                                {
                                    "condition": "state",
                                    "entity_id": _PORCH,
                                    "state": "on",
                                }
                            ],
                            "sequence": [
                                {
                                    "action": "light.turn_on",
                                    "target": {"entity_id": "light.hallway"},
                                }
                            ],
                        }
                    ]
                }
            ],
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_through_a_script_that_calls_a_script(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a script that reaches the light through another script counts."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "welcome": {"sequence": [{"action": "script.porch_on"}]},
                "porch_on": {
                    "sequence": [
                        {"action": "light.turn_on", "target": {"entity_id": _PORCH}}
                    ]
                },
            }
        },
    )
    await async_automations(
        hass, _porch_automation(actions=[{"action": "script.welcome"}])
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["acts_through"] == "script.welcome"


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_templated_action_elsewhere_is_left_alone(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an action named by a template, in another automation, breaks nothing."""
    await async_automations(
        hass,
        _porch_automation(),
        {
            "id": "templated",
            "alias": "Templated",
            "triggers": [{"trigger": "state", "entity_id": _MOTION}],
            "actions": [{"action": "{{ 'script.' ~ 'somewhere' }}"}],
        },
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert not result.error
    assert [row["entity_id"] for row in result.data["automations"]] == [
        "automation.porch_motion"
    ]


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_an_area_target_that_excludes_the_light(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an action on the porch area that leaves the light out does not act on it."""
    area = ar.async_get(hass).async_create("Porch")
    er.async_get(hass).async_update_entity(_PORCH, area_id=area.id)
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "action": "light.turn_on",
                    "target": {"area_id": area.id, "exclude": {"entity_id": _PORCH}},
                }
            ]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock")
async def test_history_past_the_rows_read_is_unknown(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    porch: Light,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a light back before the run is not called unavailable at it.

    Only so many states are read. What comes after the last one read is
    not known, and the last one is not stretched over it.
    """
    monkeypatch.setattr(automations_in_window, "_STATES_PER_WINDOW", 2)
    await async_automations(hass, _porch_automation())
    porch.make_unavailable()
    await hass.async_block_till_done()
    porch.make_available()
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    findings = _findings(result)
    assert "target_unavailable" not in findings
    assert "acted" in findings


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_runs_past_the_runs_read_are_not_taken_as_none(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an automation whose runs were not read is not said to never trigger."""
    monkeypatch.setattr(automations_in_window, "_RUNS_PER_WINDOW", 1)
    await async_automations(
        hass,
        _porch_automation(),
        _porch_automation(id="porch_too", alias="Porch too"),
    )
    await _motion(hass, "on")
    hass.data[DATA_TRACE].clear()

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    rows = {row["entity_id"]: row for row in result.data["automations"]}
    assert rows["automation.porch_too"]["runs_incomplete"] is True
    findings = _findings(result, "automation.porch_too")
    assert "never_triggered" not in findings
    assert "no_runs_seen" in findings


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_without_traces_a_trigger_is_not_ruled_out(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test no action starts and no trace do not prove it never triggered.

    An automation without an id keeps no traces, and one whose condition
    said no starts no actions: nothing is on record of that run.
    """
    assert await async_setup_component(
        hass,
        "input_boolean",
        {"input_boolean": {"dark": {"name": "Dark", "initial": False}}},
    )
    automation = _porch_automation(
        conditions=[
            {"condition": "state", "entity_id": "input_boolean.dark", "state": "on"}
        ]
    )
    del automation["id"]
    await async_automations(hass, automation)
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    kinds = [finding["finding"] for finding in row["findings"]]
    assert "never_triggered" not in kinds
    assert "no_action_starts" in kinds


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_an_automation_that_keeps_no_traces(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an automation set to keep no traces says so, and does not fail."""
    await async_automations(hass, _porch_automation(trace={"stored_traces": 0}))
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert not result.error
    assert "no_traces" in _findings(result)


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_window_the_recorder_no_longer_keeps(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a window wholly before what the recorder keeps is refused."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=_PORCH,
        start_time="2020-01-01T08:00:00",
        end_time="2020-01-02T08:00:00",
    )

    assert result.error
    assert "keeps" in result.data["error"]


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_template_in_a_trigger_is_not_told_in_words(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a template with a secret in a time trigger stays out of every text."""
    await async_automations(
        hass,
        _porch_automation(
            triggers=[{"trigger": "time", "at": "{{ '23:59:59' }}{# hunter2 #}"}]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["never_triggered"]
    assert finding["waits_for"] == ["the time to be a template"]
    assert "hunter2" not in json.dumps(result.data)
    # A time as written is still told as it is.
    assert describe_trigger(hass, {"trigger": "time", "at": "22:00:00"}) == (
        "the time to be 22:00:00"
    )

    # Off again, so the time it waits for is not left behind.
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "all"}, blocking=True
    )


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_template_in_a_condition_or_a_duration_is_not_told(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test templates in a condition's state and a trigger's for stay out of all text.

    Also nested in the parts of a duration.
    """
    assert await async_setup_component(
        hass,
        "input_boolean",
        {"input_boolean": {"dark": {"name": "Dark", "initial": False}}},
    )
    await async_automations(
        hass,
        _porch_automation(
            conditions=[
                {
                    "condition": "state",
                    "entity_id": "input_boolean.dark",
                    "state": "{# secret-token #}on",
                }
            ]
        ),
        _porch_automation(
            id="porch_later",
            alias="Porch later",
            triggers=[
                {
                    "trigger": "state",
                    "entity_id": "input_boolean.dark",
                    "to": "on",
                    "for": {"minutes": "{{ 1 }}{# secret-token #}", "seconds": 5},
                }
            ],
        ),
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert "secret-token" not in json.dumps(result.data)
    assert _findings(result, "automation.porch_later")["never_triggered"][
        "waits_for"
    ] == ["Dark to turn on for a template minutes and 5 seconds"]


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_an_action_of_another_domain_does_not_act_on_the_light(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test switch.turn_on on the porch area does not count for the light in it.

    An action of an entity domain only reaches the entities of that domain,
    the way Home Assistant resolves its target.
    """
    assert await async_setup_component(hass, "switch", {})
    area = ar.async_get(hass).async_create("Porch")
    er.async_get(hass).async_update_entity(_PORCH, area_id=area.id)
    await async_automations(
        hass,
        _porch_automation(
            actions=[{"action": "switch.turn_on", "target": {"area_id": area.id}}]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_device_action_from_the_editor_acts_on_the_light(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device action, the way the automation editor writes one, counts.

    It names the entity by its registry ID, not its entity ID, and has no
    action of its own: it calls light.turn_on all the same.
    """
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "porch")}
    )
    registry_entry = er.async_get(hass).async_update_entity(_PORCH, device_id=device.id)
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "domain": "light",
                    "type": "turn_on",
                    "device_id": device.id,
                    "entity_id": registry_entry.id,
                }
            ]
        ),
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["entity_id"] == "automation.porch_motion"
    acted = _findings(result)["acted"]
    assert acted["action"] == "light.turn_on"
    assert acted["at_step"] == "action/0"


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_payload_that_looks_like_an_action_is_not_one(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test variables and event data are not read as actions to run."""
    looks_like_one = {"action": "light.turn_on", "target": {"entity_id": _PORCH}}
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {"variables": {"payload": looks_like_one}},
                {"event": "porch_asked", "event_data": {"payload": looks_like_one}},
            ]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_all_lights_includes_the_porch(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an action on all entities of the domain acts on the light."""
    await async_automations(
        hass,
        _porch_automation(
            actions=[{"action": "light.turn_off", "target": {"entity_id": "all"}}]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert [row["entity_id"] for row in result.data["automations"]] == [
        "automation.porch_motion"
    ]


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_script_started_through_its_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test script.turn_on on an area reaches the script in that area."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "porch_on": {
                    "sequence": [
                        {"action": "light.turn_on", "target": {"entity_id": _PORCH}}
                    ]
                }
            }
        },
    )
    area = ar.async_get(hass).async_create("Garden")
    er.async_get(hass).async_update_entity("script.porch_on", area_id=area.id)
    await async_automations(
        hass,
        _porch_automation(
            actions=[{"action": "script.turn_on", "target": {"area_id": area.id}}]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["acts_through"] == "script.porch_on"


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_runs_without_a_trace_are_a_lower_bound_when_not_all_were_read(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the runs before the oldest trace are "at least" when the scan stopped."""
    monkeypatch.setattr(automations_in_window, "_RUNS_PER_WINDOW", 1)
    await async_automations(hass, _porch_automation(trace={"stored_traces": 1}))
    await _motion(hass, "on", "off", "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["traces_do_not_reach_back"]
    assert "runs_without_trace" not in finding
    assert finding["runs_without_trace_at_least"] == 1
    assert "At least 1 run " in finding["detail"]


async def _porch_device(hass: HomeAssistant) -> tuple[str, str]:
    """Put the porch light on a device. Return the device and registry entry IDs."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "porch")}
    )
    registry_entry = er.async_get(hass).async_update_entity(_PORCH, device_id=device.id)
    return device.id, registry_entry.id


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_an_error_does_not_tell_its_template(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the error of a run stays out of every text: it can quote a template."""
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": _PORCH},
                    "data": {"brightness": "{{ 'secret-token' | float }}"},
                }
            ]
        ),
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    finding = _findings(result)["error"]
    assert finding["at_step"] == "action/0"
    assert "secret-token" not in json.dumps(result.data)


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_disabled_device_action_did_not_act(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device action the run skipped, as disabled, is not a call."""
    device_id, registry_id = await _porch_device(hass)
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "domain": "light",
                    "type": "turn_on",
                    "device_id": device_id,
                    "entity_id": registry_id,
                    "enabled": False,
                },
                {
                    "if": [{"condition": "template", "value_template": "{{ false }}"}],
                    "then": [
                        {"action": "light.turn_on", "target": {"entity_id": _PORCH}}
                    ],
                },
            ]
        ),
    )
    await _motion(hass, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    findings = _findings(result)
    assert "acted" not in findings
    assert "did_not_act" in findings


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_disabled_parallel_branch_does_not_act(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a parallel branch switched off does not count as acting on the light."""
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "parallel": [
                        {
                            "enabled": False,
                            "sequence": [
                                {
                                    "action": "light.turn_on",
                                    "target": {"entity_id": _PORCH},
                                }
                            ],
                        },
                        {"delay": 0},
                    ]
                }
            ]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_all_but_a_hidden_light_in_an_excluded_area(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test `all` with an excluded area leaves out a hidden light in that area.

    Home Assistant takes out everything in an excluded area, hidden or not.
    """
    area = ar.async_get(hass).async_create("Porch")
    er.async_get(hass).async_update_entity(
        _PORCH, area_id=area.id, hidden_by=er.RegistryEntryHider.USER
    )
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "action": "light.turn_off",
                    "target": {"entity_id": "all", "exclude": {"area_id": area.id}},
                }
            ]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    assert result.data["automations"] == []


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_a_script_started_by_home_assistant_turn_on(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test homeassistant.turn_on on a script starts it, and reaches its light."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "porch_on": {
                    "sequence": [
                        {"action": "light.turn_on", "target": {"entity_id": _PORCH}}
                    ]
                }
            }
        },
    )
    await async_automations(
        hass,
        _porch_automation(
            actions=[
                {
                    "action": "homeassistant.turn_on",
                    "target": {"entity_id": "script.porch_on"},
                }
            ]
        ),
    )

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    [row] = result.data["automations"]
    assert row["acts_through"] == "script.porch_on"


@pytest.mark.usefixtures("recorder_mock", "porch")
async def test_many_changes_are_counted(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the last changes are listed, and the count says there were more."""
    await async_automations(hass, _porch_automation())
    states = ["on", "off"] * 4
    for state in states:
        hass.states.async_set(_PORCH, state, {"friendly_name": "Porch"})
        await hass.async_block_till_done()
    await async_recorded(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_PORCH)

    listed = [change["to"] for change in result.data["entity_changes"]]
    assert listed == states[-5:]
    assert result.data["entity_changes_count"] == len(states)

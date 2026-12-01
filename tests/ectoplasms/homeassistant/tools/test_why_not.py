"""Tests for the spook__why_not tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.components.recorder.common import (
    async_recorder_block_till_done,
    async_trigger_db_commit,
)

from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component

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
    assert result.data["summary"].startswith("Porch motion was off from today at ")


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
    assert result.data["summary"] == (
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
    assert result.data["summary"].startswith("No automation acts on Porch")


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

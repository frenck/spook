"""Tests for the automation.get_traces action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
import copy
import json
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.auth.const import GROUP_ID_USER
from homeassistant.components.trace.const import (
    DATA_TRACE,
    DATA_TRACE_STORE,
    DATA_TRACES_RESTORED,
    DEFAULT_STORED_TRACES,
)
from homeassistant.components.trace.models import RestoredTrace
from homeassistant.components.trace.util import _async_store_restored_trace
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.json import JSONEncoder
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.automation.services.get_traces import (
    SpookService,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant

GO = "spook_go"
SECRET = "hunter2-not-for-the-response"  # noqa: S105

FRONT_DOOR = "automation.front_door"

# Fewer traces than Home Assistant keeps by default.
KEEPS = 2


def _kept_runs(hass: HomeAssistant) -> list[BaseTrace]:
    """Return the runs Home Assistant kept a trace of for the front door.

    Home Assistant 2027.1 keeps them in a bucket per way they ended, where
    2026.12 has one bucket of runs. Every trace says whether it is a run.
    """
    buckets = hass.data[DATA_TRACE][FRONT_DOOR]
    return [trace for trace in buckets.all_traces() if not trace.not_triggered]


def _automation(actions: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    """Return the front door automation, fired by an event, with these actions."""
    return {
        "id": "front_door",
        "alias": "Front door",
        "triggers": [{"trigger": "event", "event_type": GO}],
        "actions": actions,
        **extra,
    }


# A step that does nothing, so a run that only has it finishes.
NOTHING = {"variables": {"nothing": True}}

# A step that fails on a value it reads: the error quotes that value.
FAILS = {
    "variables": {
        "secret": SECRET,
        "broken": "{{ secret | float }}",
    }
}


async def _setup(hass: HomeAssistant, *automations: dict[str, Any]) -> None:
    """Set up the automations and the action."""
    assert await async_setup_component(
        hass, "automation", {"automation": list(automations)}
    )
    await hass.async_block_till_done()
    assert SpookService(hass).async_register()


async def _fire(hass: HomeAssistant, times: int = 1, **data: Any) -> None:
    """Fire the event the automations listen to, and wait for the runs."""
    for _ in range(times):
        hass.bus.async_fire(GO, data)
        await hass.async_block_till_done()


async def _traces(
    hass: HomeAssistant,
    entity_id: str | list[str] = FRONT_DOOR,
    user: MockUser | None = None,
    **data: Any,
) -> dict[str, Any]:
    """Call the action, as this user when given, and return the response."""
    response = await hass.services.async_call(
        "automation",
        "get_traces",
        {"entity_id": entity_id, **data},
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    return response


async def test_a_finished_run(hass: HomeAssistant) -> None:
    """Test a run that finished is summarized, with every key there."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass)

    response = await _traces(hass)

    assert list(response) == [FRONT_DOOR]
    assert response[FRONT_DOOR]["stored_traces"] == DEFAULT_STORED_TRACES
    [run] = response[FRONT_DOOR]["runs"]

    assert list(run) == [
        "run_id",
        "started",
        "finished",
        "seconds",
        "trigger",
        "ended",
        "failed",
        "error",
        "error_step",
        "stop_reason",
        "last_step",
    ]
    assert isinstance(run["run_id"], str)
    assert run["run_id"]
    assert run["started"] <= run["finished"]
    assert run["seconds"] >= 0
    assert run["trigger"] == f"event '{GO}'"
    assert run["ended"] == "finished"
    assert run["failed"] is False
    assert run["error"] is None
    assert run["error_step"] is None
    assert run["stop_reason"] is None
    assert run["last_step"] == "action/0"


async def test_the_run_id_is_the_one_of_the_trace(hass: HomeAssistant) -> None:
    """Test the run ID is the one Home Assistant's trace view knows it by."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert [trace.run_id for trace in _kept_runs(hass)] == [run["run_id"]]


async def test_a_run_that_failed(hass: HomeAssistant) -> None:
    """Test a run that ended in an error says so, and where."""
    await _setup(hass, _automation([NOTHING, FAILS]))
    await _fire(hass)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert run["ended"] == "error"
    assert run["failed"] is True
    assert "float" in run["error"]
    assert run["error_step"] == "action/1"
    assert run["last_step"] == "action/1"


async def test_no_secrets_in_the_response(hass: HomeAssistant) -> None:
    """Test what the run read stays out: variables, config, the error's value."""
    await _setup(hass, _automation([FAILS]))
    await _fire(hass, password=SECRET)

    response = await _traces(hass)

    # The trace holds it, in the variables and in the error.
    [trace] = _kept_runs(hass)
    assert SECRET in json.dumps(trace.as_extended_dict(), default=str)

    assert SECRET not in json.dumps(response)
    assert "variables" not in json.dumps(response)


async def test_a_stop_with_an_error(hass: HomeAssistant) -> None:
    """Test a stop with an error counts as failed, with its reason."""
    await _setup(hass, _automation([{"stop": "The door is stuck", "error": True}]))
    await _fire(hass)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert run["ended"] == "stopped"
    assert run["failed"] is True
    assert run["stop_reason"] == "The door is stuck"
    assert run["error_step"] == "action/0"
    assert run["last_step"] == "action/0"


async def test_a_plain_stop(hass: HomeAssistant) -> None:
    """Test a stop without an error is the run doing what it was written to do."""
    await _setup(hass, _automation([NOTHING, {"stop": "Nobody home"}]))
    await _fire(hass)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert run["ended"] == "stopped"
    assert run["failed"] is False
    assert run["stop_reason"] == "Nobody home"
    assert run["error"] is None
    assert run["error_step"] is None
    assert run["last_step"] == "action/1"


async def test_conditions_that_failed(hass: HomeAssistant) -> None:
    """Test a run its conditions turned down is a run that did not fail."""
    await _setup(
        hass,
        _automation(
            [NOTHING], conditions=[{"condition": "template", "value_template": "no"}]
        ),
    )
    await _fire(hass)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert run["ended"] == "conditions_failed"
    assert run["failed"] is False
    assert run["last_step"] == "condition/0"


async def test_the_newest_first(hass: HomeAssistant) -> None:
    """Test the runs come newest first."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass, times=3)

    runs = (await _traces(hass))[FRONT_DOOR]["runs"]
    kept = [trace.run_id for trace in _kept_runs(hass)]

    assert [run["run_id"] for run in runs] == kept[::-1]
    assert [run["started"] for run in runs] == sorted(
        (run["started"] for run in runs), reverse=True
    )


async def test_limit(hass: HomeAssistant) -> None:
    """Test a limit returns the newest runs only."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass, times=3)

    every = (await _traces(hass))[FRONT_DOOR]["runs"]
    limited = (await _traces(hass, limit=2))[FRONT_DOOR]["runs"]

    assert [run["ended"] for run in every] == ["finished"] * 3
    assert limited == every[:2]


async def test_only_failed_is_filtered_before_the_limit(hass: HomeAssistant) -> None:
    """Test a limit with only failed runs means the last failed ones."""
    await _setup(
        hass,
        _automation(
            [
                {
                    "if": "{{ trigger.event.data.fail }}",
                    "then": [FAILS],
                }
            ]
        ),
    )
    await _fire(hass, fail=True)
    await _fire(hass, fail=False)
    await _fire(hass, fail=True)
    await _fire(hass, fail=False)

    every = (await _traces(hass))[FRONT_DOOR]["runs"]
    failed = (await _traces(hass, only_failed=True))[FRONT_DOOR]["runs"]
    last_failed = (await _traces(hass, only_failed=True, limit=1))[FRONT_DOOR]["runs"]

    assert [run["failed"] for run in every] == [False, True, False, True]
    assert failed == [every[1], every[3]]
    assert last_failed == [every[1]]


async def test_the_runs_it_is_set_to_keep(hass: HomeAssistant) -> None:
    """Test an automation set to keep fewer traces says how many it keeps."""
    await _setup(hass, _automation([NOTHING], trace={"stored_traces": KEEPS}))
    await _fire(hass, times=3)

    response = (await _traces(hass))[FRONT_DOOR]

    assert response["stored_traces"] == KEEPS
    assert len(response["runs"]) == KEEPS


async def test_never_ran(hass: HomeAssistant) -> None:
    """Test an automation that never ran has no runs."""
    await _setup(hass, _automation([NOTHING]))

    assert (await _traces(hass))[FRONT_DOOR] == {
        "stored_traces": DEFAULT_STORED_TRACES,
        "runs": [],
    }


async def test_an_automation_without_an_id(hass: HomeAssistant) -> None:
    """Test an automation without an ID has no traces, and is not refused.

    A call for every automation would fail on one without, otherwise.
    """
    without_id = _automation([NOTHING])
    del without_id["id"]
    without_id["alias"] = "Back door"
    await _setup(hass, _automation([NOTHING]), without_id)
    await _fire(hass)

    response = await _traces(hass, entity_id="all")

    assert response["automation.back_door"] == {"stored_traces": 0, "runs": []}
    assert len(response[FRONT_DOOR]["runs"]) == 1


async def test_every_automation_its_own(hass: HomeAssistant) -> None:
    """Test each automation gets its own runs, none of the other's."""
    back_door = _automation([NOTHING], id="back_door", alias="Back door")
    back_door["triggers"] = [{"trigger": "event", "event_type": "spook_other"}]
    await _setup(hass, _automation([NOTHING]), back_door)
    await _fire(hass, times=2)

    response = await _traces(hass, entity_id=[FRONT_DOOR, "automation.back_door"])

    assert [run["ended"] for run in response[FRONT_DOOR]["runs"]] == ["finished"] * 2
    assert response["automation.back_door"]["runs"] == []


async def test_a_run_still_running(hass: HomeAssistant) -> None:
    """Test a run that is still going says so, without an end."""
    await _setup(hass, _automation([{"wait_template": "{{ false }}"}]))

    # Waiting for Home Assistant to be done would wait for this run forever.
    hass.bus.async_fire(GO)
    for _ in range(20):
        if hass.states.get(FRONT_DOOR).attributes.get("current"):
            break
        await asyncio.sleep(0)

    [run] = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert run["ended"] == "still_running"
    assert run["finished"] is None
    assert run["seconds"] is None
    assert run["failed"] is False

    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": FRONT_DOOR}, blocking=True
    )
    await asyncio.sleep(0)


async def test_a_run_of_before_a_restart(hass: HomeAssistant) -> None:
    """Test a trace restored from disk is read and sorted with the live ones."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass)

    [live] = _kept_runs(hass)
    stored = json.loads(json.dumps(live.as_dict(), cls=JSONEncoder))
    stored["short_dict"]["run_id"] = stored["extended_dict"]["run_id"] = "earlier"
    for part in ("short_dict", "extended_dict"):
        stored[part]["timestamp"] = {
            "start": "2026-01-01T10:00:00+00:00",
            "finish": "2026-01-01T10:00:01.500000+00:00",
        }
    _async_store_restored_trace(hass, RestoredTrace(stored))

    # A trigger that looked at a change and did not fire is no run.
    looked = copy.deepcopy(stored)
    looked["short_dict"]["run_id"] = looked["extended_dict"]["run_id"] = "looked"
    looked["short_dict"]["not_triggered"] = True
    _async_store_restored_trace(hass, RestoredTrace(looked))

    runs = (await _traces(hass))[FRONT_DOOR]["runs"]

    assert [run["run_id"] for run in runs] == [live.run_id, "earlier"]
    assert runs[1]["seconds"] == pytest.approx(1.5)
    assert runs[1]["ended"] == "finished"
    assert runs[1]["trigger"] == f"event '{GO}'"


async def test_admins_only(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test only an admin reads the runs, like Home Assistant's trace listing."""
    await _setup(hass, _automation([NOTHING]))
    await _fire(hass)

    assert len((await _traces(hass, user=hass_admin_user))[FRONT_DOOR]["runs"]) == 1

    # A user who may use the house, but is no administrator. A read-only
    # user would be refused by Home Assistant itself, before Spook looks.
    user = await hass.auth.async_create_user("Anna", group_ids=[GROUP_ID_USER])
    with pytest.raises(Unauthorized):
        await _traces(hass, user=user)


async def test_limit_at_least_one(hass: HomeAssistant) -> None:
    """Test a limit below one is refused."""
    await _setup(hass, _automation([NOTHING]))

    with pytest.raises(vol.Invalid):
        await _traces(hass, limit=0)


async def test_the_example_of_the_failed_automations(hass: HomeAssistant) -> None:
    """Test the example on the documentation page finds the ones that failed."""
    back_door = _automation([NOTHING], id="back_door", alias="Back door")
    never = _automation([NOTHING], id="never", alias="Never")
    never["triggers"] = [{"trigger": "event", "event_type": "spook_never"}]
    await _setup(hass, _automation([FAILS]), back_door, never)
    await _fire(hass)

    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "failed_automations": {
                    "sequence": [
                        {
                            "action": "automation.get_traces",
                            "target": {"entity_id": "all"},
                            "data": {"limit": 1},
                            "response_variable": "traces",
                        },
                        {
                            "variables": {
                                "failed": (
                                    "{{ traces | dictsort"
                                    " | selectattr('1.runs')"
                                    " | selectattr('1.runs.0.failed')"
                                    " | map(attribute='0') | list }}"
                                )
                            }
                        },
                        {"variables": {"result": {"failed": "{{ failed }}"}}},
                        {"stop": "Done", "response_variable": "result"},
                    ]
                }
            }
        },
    )
    await hass.async_block_till_done()

    response = await hass.services.async_call(
        "script", "failed_automations", blocking=True, return_response=True
    )

    assert response == {"failed": [FRONT_DOOR]}


async def test_runs_of_before_a_restart_for_several_at_once(
    hass: HomeAssistant,
) -> None:
    """Test one call for several automations finds the saved runs of each.

    Home Assistant marks the saved traces restored before it has read them.
    The automations of one call are read at the same time, and a second
    read must wait for the first to finish loading.
    """
    back_door = _automation([NOTHING], id="back_door", alias="Back door")
    await _setup(hass, _automation([NOTHING]), back_door)
    await _fire(hass)

    # What Home Assistant saves at a stop, and starts without after a restart.
    saved = json.loads(
        json.dumps(
            {
                key: [trace.as_dict() for trace in buckets.all_traces()]
                for key, buckets in hass.data[DATA_TRACE].items()
            },
            cls=JSONEncoder,
        )
    )
    assert set(saved) == {"automation.front_door", "automation.back_door"}
    hass.data[DATA_TRACE].clear()
    hass.data.pop(DATA_TRACES_RESTORED, None)

    store = hass.data[DATA_TRACE_STORE]

    async def slow_load() -> dict[str, Any]:
        """Load the saved traces, the way a disk does: not at once."""
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return saved

    with patch.object(store, "async_load", slow_load):
        response = await _traces(hass, entity_id=[FRONT_DOOR, "automation.back_door"])

    assert len(response[FRONT_DOOR]["runs"]) == 1
    assert len(response["automation.back_door"]["runs"]) == 1

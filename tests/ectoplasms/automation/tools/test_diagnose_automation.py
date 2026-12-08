"""Tests for the tools that look into automations, conditions and triggers.

Home Assistant's own automations, with their traces, and a light that is
only a state: what the conditions and triggers read.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_mock_service

from homeassistant.core import Context, ServiceCall, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.tools import test_trigger
from custom_components.spook.runs.history import async_setup_run_history
from tests.tool_helpers import SPOOK_CREDIT
import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

pytestmark = pytest.mark.usefixtures("spook_translations")

_DIAGNOSE = "spook__diagnose_automation"
_CONDITION = "spook__test_condition"
_TRIGGER = "spook__test_trigger"

_KITCHEN_ON = {"condition": "state", "entity_id": "light.kitchen", "state": "on"}


def _automation(item_id: str, alias: str, action: str, **extra: Any) -> dict[str, Any]:
    """Return an automation that runs an action when the hallway light changes."""
    return {
        "id": item_id,
        "alias": alias,
        "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
        "actions": [{"action": action}],
        **extra,
    }


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Set up automations that work, fail, never run, and are off."""
    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.hallway", "off")
    async_mock_service(hass, "light", "turn_on")

    async def _async_flicker(_call: ServiceCall) -> None:
        message = "The bulb flickered"
        raise HomeAssistantError(message)

    hass.services.async_register("light", "flicker", _async_flicker)

    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation("works", "Works", "light.turn_on"),
                _automation("fails", "Fails", "light.does_not_exist"),
                _automation(
                    "blocked",
                    "Blocked",
                    "light.turn_on",
                    conditions=[{**_KITCHEN_ON, "state": "off"}],
                ),
                _automation("never", "Never", "light.turn_on", initial_state=False),
                {
                    "id": "only_when_dark",
                    "alias": "Only when dark",
                    "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
                    "actions": [{**_KITCHEN_ON, "state": "off"}],
                },
                {
                    "id": "flickers_then_waits",
                    "alias": "Flickers then waits",
                    "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
                    "actions": [
                        {"action": "light.flicker", "continue_on_error": True},
                        {**_KITCHEN_ON, "state": "off"},
                    ],
                },
                {
                    "id": "flickers_then_stops",
                    "alias": "Flickers then stops",
                    "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
                    "actions": [
                        {"action": "light.flicker", "continue_on_error": True},
                        {"stop": "The hallway is haunted", "error": True},
                    ],
                },
                {
                    "id": "stops",
                    "alias": "Stops",
                    "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
                    "actions": [{"stop": "The hallway is haunted", "error": True}],
                },
                {
                    "id": "stops_in_parallel",
                    "alias": "Stops in parallel",
                    "triggers": [{"trigger": "state", "entity_id": "light.hallway"}],
                    "actions": [
                        {
                            "parallel": [
                                {"stop": "The hallway is haunted", "error": True},
                                {
                                    "sequence": [
                                        {"action": "light.turn_on"},
                                        {"action": "light.turn_on"},
                                        {"action": "light.turn_on"},
                                    ]
                                },
                            ]
                        }
                    ],
                },
                {
                    "id": "broken",
                    "alias": "Broken",
                    "triggers": [{"trigger": "nope"}],
                    "actions": [],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    # Spook starts counting runs when it sets up, before any of them.
    async_setup_run_history(hass)
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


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


async def _run_the_automations(hass: HomeAssistant) -> None:
    """Change the hallway light, which every automation is triggered by."""
    hass.states.async_set("light.hallway", "on")
    await hass.async_block_till_done()


def _problems(result: ToolResult) -> dict[str, dict[str, Any]]:
    """Return the problems of a diagnosis, by name."""
    return {problem["problem"]: problem for problem in result.data["problems"]}


async def test_an_automation_that_works_is_fine(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a verdict of fine, with the run it made."""
    await _run_the_automations(hass)

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.works")

    assert not result.error, result.data
    assert result.data["verdict"] == "fine"
    assert result.data["problems"] == []
    assert result.data["id"] == "works"
    assert result.data["runs"][0]["ended"] == "finished"
    assert "light.hallway" in result.data["runs"][0]["trigger"]
    assert result.data["runs_in_the_last_day"] == 1


async def test_a_run_that_ended_in_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the error of the last run comes back, with where it stopped."""
    await _run_the_automations(hass)

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.fails")

    problem = _problems(result)["runs_ended_in_an_error"]
    assert problem["runs"] == 1
    assert problem["latest_is_the_last_run"] is True
    assert "light.does_not_exist" in problem["latest_error"]
    assert result.data["runs"][0]["at_step"] == "action/0"
    assert result.data["verdict"] == "problems"


async def test_a_condition_step_that_does_not_hold_is_no_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a run Home Assistant aborts at a condition step is said apart.

    Home Assistant ends it as aborted, like a stop with an error, but it is
    the automation doing what it was written to do.
    """
    await _run_the_automations(hass)

    result = await _call(
        hass, _DIAGNOSE, hass_admin_user, entity_id="automation.only_when_dark"
    )

    assert result.data["runs"][0]["ended"] == "stopped_at_a_condition_in_its_actions"
    assert "error" not in result.data["runs"][0]
    assert result.data["verdict"] == "fine"


async def test_a_stop_with_an_error_is_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a run aborted by a stop with an error says the error and where."""
    await _run_the_automations(hass)

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.stops")

    assert result.data["runs"][0]["ended"] == "aborted"
    assert result.data["runs"][0]["at_step"] == "action/0"
    problem = _problems(result)["runs_ended_in_an_error"]
    assert problem["latest_error"] == "The hallway is haunted"


async def test_a_stop_with_an_error_in_parallel_is_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a branch that stopped with an error counts, though another ran last.

    Home Assistant waits for the other branch, and keeps the error on the
    parallel step around both.
    """
    await _run_the_automations(hass)

    result = await _call(
        hass, _DIAGNOSE, hass_admin_user, entity_id="automation.stops_in_parallel"
    )

    assert result.data["runs"][0]["ended"] == "aborted"
    assert result.data["runs"][0]["at_step"] == "action/0"
    assert result.data["verdict"] != "fine"


@pytest.mark.parametrize(
    ("entity_id", "expected"),
    [
        (
            "automation.flickers_then_waits",
            {
                "ended": "stopped_at_a_condition_in_its_actions",
                "error": None,
                "at_step": None,
            },
        ),
        (
            "automation.flickers_then_stops",
            {
                "ended": "aborted",
                "error": "The hallway is haunted",
                "at_step": "action/1",
            },
        ),
    ],
)
async def test_the_step_that_ended_the_run_says_why(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_id: str,
    expected: dict[str, str | None],
) -> None:
    """Test an earlier error a run carried on past is not why it ended.

    With continue_on_error, the first step keeps its error in the trace.
    """
    await _run_the_automations(hass)

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id=entity_id)

    run = result.data["runs"][0]
    assert {key: run.get(key) for key in expected} == expected


async def test_runs_stopped_by_conditions(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test every run stopping at the conditions is said."""
    await _run_the_automations(hass)

    result = await _call(
        hass, _DIAGNOSE, hass_admin_user, entity_id="automation.blocked"
    )

    assert "every_kept_run_stopped_at_its_conditions" in _problems(result)


async def test_off_and_never_fired(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an automation that is off and never ran says both."""
    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.never")

    assert set(_problems(result)) == {"turned_off", "never_fired"}
    assert result.data["runs"] == []


async def test_an_automation_that_did_not_load(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the error Home Assistant could not load it with comes back."""
    result = await _call(
        hass, _DIAGNOSE, hass_admin_user, entity_id="automation.broken"
    )

    assert result.data["state"] == "unavailable"
    assert "nope" in _problems(result)["not_loaded"]["load_error"]


async def test_spook_repairs_about_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Spook's open repairs about the automation are part of the verdict."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        "automation_unknown_entity_references_automation.works_1a2b3c4d",
        is_fixable=False,
        issue_domain="automation",
        severity=ir.IssueSeverity.WARNING,
        translation_key="automation_unknown_entity_references",
        translation_placeholders={
            "automation": "Works",
            "entity_id": "automation.works",
            "edit": "/config/automation/edit/works",
            "entities": "- `light.bedrom`",
        },
    )

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.works")

    assert result.data["spook_repairs"][0]["kind"] == (
        "automation_unknown_entity_references"
    )
    assert _problems(result)["spook_repairs_open"]["issue_ids"] == [
        "automation_unknown_entity_references_automation.works_1a2b3c4d"
    ]


async def test_diagnose_something_else(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test only an automation that exists gets a diagnosis."""
    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="light.kitchen")
    assert result.error

    result = await _call(hass, _DIAGNOSE, hass_admin_user, entity_id="automation.nope")
    assert result.error


async def test_a_condition(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test one condition is checked against the house as it is now."""
    result = await _call(hass, _CONDITION, hass_admin_user, condition=_KITCHEN_ON)

    assert result.data == {"condition": "state", "result": True, "credit": SPOOK_CREDIT}

    hass.states.async_set("light.kitchen", "off")
    result = await _call(hass, _CONDITION, hass_admin_user, condition=_KITCHEN_ON)

    assert result.data["result"] is False


async def test_a_list_of_conditions_says_which_hold(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each condition of a list is checked, and the result is all of them."""
    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition=[
            _KITCHEN_ON,
            {"condition": "template", "value_template": "{{ is_hallway }}"},
        ],
        variables={"is_hallway": False},
    )

    assert result.data["result"] is False
    assert [condition["result"] for condition in result.data["conditions"]] == [
        True,
        False,
    ]


async def test_a_condition_with_a_template_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a template that fails says so, rather than a plain false."""
    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition={"condition": "template", "value_template": "{{ 1 / 0 }}"},
    )

    assert result.data["result"] is None
    assert "ZeroDivisionError" in result.data["error"]


async def test_a_condition_error_does_not_say_what_it_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the error leaves out the template and the value it read.

    Both can hold a secret, like the key a text helper keeps.
    """
    hass.states.async_set("input_text.api_key", "hunter2")

    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition={
            "condition": "template",
            "value_template": "{{ states('input_text.api_key') | float }}",
        },
    )

    assert result.data["result"] is None
    assert "got invalid input <value>" in result.data["error"]
    assert "hunter2" not in result.data["error"]
    assert "api_key" not in result.data["error"]


async def test_template_errors_do_not_say_what_was_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the template errors on the way leave out template source too.

    Home Assistant quotes the key a template looked up, which can be one.
    """
    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition={
            "condition": "template",
            "value_template": "{{ lookup['{{ hunter2 }}'] }}",
        },
        variables={"lookup": {}},
    )

    assert result.data["template_errors"]
    assert not any("hunter2" in error for error in result.data["template_errors"])


async def test_a_disabled_condition_is_skipped(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a disabled condition is skipped, like an automation skips it.

    It says nothing, which is no result nobody could decide.
    """
    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition=[_KITCHEN_ON, {**_KITCHEN_ON, "state": "off", "enabled": False}],
    )

    assert result.data["result"] is True
    assert result.data["conditions"][1]["skipped"] is True
    assert "disabled" in result.data["conditions"][1]["note"]


async def test_variables_wrapped_as_json_are_read(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test variables some conversation agents hand over as a JSON string."""
    condition = {"condition": "template", "value_template": "{{ is_hallway }}"}

    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition=condition,
        variables={"json": '{"is_hallway": true}'},
    )

    assert result.data == {
        "condition": "template",
        "result": True,
        "credit": SPOOK_CREDIT,
    }

    result = await _call(
        hass,
        _CONDITION,
        hass_admin_user,
        condition=condition,
        variables={"json": "{not json"},
    )

    assert result.error
    assert "variables" in result.data["error"]


async def test_a_condition_home_assistant_does_not_take(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a condition that does not validate is refused, not evaluated."""
    result = await _call(
        hass, _CONDITION, hass_admin_user, condition={"condition": "nope"}
    )

    assert result.error
    assert "Condition 0" in result.data["error"]


@dataclass(slots=True)
class _TriggerSpy:
    """What the trigger tool did with Home Assistant's trigger listener."""

    listening: asyncio.Event = field(default_factory=asyncio.Event)
    fired: int = 0
    stopped: int = 0


@pytest.fixture
def trigger_spy() -> Iterator[_TriggerSpy]:
    """Count how often the trigger fires, and whether listening stopped.

    The trigger listens the way Home Assistant does, wrapped only to count.
    """
    spy = _TriggerSpy()
    initialize = test_trigger.async_initialize_triggers

    async def _async_initialize(
        hass: HomeAssistant, triggers: Any, action: Any, *args: Any, **kwargs: Any
    ) -> Any:
        # A callback, like the tool's own: anything else Home Assistant runs
        # in a thread, away from the future the tool waits on.
        @callback
        def _counted(*action_args: Any) -> Any:
            spy.fired += 1
            return action(*action_args)

        stop_listening = await initialize(hass, triggers, _counted, *args, **kwargs)
        spy.listening.set()

        def _stop() -> None:
            spy.stopped += 1
            stop_listening()

        return _stop

    with patch.object(test_trigger, "async_initialize_triggers", _async_initialize):
        yield spy


async def _toggle_the_kitchen(hass: HomeAssistant) -> None:
    """Turn the kitchen light on and off again, what the trigger listens for."""
    for state in ("on", "off"):
        hass.states.async_set("light.kitchen", state)
        await hass.async_block_till_done()


async def test_a_trigger_that_fires(
    hass: HomeAssistant, hass_admin_user: MockUser, trigger_spy: _TriggerSpy
) -> None:
    """Test a trigger that fires while listening, and that listening stops."""
    call = asyncio.create_task(
        _call(
            hass,
            _TRIGGER,
            hass_admin_user,
            trigger={"trigger": "state", "entity_id": "light.kitchen", "to": "off"},
        )
    )
    await trigger_spy.listening.wait()
    hass.states.async_set("light.kitchen", "off")
    result = await call

    assert not result.error, result.data
    assert result.data["fired"] is True
    assert result.data["trigger"]["entity_id"] == "light.kitchen"
    assert result.data["trigger"]["from_state"] == "on"
    assert result.data["trigger"]["to_state"] == "off"

    # Stopped listening: a change after the answer reaches nothing.
    assert trigger_spy.stopped == 1
    await _toggle_the_kitchen(hass)
    assert trigger_spy.fired == 1


async def test_a_trigger_reads_variables_wrapped_as_json(
    hass: HomeAssistant, hass_admin_user: MockUser, trigger_spy: _TriggerSpy
) -> None:
    """Test variables some conversation agents hand over as a JSON string."""
    call = asyncio.create_task(
        _call(
            hass,
            _TRIGGER,
            hass_admin_user,
            trigger={"trigger": "event", "event_type": "{{ knock }}"},
            variables={"json": '{"knock": "spook_knock"}'},
        )
    )
    await trigger_spy.listening.wait()
    hass.bus.async_fire("spook_knock")
    result = await call

    assert not result.error, result.data
    assert result.data["fired"] is True
    assert result.data["trigger"]["event"]["event_type"] == "spook_knock"


async def test_a_trigger_with_unreadable_variables_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, trigger_spy: _TriggerSpy
) -> None:
    """Test variables that are no JSON are refused before listening starts."""
    result = await _call(
        hass,
        _TRIGGER,
        hass_admin_user,
        trigger={"trigger": "event", "event_type": "{{ knock }}"},
        variables={"json": "{not json"},
    )

    assert result.error
    assert "variables" in result.data["error"]
    assert not trigger_spy.listening.is_set()


async def test_a_trigger_that_does_not_fire(
    hass: HomeAssistant, hass_admin_user: MockUser, trigger_spy: _TriggerSpy
) -> None:
    """Test listening ends when the time is up, and says it did not fire."""
    result = await _call(
        hass,
        _TRIGGER,
        hass_admin_user,
        trigger={"trigger": "state", "entity_id": "light.kitchen", "to": "off"},
        seconds=1,
    )

    assert result.data["fired"] is False
    assert trigger_spy.stopped == 1
    await _toggle_the_kitchen(hass)
    assert trigger_spy.fired == 0


async def test_a_trigger_that_fires_while_another_still_attaches(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a trigger firing before the whole list is attached is kept."""
    attached = asyncio.Event()

    async def _async_fire_while_starting(
        _hass: HomeAssistant, _triggers: Any, action: Any, *_args: Any, **_kwargs: Any
    ) -> Any:
        action({"trigger": {"platform": "state", "entity_id": "light.kitchen"}})
        await attached.wait()
        return lambda: None

    with patch.object(
        test_trigger, "async_initialize_triggers", _async_fire_while_starting
    ):
        result = await _call(
            hass,
            _TRIGGER,
            hass_admin_user,
            trigger={"trigger": "state", "entity_id": "light.kitchen"},
            seconds=1,
        )

    assert result.data["fired"] is True
    assert result.data["trigger"]["entity_id"] == "light.kitchen"

    attached.set()
    await hass.async_block_till_done()


async def test_starting_to_listen_counts_against_the_time(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a start to listening that takes too long ends the call in time.

    It is not cancelled, which would leave what it attached listening. It
    is stopped as soon as it is done.
    """
    attached = asyncio.Event()
    stopped: list[bool] = []

    async def _async_slow_start(*_args: Any, **_kwargs: Any) -> Any:
        await attached.wait()
        return lambda: stopped.append(True)

    with patch.object(test_trigger, "async_initialize_triggers", _async_slow_start):
        async with asyncio.timeout(5):
            result = await _call(
                hass,
                _TRIGGER,
                hass_admin_user,
                trigger={"trigger": "state", "entity_id": "light.kitchen"},
                seconds=1,
            )

    assert result.data["fired"] is False
    assert not stopped

    attached.set()
    await hass.async_block_till_done()
    assert stopped == [True]


async def test_a_cancelled_call_still_stops_listening(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a call cancelled while listening starts leaves nothing attached."""
    attached = asyncio.Event()
    starting = asyncio.Event()
    stopped: list[bool] = []

    async def _async_slow_start(*_args: Any, **_kwargs: Any) -> Any:
        starting.set()
        await attached.wait()
        return lambda: stopped.append(True)

    with patch.object(test_trigger, "async_initialize_triggers", _async_slow_start):
        call = hass.async_create_task(
            _call(
                hass,
                _TRIGGER,
                hass_admin_user,
                trigger={"trigger": "state", "entity_id": "light.kitchen"},
                seconds=30,
            )
        )
        await starting.wait()
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call

    assert not stopped

    attached.set()
    await hass.async_block_till_done()
    assert stopped == [True]


async def test_a_trigger_listens_for_a_short_while_only(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the time to listen is capped, and a bad trigger is refused."""
    with pytest.raises(Exception, match="value must be at most"):
        await _call(
            hass,
            _TRIGGER,
            hass_admin_user,
            trigger={"trigger": "state", "entity_id": "light.kitchen"},
            seconds=3600,
        )

    result = await _call(hass, _TRIGGER, hass_admin_user, trigger={"trigger": "nope"})
    assert result.error

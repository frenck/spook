"""Tests for the steps that wait: a delay, a wait template, a wait for a trigger.

These pin the premise: after a wait that takes time, the house and the
clock moved on, so what reads them is unknown, not what they are now. What
does not read them stays known, and so does a wait that takes no time.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import MATCH_ALL
from homeassistant.core import Event, callback
from pytest_homeassistant.common import async_mock_service

from custom_components.spook.dry_run import waits

import pytest

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Calls

pytestmark = pytest.mark.usefixtures("house")

HALL_ON: Final = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
DOOR_IS_ON: Final = {
    "condition": "state",
    "entity_id": "binary_sensor.door",
    "state": "on",
}
DOOR_TEMPLATE: Final = "{{ is_state('binary_sensor.door', 'on') }}"
HALL_TEMPLATE: Final = "{{ is_state('light.hall', 'on') }}"


def _step(answer: dict[str, Any], path: str) -> dict[str, Any]:
    """Return the row of a step by its path."""
    return next(step for step in answer["steps"] if step["path"] == path)


def _wait_is(name: str = "seen") -> dict[str, Any]:
    """Return a variables step that keeps what the run has in `wait`."""
    return {"variables": {name: "{{ wait }}"}}


async def test_a_delay_of_nothing_changes_nothing(hass: HomeAssistant) -> None:
    """Test a delay of 0 goes on at once, as core does: the rest stays known."""
    answer = await dry_run(hass, automation({"delay": 0}, DOOR_IS_ON))

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "delay": 0.0,
        "waits": False,
    }
    assert _step(answer, "action/1")["result"] is True
    assert answer["ends"] == "finished"
    assert answer["changes_nothing"] is True


async def test_after_a_delay_the_house_is_not_known(hass: HomeAssistant) -> None:
    """Test a state read after a delay is unknown, not the state of now.

    The door is on now. Five minutes later, nobody knows.
    """
    answer = await dry_run(hass, automation({"delay": {"minutes": 5}}, DOOR_IS_ON))

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "delay": 300.0,
        "waits": True,
    }
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert answer["why"] == "it reads the house, after action/0 waits"


@pytest.mark.parametrize(
    "condition",
    [
        {"condition": "template", "value_template": "{{ now().hour >= 0 }}"},
        {"condition": "time", "after": "00:00:00"},
        {"condition": "not", "conditions": [{"condition": "sun", "after": "sunset"}]},
    ],
    ids=["now", "time", "sun"],
)
async def test_after_a_delay_the_clock_is_not_known(
    hass: HomeAssistant, condition: dict[str, Any]
) -> None:
    """Test what reads the clock after a delay is unknown: it is later then."""
    answer = await dry_run(hass, automation({"delay": 60}, condition))

    assert answer["ends"] == "cannot_tell"
    assert answer["why"] == "it reads the time, after action/0 waits"


async def test_after_a_delay_what_reads_no_house_stays_known(
    hass: HomeAssistant,
) -> None:
    """Test a delay leaves variables alone: only the house and the clock move."""
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"level": 30}},
            {"delay": 60},
            {"variables": {"double": "{{ level * 2 }}"}},
            {"condition": "template", "value_template": "{{ double == 60 }}"},
        ),
    )

    assert _step(answer, "action/2")["variables"] == {"double": 60}
    assert answer["ends"] == "finished"


async def test_a_call_after_a_delay_is_unknown(hass: HomeAssistant) -> None:
    """Test a call after a delay is not judged on the state of now."""
    answer = await dry_run(
        hass,
        automation(
            {"delay": 60},
            {"action": "light.turn_on", "target": {"entity_id": "light.lounge"}},
        ),
    )

    assert _step(answer, "action/1")["entities"] == {
        "light.lounge": {"unknown": "it reads the house, after action/0 waits"}
    }
    assert answer["changes_nothing"] is None


@pytest.mark.parametrize(
    ("delay", "seconds"),
    [
        ("{{ states('input_number.level') | int }}", 40.0),
        ({"minutes": "{{ 1 + 1 }}"}, 120.0),
        ("00:01:30", 90.0),
        ("{{ {'seconds': 5} }}", 5.0),
    ],
    ids=["template", "dict_of_templates", "string", "template_of_a_dict"],
)
async def test_a_delay_is_rendered_the_way_core_renders_it(
    hass: HomeAssistant, delay: Any, seconds: float
) -> None:
    """Test a delay is reported rendered, in seconds."""
    answer = await dry_run(hass, automation({"delay": delay}))

    assert _step(answer, "action/0")["delay"] == seconds
    assert answer["ends"] == "finished"


async def test_a_delay_that_is_no_time_aborts_the_run(hass: HomeAssistant) -> None:
    """Test a delay that renders to no time period aborts, also on error."""
    answer = await dry_run(
        hass,
        automation(
            {"delay": "{{ 'soon' }}", "continue_on_error": True},
            HALL_ON,
        ),
    )

    assert answer["ends"] == "error"
    assert answer["at"] == "action/0"
    assert answer["error"].startswith("Its delay is no time period")


async def test_a_delay_that_reads_what_is_not_known(hass: HomeAssistant) -> None:
    """Test a delay from the trigger, which nobody gave, cannot be told."""
    answer = await dry_run(
        hass, automation({"delay": "{{ trigger.to_state.state | int }}"})
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["why"].startswith("its delay is not known: it reads trigger")


async def test_a_wait_template_true_now_goes_on_at_once(hass: HomeAssistant) -> None:
    """Test a wait template that holds now waits not: the rest stays known.

    Core checks it before it waits, and goes on with the timeout left whole.
    """
    answer = await dry_run(
        hass,
        automation(
            {"wait_template": DOOR_TEMPLATE, "timeout": 30},
            _wait_is(),
            DOOR_IS_ON,
        ),
    )

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "timeout": 30.0,
        "continue_on_timeout": True,
        "true_now": True,
        "waits": False,
    }
    assert _step(answer, "action/1")["variables"] == {
        "seen": {"remaining": 30.0, "completed": True}
    }
    assert answer["ends"] == "finished"


async def test_a_wait_template_false_now_waits(hass: HomeAssistant) -> None:
    """Test a wait template that does not hold now waits, and taints the rest.

    Without a timeout, a run only goes on once it holds.
    """
    answer = await dry_run(
        hass,
        automation({"wait_template": HALL_TEMPLATE}, _wait_is(), DOOR_IS_ON),
    )

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "true_now": False,
        "waits": True,
    }
    assert _step(answer, "action/1")["variables"] == {
        "seen": {"remaining": None, "completed": True}
    }
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/2"
    assert answer["why"] == "it reads the house, after action/0 waits"


async def test_a_wait_template_that_reads_a_change(hass: HomeAssistant) -> None:
    """Test a wait on what an earlier step changes is not true now, nor false.

    The hall is off now, and the step before turns it on.
    """
    answer = await dry_run(
        hass, automation(HALL_ON, {"wait_template": HALL_TEMPLATE}, DOOR_IS_ON)
    )

    row = _step(answer, "action/1")
    assert row["true_now"] is None
    assert row["waits"] is None
    assert row["unknown"] == "it reads light.hall, which action/0 changes"
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/2"
    assert answer["why"] == "it reads the house, after action/1 waits"


async def test_a_wait_that_may_time_out_and_end_the_run(hass: HomeAssistant) -> None:
    """Test a wait with a timeout that ends the run on it cannot be told past."""
    answer = await dry_run(
        hass,
        automation(
            {
                "wait_template": HALL_TEMPLATE,
                "timeout": "00:05:00",
                "continue_on_timeout": False,
            },
            HALL_ON,
        ),
    )

    assert _step(answer, "action/0") == {
        "path": "action/0",
        "timeout": 300.0,
        "continue_on_timeout": False,
        "true_now": False,
        "waits": True,
    }
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"
    assert "continue_on_timeout" in answer["why"]
    assert len(answer["steps"]) == 1


async def test_a_wait_that_may_time_out_and_go_on(hass: HomeAssistant) -> None:
    """Test a wait that goes on after a timeout leaves `wait` unknown."""
    answer = await dry_run(
        hass,
        automation(
            {"wait_template": HALL_TEMPLATE, "timeout": 60},
            {"variables": {"done": "{{ wait.completed }}"}},
        ),
    )

    assert _step(answer, "action/1")["variables"]["done"].startswith(
        "unknown: it reads done: it reads wait.completed"
    )
    assert answer["ends"] == "finished"


async def test_a_wait_with_a_timeout_of_nothing(hass: HomeAssistant) -> None:
    """Test a timeout of 0 times out at once, as core: nothing waits."""
    went_on = await dry_run(
        hass,
        automation(
            {"wait_template": HALL_TEMPLATE, "timeout": 0}, _wait_is(), DOOR_IS_ON
        ),
    )
    ended = await dry_run(
        hass,
        automation(
            {
                "wait_template": HALL_TEMPLATE,
                "timeout": 0,
                "continue_on_timeout": False,
            },
            HALL_ON,
        ),
    )

    assert _step(went_on, "action/0")["waits"] is False
    assert _step(went_on, "action/1")["variables"] == {
        "seen": {"remaining": 0.0, "completed": False}
    }
    assert went_on["ends"] == "finished"
    assert ended["ends"] == "error"
    assert ended["at"] == "action/0"


async def test_a_wait_for_a_trigger_waits(hass: HomeAssistant) -> None:
    """Test a wait for a trigger is reported as written, and taints the rest."""
    answer = await dry_run(
        hass,
        automation(
            {
                "wait_for_trigger": [
                    {
                        "trigger": "state",
                        "entity_id": "binary_sensor.door",
                        "to": "off",
                        "for": "{{ 5 }}",
                    }
                ],
                "timeout": 120,
            },
            {"variables": {"who": "{{ wait.trigger.to_state.state }}"}},
            {"variables": {"level": "{{ 40 }}"}},
            DOOR_IS_ON,
        ),
    )

    row = _step(answer, "action/0")
    assert {key: row[key] for key in ("waits", "timeout", "continue_on_timeout")} == {
        "waits": True,
        "timeout": 120.0,
        "continue_on_timeout": True,
    }
    (trigger,) = row["wait_for_trigger"]
    assert trigger["trigger"] == "state"
    assert trigger["entity_id"] == ["binary_sensor.door"]
    assert trigger["for"] == "{{ 5 }}"
    assert _step(answer, "action/1")["variables"]["who"].startswith(
        "unknown: it reads who: it reads wait.trigger"
    )
    assert _step(answer, "action/2")["variables"] == {"level": 40}
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/3"


async def test_a_wait_for_a_trigger_that_may_end_the_run(hass: HomeAssistant) -> None:
    """Test a wait for a trigger that ends the run on a timeout stops the walk."""
    answer = await dry_run(
        hass,
        automation(
            {
                "wait_for_trigger": [{"trigger": "event", "event_type": "boo"}],
                "timeout": 10,
                "continue_on_timeout": False,
            },
            HALL_ON,
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/0"


async def test_a_wait_for_a_trigger_without_a_timeout(hass: HomeAssistant) -> None:
    """Test a wait for a trigger without a timeout has nothing of one left."""
    answer = await dry_run(
        hass,
        automation(
            {"wait_for_trigger": [{"trigger": "event", "event_type": "boo"}]},
            {"variables": {"left": "{{ wait.remaining }}"}},
            {"variables": {"done": "{{ wait.completed }}"}},
        ),
    )

    assert _step(answer, "action/1")["variables"] == {"left": None}
    assert _step(answer, "action/2")["variables"]["done"].startswith("unknown:")


async def test_a_response_only_makes_its_readers_unknown(hass: HomeAssistant) -> None:
    """Test a response is unknown to who reads it, and to nobody else."""
    hass.services.async_register(
        "weather",
        "get_forecasts",
        lambda _call: {},
        supports_response="only",  # type: ignore[arg-type]
    )
    answer = await dry_run(
        hass,
        automation(
            {"action": "weather.get_forecasts", "response_variable": "forecast"},
            {"variables": {"rain": "{{ forecast.rain }}", "level": 40}},
            {"condition": "template", "value_template": "{{ level == 40 }}"},
            {"condition": "template", "value_template": "{{ rain }}"},
        ),
    )

    variables = _step(answer, "action/1")["variables"]
    assert variables["rain"].startswith("unknown: it reads rain: it reads forecast")
    assert variables == {"rain": variables["rain"], "level": 40}
    assert _step(answer, "action/2")["result"] is True
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/3"
    assert answer["why"].startswith("it reads rain: it reads forecast")


async def test_a_dry_run_that_waits_leaves_nothing_behind(
    hass: HomeAssistant, house: Calls
) -> None:
    """Test a walk through every kind of wait sets up, calls and fires nothing.

    No trigger is set up for the wait for a trigger, and no listener for
    the wait template: the bus has the listeners it had.
    """
    events: list[Event] = []

    @callback
    def _heard(event: Event) -> None:
        events.append(event)

    boo = async_mock_service(hass, "test", "boo")
    hass.bus.async_listen(MATCH_ALL, _heard)
    states = [state.as_dict() for state in hass.states.async_all()]
    listeners = hass.bus.async_listeners()

    answer = await dry_run(
        hass,
        automation(
            {"delay": 300},
            {"wait_template": HALL_TEMPLATE, "timeout": 60},
            {
                "wait_for_trigger": [
                    {"trigger": "state", "entity_id": "light.hall", "to": "on"},
                    {"trigger": "event", "event_type": "test_event"},
                ],
                "timeout": 60,
            },
            {"action": "test.boo"},
            HALL_ON,
        ),
    )
    await hass.async_block_till_done()

    assert answer["ends"] == "finished"
    assert [step["path"] for step in answer["steps"]] == [
        f"action/{index}" for index in range(5)
    ]
    assert not boo
    assert not any(house.values())
    assert not events
    assert [state.as_dict() for state in hass.states.async_all()] == states
    assert hass.bus.async_listeners() == listeners


def _register_forecasts(hass: HomeAssistant) -> None:
    """Register an action that only gives a response."""
    hass.services.async_register(
        "weather",
        "get_forecasts",
        lambda _call: {},
        supports_response="only",  # type: ignore[arg-type]
    )


@pytest.mark.parametrize(
    "template",
    [
        "{{ forecast is defined }}",
        "{{ forecast is undefined }}",
        "{{ forecast | default('none') }}",
        "{{ forecast.rain is defined }}",
    ],
)
async def test_a_response_that_may_not_be_set(
    hass: HomeAssistant, template: str
) -> None:
    """Test a response with continue_on_error is not even known to be there.

    A call the integration fails, which Spook cannot foresee, leaves the
    variable undefined in a real run.
    """
    _register_forecasts(hass)
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "weather.get_forecasts",
                "response_variable": "forecast",
                "continue_on_error": True,
            },
            {"variables": {"seen": template}},
        ),
    )

    assert _step(answer, "action/1")["variables"]["seen"].startswith(
        "unknown: it reads seen: it reads forecast"
    )


async def test_a_response_without_continue_on_error_is_there(
    hass: HomeAssistant,
) -> None:
    """Test a response without continue_on_error is there: a failing call stops."""
    _register_forecasts(hass)
    answer = await dry_run(
        hass,
        automation(
            {"action": "weather.get_forecasts", "response_variable": "forecast"},
            {"variables": {"seen": "{{ forecast is defined }}"}},
        ),
    )

    assert _step(answer, "action/1")["variables"] == {"seen": True}


async def test_a_stop_with_a_response_that_may_not_be_set(
    hass: HomeAssistant,
) -> None:
    """Test a stop that hands on a response that may not be set cannot be told.

    Core ends it with an error when the variable is not defined.
    """
    _register_forecasts(hass)
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "weather.get_forecasts",
                "response_variable": "forecast",
                "continue_on_error": True,
            },
            {"stop": "Done", "response_variable": "forecast"},
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"


async def test_a_response_over_a_variable_that_was_there(
    hass: HomeAssistant,
) -> None:
    """Test a failing call keeps what the variable held: it is there for sure.

    Core sets the response only after the call succeeds. One that may be
    missing before stays that way.
    """
    _register_forecasts(hass)
    may_fail: dict[str, Any] = {
        "action": "weather.get_forecasts",
        "continue_on_error": True,
    }
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"forecast": "none yet"}},
            {**may_fail, "response_variable": "forecast"},
            {"variables": {"seen": "{{ forecast is defined }}"}},
            {**may_fail, "response_variable": "later"},
            {**may_fail, "response_variable": "later"},
            {"variables": {"again": "{{ later is defined }}"}},
        ),
    )

    assert _step(answer, "action/2")["variables"] == {"seen": True}
    assert _step(answer, "action/5")["variables"]["again"].startswith(
        "unknown: it reads again: it reads later"
    )


@pytest.mark.parametrize(
    "template", ["{{ false }}", "{{ level > 50 }}"], ids=["false", "variable"]
)
async def test_a_wait_template_that_stays_false_waits_forever(
    hass: HomeAssistant, template: str
) -> None:
    """Test a wait on what nothing can make true never ends, without a timeout.

    Core checks it again only when a state or the clock it reads moves.
    """
    answer = await dry_run(
        hass,
        automation({"variables": {"level": 30}}, {"wait_template": template}, HALL_ON),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert answer["why"].startswith("it waits forever")


async def test_a_wait_template_that_stays_false_times_out(
    hass: HomeAssistant,
) -> None:
    """Test a wait on what nothing can make true surely times out."""
    went_on = await dry_run(
        hass,
        automation(
            {"wait_template": "{{ false }}", "timeout": 10}, _wait_is(), DOOR_IS_ON
        ),
    )
    ended = await dry_run(
        hass,
        automation(
            {
                "wait_template": "{{ false }}",
                "timeout": 10,
                "continue_on_timeout": False,
            },
            HALL_ON,
        ),
    )

    assert _step(went_on, "action/1")["variables"] == {
        "seen": {"remaining": 0.0, "completed": False}
    }
    assert went_on["ends"] == "cannot_tell"
    assert went_on["why"] == "it reads the house, after action/0 waits"
    assert ended["ends"] == "error"
    assert ended["at"] == "action/0"


async def test_a_response_in_a_sequence_that_passes_errors(
    hass: HomeAssistant,
) -> None:
    """Test continue_on_error around a call lets its response go missing too.

    A failing call ends the sequence, and the step around it lets the error
    pass: the run goes on after it without the response.
    """
    _register_forecasts(hass)
    answer = await dry_run(
        hass,
        automation(
            {
                "sequence": [
                    {"action": "weather.get_forecasts", "response_variable": "forecast"}
                ],
                "continue_on_error": True,
            },
            {"variables": {"seen": "{{ forecast is defined }}"}},
        ),
    )

    assert _step(answer, "action/1")["variables"]["seen"].startswith(
        "unknown: it reads seen: it reads forecast"
    )


async def test_after_a_delay_an_unavailable_entity_may_be_back(
    hass: HomeAssistant,
) -> None:
    """Test a light unavailable now is not passed by for sure after a wait."""
    answer = await dry_run(
        hass,
        automation(
            {"delay": 60},
            {"action": "light.turn_on", "target": {"entity_id": "light.porch"}},
            {"action": "light.turn_on", "target": {"entity_id": "light.gone"}},
        ),
    )

    assert _step(answer, "action/1")["entities"] == {
        "light.porch": {"unknown": "it reads the house, after action/0 waits"}
    }
    assert _step(answer, "action/2")["entities"] == {
        "light.gone": {"unknown": "it reads the house, after action/0 waits"}
    }
    assert answer["changes_nothing"] is None


async def test_without_a_wait_an_unavailable_entity_is_passed_by(
    hass: HomeAssistant,
) -> None:
    """Test a light unavailable now is passed by, with nothing waiting first."""
    answer = await dry_run(
        hass,
        automation({"action": "light.turn_on", "target": {"entity_id": "light.porch"}}),
    )

    assert _step(answer, "action/0")["entities"] == {
        "light.porch": "skipped_unavailable"
    }
    assert answer["changes_nothing"] is True


async def test_a_trigger_that_fires_sets_its_variables(hass: HomeAssistant) -> None:
    """Test the variables a trigger of a wait sets are unknown after it.

    One that was there before is still there; one that was not may not be.
    """
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"level": 30}},
            {
                "wait_for_trigger": [
                    {
                        "trigger": "event",
                        "event_type": "boo",
                        "variables": {"level": 60, "who": "{{ trigger.event }}"},
                    },
                    {
                        "trigger": "event",
                        "event_type": "off",
                        "enabled": False,
                        "variables": {"never": 1},
                    },
                ],
                "timeout": 30,
            },
            {
                "variables": {
                    "level_now": "{{ level }}",
                    "is_there": "{{ level is defined }}",
                    "who_there": "{{ who is defined }}",
                    "never_there": "{{ never is defined }}",
                }
            },
        ),
    )

    assert _step(answer, "action/1")["wait_for_trigger"][0]["variables"] == {
        "level": 60,
        "who": "{{ trigger.event }}",
    }
    seen = _step(answer, "action/2")["variables"]
    assert seen["level_now"].startswith("unknown: it reads level_now: it reads level")
    assert seen["is_there"] is True
    assert seen["who_there"].startswith("unknown: it reads who_there: it reads who")
    assert seen["never_there"] is False


def test_the_trigger_of_a_wait_is_not_handed_on() -> None:
    """Test a wait trigger's own trigger variable stays out of the run.

    Home Assistant puts it in wait.trigger, and hands on only the others.
    """
    assert waits.set_by_triggers(
        [{"trigger": "event", "variables": {"trigger": 1, "level": 60}}]
    ) == ["level"]


async def test_a_trigger_with_a_timeout_of_nothing_sets_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a wait for a trigger with a timeout of 0 leaves the variables alone."""
    answer = await dry_run(
        hass,
        automation(
            {"variables": {"level": 30}},
            {
                "wait_for_trigger": [
                    {
                        "trigger": "event",
                        "event_type": "boo",
                        "variables": {"level": 60},
                    }
                ],
                "timeout": 0,
            },
            {"variables": {"level_now": "{{ level }}"}},
        ),
    )

    assert _step(answer, "action/2")["variables"] == {"level_now": 30}

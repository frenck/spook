"""Tests that a dry run predicts the calls a real run makes.

The same automation, dry run first and then run for real by Home
Assistant, in a house where the actions only record they were called. The
calls the real run made must be the calls the dry run said it would make:
same order, same action, same data, same entities. This keeps the walk
honest as it learns more kinds of steps.

After that, the same for every automation and script written out anywhere in
these tests, as the editor is told it, and for some that nobody would write.
`script/dry_run_agreement.py` does the examples of the Home Assistant
documentation too, and many more of the last.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import importlib.util
from pathlib import Path
import sys
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, callback
from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import async_dry_run
import pytest

from .agreement import Did, async_compare, differences
from .programs import program

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Calls


def _written_in_tests() -> list[Any]:
    """Return every automation and script written out in these tests."""
    spec = importlib.util.spec_from_file_location(
        "dry_run_agreement",
        Path(__file__).parents[2] / "script" / "dry_run_agreement.py",
    )
    assert spec
    assert spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.written_in_tests()


_HALL: Final = {"entity_id": "light.hall"}
_LOUNGE: Final = {"entity_id": "light.lounge"}

# Each only uses steps the dry run walks, and none reads its trigger.
AUTOMATIONS: Final = {
    "choose": [
        {
            "choose": [
                {
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "switch.coffee",
                            "state": "on",
                        }
                    ],
                    "sequence": [{"action": "light.turn_off", "target": _LOUNGE}],
                },
                {
                    "conditions": [
                        {
                            "condition": "template",
                            "value_template": "{{ is_state('binary_sensor.door', 'on') }}",
                        }
                    ],
                    "sequence": [
                        {
                            "action": "light.turn_on",
                            "target": _HALL,
                            "data": {"brightness_pct": 60},
                        }
                    ],
                },
            ],
            "default": [
                {"action": "switch.turn_on", "target": {"entity_id": "switch.coffee"}}
            ],
        }
    ],
    "if_else": [
        {
            "if": [{"condition": "state", "entity_id": "light.lounge", "state": "off"}],
            "then": [{"action": "light.turn_on", "target": _LOUNGE}],
            "else": [
                {"action": "notify.phone", "data": {"message": "Already on"}},
                {"action": "light.toggle", "target": _HALL},
            ],
        }
    ],
    "variables_and_scopes": [
        {"variables": {"level": 30}},
        {
            "sequence": [
                {"variables": {"inner": "{{ level * 2 }}"}},
                {
                    "action": "light.turn_on",
                    "target": _HALL,
                    "data": {"brightness": "{{ inner }}"},
                },
            ]
        },
        {
            "action": "notify.phone",
            "data": {"message": "{{ inner | default('gone') }}"},
        },
    ],
    "stops_halfway": [
        {"action": "switch.turn_off", "target": {"entity_id": "switch.coffee"}},
        {"stop": "Enough"},
        {"action": "light.turn_off", "target": _LOUNGE},
    ],
    "condition_step_fails": [
        {"action": "notify.phone", "data": {"message": "Before"}},
        {"condition": "state", "entity_id": "switch.coffee", "state": "on"},
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "condition_in_a_nested_sequence": [
        {
            "sequence": [
                {"condition": "state", "entity_id": "switch.coffee", "state": "on"},
                {"action": "notify.phone", "data": {"message": "Inside"}},
            ]
        },
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "continue_on_error_around_a_nested_step": [
        {
            "sequence": [
                {
                    "action": "notify.phone",
                    "data": {"message": "{{ states('sensor.nothing') | float }}"},
                }
            ],
            "continue_on_error": True,
        },
        {"action": "notify.phone", "data": {"message": "After"}},
    ],
    "disabled_step": [
        {"action": "light.turn_on", "target": _LOUNGE, "enabled": False},
        {"action": "light.turn_off", "target": _HALL, "enabled": "{{ 1 == 1 }}"},
    ],
    # Waits that take no time: what they leave in `wait` is what core leaves.
    "waits_that_take_no_time": [
        {"delay": 0},
        {
            "wait_template": "{{ is_state('binary_sensor.door', 'on') }}",
            "timeout": 30,
        },
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {"wait_template": "{{ is_state('switch.coffee', 'on') }}", "timeout": 0},
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {
            "wait_for_trigger": [{"trigger": "event", "event_type": "never"}],
            "timeout": "{{ 0 }}",
        },
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
        {"action": "light.turn_on", "target": _HALL},
    ],
    # Core sets the new `wait` before it checks the template: this one reads
    # completed false, not the true of the wait before, and times out.
    "a_wait_template_that_reads_wait": [
        {"wait_template": "{{ is_state('binary_sensor.door', 'on') }}"},
        {"wait_template": "{{ wait.completed }}", "timeout": 0},
        {"action": "notify.phone", "data": {"message": "{{ wait }}"}},
    ],
    "an_unavailable_entity": [
        {
            "action": "light.turn_on",
            "target": {"entity_id": ["light.lounge", "light.porch"]},
            "data": {"brightness": 153},
        }
    ],
}


def _predicted(answer: dict[str, Any]) -> list[tuple[str, dict[str, Any], set[str]]]:
    """Return the calls the dry run says a run makes."""
    return [
        (step["call"], step.get("data", {}), set(step.get("entities", {})))
        for step in answer["steps"]
        if "call" in step
    ]


@pytest.mark.parametrize("name", sorted(AUTOMATIONS))
async def test_a_dry_run_predicts_the_real_run(
    hass: HomeAssistant, house: Calls, name: str
) -> None:
    """Test the calls a real run makes are the calls the dry run predicted."""
    config = {
        "id": name,
        "alias": name,
        "triggers": [{"trigger": "event", "event_type": "never"}],
        "actions": AUTOMATIONS[name],
    }
    made: list[tuple[str, dict[str, Any], set[str]]] = []

    @callback
    def _called(event: Event) -> None:
        if event.data["domain"] == "automation":
            return
        data = dict(event.data["service_data"])
        entity_ids = data.pop("entity_id", [])
        made.append(
            (
                f"{event.data['domain']}.{event.data['service']}",
                data,
                {entity_ids} if isinstance(entity_ids, str) else set(entity_ids),
            )
        )

    predicted = _predicted(await async_dry_run(hass, "automation", config))

    hass.bus.async_listen(EVENT_CALL_SERVICE, _called)
    assert await async_setup_component(hass, "automation", {"automation": [config]})
    await hass.services.async_call(
        "automation",
        "trigger",
        {"entity_id": f"automation.{name}", "skip_condition": False},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert made == predicted
    assert sum(len(recorded) for recorded in house.values()) == len(predicted)


@pytest.mark.parametrize(
    "written",
    [
        pytest.param(written, id=f"{written.kind}-{index}")
        for index, written in enumerate(_written_in_tests())
    ],
)
# Some wait for something that never comes, and are left waiting.
@pytest.mark.parametrize("expected_lingering_timers", [True])
@pytest.mark.parametrize("expected_lingering_tasks", [True])
async def test_what_the_editor_is_told_is_what_happens(
    hass: HomeAssistant, written: Any
) -> None:
    """Test nothing the walk says for sure turns out otherwise in a real run."""
    compared = await async_compare(hass, written.kind, written.config)

    assert not compared.wrong


@pytest.mark.parametrize(
    "written",
    [
        pytest.param(written, id=str(index))
        for index, written in enumerate(_written_in_tests())
        if written.kind == "automation"
    ],
)
@pytest.mark.parametrize("expected_lingering_timers", [True])
@pytest.mark.parametrize("expected_lingering_tasks", [True])
async def test_what_somebody_who_runs_it_is_told_is_what_happens(
    hass: HomeAssistant, written: Any
) -> None:
    """Test the same for a walk that knows no trigger started it."""
    compared = await async_compare(hass, written.kind, written.config, by_hand=True)

    assert not compared.wrong


@pytest.mark.parametrize("seed", range(40))
@pytest.mark.parametrize("expected_lingering_timers", [True])
@pytest.mark.parametrize("expected_lingering_tasks", [True])
async def test_what_nobody_would_write(hass: HomeAssistant, seed: int) -> None:
    """Test the same for loops and scripts in each other, where things go wrong."""
    compared = await async_compare(hass, *program(seed))

    assert not compared.wrong


def _told(**more: Any) -> dict[str, Any]:
    """Return what the editor is told of a run that turns on one light."""
    step = {
        "kind": "call_service",
        "path": "action/0",
        "call": "light.turn_on",
        "data": {"value": {"brightness": 100}},
        "entities": [{"entity_id": "light.hall", "is": "every_run"}],
    }
    return {
        "steps": [step],
        "end": {"how": "finished"},
        "unsure": [],
        "doors": [],
        "may_reach": [],
        "limits": [],
        **more,
    }


_DID: Final = Did("light.turn_on", {"brightness": 100}, frozenset({"light.hall"}))


@pytest.mark.parametrize(
    ("done", "ended", "wrong"),
    [
        ([_DID], "finished", None),
        ([], "finished", "never happened"),
        ([_DID], "error", "it ended as error"),
        ([_DID], "not_taken", "does not take it"),
        ([_DID, _DID], "finished", "it also did"),
        ([Did("light.turn_off", {})], "finished", "was light.turn_off"),
        (
            [Did(_DID.name, {"brightness": 1}, _DID.entity_ids)],
            "finished",
            "had {'brightness': 1}",
        ),
        ([Did(_DID.name, _DID.data)], "finished", "did not aim at"),
        (
            [_DID, Did("lock.unlock", {}, frozenset({"lock.front"}))],
            "finished",
            "reached lock.front, and nothing told so",
        ),
    ],
)
async def test_what_happens_otherwise_is_noticed(
    hass: HomeAssistant, done: list[Did], ended: str, wrong: str | None
) -> None:
    """Test the comparing itself: it finds each thing that can be wrong."""
    hass.states.async_set("lock.front", "locked")

    found = differences(hass, _told(), done, ended)

    if wrong is None:
        assert not found
    else:
        assert any(wrong in line for line in found)


async def test_a_walk_that_cannot_tell_promises_nothing_more(
    hass: HomeAssistant,
) -> None:
    """Test what comes after where the walk stopped, except for a door."""
    hass.states.async_set("lock.front", "locked")
    stopped = _told(end={"how": "cannot_tell", "at": "action/1"})
    unlocked = Did("lock.unlock", {}, frozenset({"lock.front"}))

    assert not differences(hass, stopped, [_DID, _DID], "error")
    assert differences(hass, stopped, [_DID, unlocked], "finished")
    stopped["may_reach"] = [{"action": "lock.unlock", "entity_id": "lock.front"}]
    assert not differences(hass, stopped, [_DID, unlocked], "finished")


def _says(message: str) -> Did:
    """Return a call that says this."""
    return Did("notify.says", {"message": message})


def _step(path: str, message: str) -> dict[str, Any]:
    """Return what the editor is told of a call that says this."""
    return {
        "kind": "call_service",
        "path": path,
        "call": "notify.says",
        "data": {"value": {"message": message}},
    }


@pytest.mark.parametrize(
    ("done", "wrong"),
    [
        # Whichever of the two is first, and in between.
        (["one", "two", "after", "last"], None),
        (["after", "last", "one", "two"], None),
        (["one", "after", "two", "last"], None),
        # But each does its own things in order, and all of them.
        (["two", "one", "after", "last"], "fits nowhere"),
        (["one", "two", "last", "after"], "fits nowhere"),
        (["one", "two", "after", "last", "more"], "fits nowhere"),
        (["one", "after", "last"], "happened"),
        (["one", "two", "after"], "happened"),
    ],
)
async def test_what_runs_beside_the_rest_comes_anywhere(
    hass: HomeAssistant, done: list[str], wrong: str | None
) -> None:
    """Test the comparing of a run with a script beside it that nobody waits for."""
    start = {
        "kind": "call_service",
        "path": "action/0",
        "call": "script.turn_on",
        "entities": [{"entity_id": "script.beside", "is": "every_run"}],
        "runs": [{"entity_id": "script.beside", "end": {"how": "finished"}}],
    }
    told = _told(
        steps=[
            start,
            _step("action/0/script.beside/sequence/0", "one"),
            _step("action/0/script.beside/sequence/1", "two"),
            _step("action/1", "after"),
            _step("action/2", "last"),
        ]
    )
    started = Did("script.turn_on", {}, frozenset({"script.beside"}))

    found = differences(hass, told, [started, *map(_says, done)], "finished")

    if wrong is None:
        assert not found
    else:
        assert any(wrong in line for line in found)

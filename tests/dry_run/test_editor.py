"""Tests for a dry run as the editor gets it: in facts, with what it looked at."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import datetime
import json
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.dry_run import editor
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run
from custom_components.spook.dry_run.why import WORDS, NotSaid, Why, facts_of

from .conftest import automation
from .questions import QUESTIONS
from .test_why_answers import async_fill_the_house

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

HALL: Final = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
# More steps than an answer holds.
TOO_MANY: Final = 600
BOO: Final = {"action": "notify.phone", "data": {"message": "Boo"}}


async def _ask(hass: HomeAssistant, config: dict[str, Any], **more: Any) -> Any:
    """Return the answer about an automation."""
    more.setdefault("kind", "automation")
    return await async_editor_dry_run(hass, Question(config=config, **more))


def _parts(answer: Any) -> Iterator[Any]:
    """Return every part of an answer."""
    yield answer
    if isinstance(answer, dict):
        for inner in answer.values():
            yield from _parts(inner)
    elif isinstance(answer, list):
        for inner in answer:
            yield from _parts(inner)


@pytest.mark.parametrize("name", sorted(QUESTIONS))
async def test_an_answer_holds_facts_and_no_sentences(
    hass: HomeAssistant, name: str
) -> None:
    """Test every reason the walk can give arrives as its code with its facts."""
    await async_fill_the_house(hass)

    question = deepcopy(QUESTIONS[name])
    question.pop("limit", None)
    answer = await async_editor_dry_run(hass, Question(**question))

    assert json.loads(json.dumps(answer)) == answer
    assert ("run" in answer) != ("problem" in answer)
    for part in _parts(answer):
        assert not isinstance(part, (Why, NotSaid))
        if isinstance(part, dict) and "code" in part:
            assert set(part["facts"]) == set(facts_of(part["code"]))
            assert part["code"] in WORDS


async def test_a_step_says_what_it_does(hass: HomeAssistant) -> None:
    """Test a call, with what it reaches and what is before and after."""
    answer = await _ask(hass, automation(HALL))

    run = answer["run"]
    assert run["steps"] == [
        {
            "kind": "call_service",
            "path": "action/0",
            "call": "light.turn_on",
            "entities": [
                {
                    "entity_id": "light.hall",
                    "is": "changes",
                    "changes": [{"what": "state", "from": "off", "to": "on"}],
                }
            ],
        }
    ]
    assert run["end"] == {"how": "finished"}
    assert run["changes"] == "something"
    assert answer["entities"]["light.hall"] == {"name": "hall", "state": "off"}
    assert answer["triggers"] == [
        {
            "index": 0,
            "path": "trigger/0",
            "platform": "state",
            "id": "door",
            "alias": None,
            "enabled": True,
            "watches": ["binary_sensor.door"],
        }
    ]


async def test_whether_it_changes_anything(hass: HomeAssistant) -> None:
    """Test surely something, surely nothing, and not known are three answers."""
    lounge = {**HALL, "target": {"entity_id": "light.lounge"}}
    unknown = {**HALL, "data": {"brightness": "{{ trigger.x }}"}}

    for step, changes in (
        (HALL, "something"),
        (lounge, "nothing"),
        (unknown, "unknown"),
    ):
        assert (await _ask(hass, automation(step)))["run"]["changes"] == changes

    # One that surely changes something does, whatever comes after.
    run = (await _ask(hass, automation(HALL, {"scene": "scene.x"})))["run"]
    assert run["changes"] == "something"


async def test_a_call_the_walk_stops_at(hass: HomeAssistant) -> None:
    """Test a call it does not get to know is not told as one with no data."""
    aimed = {"action": "light.turn_on", "target": {"entity_id": "{{ trigger.to }}"}}
    named = {"action": "light.{{ trigger.to }}", "data": {"brightness": 100}}

    answers = [await _ask(hass, automation(step)) for step in (aimed, named)]

    (step,) = answers[0]["run"]["steps"]
    end = answers[0]["run"]["end"]
    assert end["how"] == "cannot_tell"
    assert end["why"]["code"] == "target_unknown"
    assert step == {
        "kind": "call_service",
        "path": "action/0",
        "call": "light.turn_on",
        "data": {"value": None, "unknown": [{"at": [], "why": end["why"]}]},
    }
    # Not even which action it is.
    (step,) = answers[1]["run"]["steps"]
    assert "call" not in step
    assert step["data"]["unknown"][0]["why"]["code"] == "action_unknown"


async def test_what_is_only_set_can_go_wrong(hass: HomeAssistant) -> None:
    """Test a value that is not known makes the end unsure, and changes nothing."""
    reads = "{{ trigger.to_state.state }}"

    for step in (
        {"variables": {"to": reads}},
        {"set_conversation_response": reads},
    ):
        run = (await _ask(hass, automation(step)))["run"]
        assert run["end"] == {"how": "finished"}
        assert [because["code"] for because in run["unsure"]] == ["reads_unknown"]
        assert run["changes"] == "nothing"

    fires = {"event": "boo", "event_data": {"to": reads}}
    run = (await _ask(hass, automation(fires)))["run"]
    assert [because["code"] for because in run["unsure"]] == ["reads_unknown"]


async def test_one_that_is_not_there_yet_does_not_know_itself(
    hass: HomeAssistant,
) -> None:
    """Test `this` of a new one is not known, instead of nothing.

    Home Assistant gives it a state when it is saved. So a template that
    falls back when there is none would take the other branch for real.
    """
    ran_before = "{{ this.attributes.last_triggered | default(none) is not none }}"
    config = automation(BOO, conditions=[ran_before])

    new = await _ask(hass, config)
    assert new["run"]["end"]["how"] == "cannot_tell"
    assert "not_there_yet" in json.dumps(new["run"]["end"]["why"])

    hass.states.async_set("automation.boo", "on", {"last_triggered": None})
    there = await _ask(hass, config, entity_id="automation.boo")
    assert there["run"]["end"]["how"] == "condition_failed"

    # Home Assistant renders these when it sets up the triggers.
    variables = automation(BOO, trigger_variables={"me": "{{ this.entity_id }}"})
    end = (await _ask(hass, variables))["run"]["end"]
    assert (end["how"], end["at"]) == ("cannot_tell", "trigger_variables")


async def test_a_condition_step_is_told_like_any_condition(
    hass: HomeAssistant,
) -> None:
    """Test a condition between the steps has the shape of one at the top."""
    written = {
        "condition": "template",
        "value_template": "{{ is_state('light.hall', 'on') }}",
    }

    answer = await _ask(hass, automation(written, BOO))
    at_the_top = await _ask(hass, automation(BOO, conditions=[written]))

    (step,) = answer["run"]["steps"]
    (checked,) = at_the_top["run"]["conditions"]["checked"]
    assert step == {
        "kind": "condition",
        "path": "action/0",
        "checked": [{**checked, "path": "action/0"}],
    }
    assert checked["result"] is False
    assert answer["run"]["end"] == {"how": "condition_failed", "at": "action/0"}


async def test_conditions_say_what_they_saw(hass: HomeAssistant) -> None:
    """Test each condition, and those in it, with their path in a trace."""
    closed = {"condition": "state", "entity_id": "binary_sensor.door", "state": "off"}
    level = {
        "condition": "numeric_state",
        "entity_id": "input_number.level",
        "above": 50,
    }

    answer = await _ask(
        hass,
        automation(
            HALL, conditions=[{"condition": "or", "conditions": [closed, level]}]
        ),
    )

    (row,) = answer["run"]["conditions"]["checked"]
    assert answer["run"]["conditions"]["result"] is False
    assert [part["path"] for part in row["parts"]] == [
        "condition/0/conditions/0",
        "condition/0/conditions/1",
    ]
    assert row["parts"][0]["saw"] == {"value": {"state": "on", "wanted_state": "off"}}
    assert answer["run"]["end"] == {"how": "condition_failed", "at": "condition"}

    # Skipped, the run takes its steps.
    answer = await _ask(
        hass, automation(HALL, conditions=[closed]), skip_conditions=True
    )
    assert answer["run"]["conditions"] == {"skipped": True}
    assert len(answer["run"]["steps"]) == 1


async def test_what_it_looked_at(hass: HomeAssistant) -> None:
    """Test only what was really read, where, and what it really is."""
    answer = await _ask(
        hass,
        automation(
            {
                "variables": {
                    "x": "{{ states('switch.coffee') }}",
                    "y": "{{ state_attr('light.lounge', 'brightness') }}",
                }
            },
            conditions=[
                {
                    "condition": "or",
                    "conditions": [
                        {
                            "condition": "state",
                            "entity_id": "binary_sensor.door",
                            "state": "on",
                        },
                        {
                            "condition": "state",
                            "entity_id": "light.hall",
                            "state": "on",
                        },
                    ],
                },
                {"condition": "time", "after": "00:00:00"},
            ],
        ),
        assume={
            "switch.coffee": "on",
            "light.lounge": {"attributes": {"brightness": 10}},
            "light.porch": "on",
        },
    )

    looked_at = answer["run"]["looked_at"]
    # Not light.hall: the first of the two conditions held.
    assert looked_at[0] == {
        "step": "condition/0",
        "entity_id": "binary_sensor.door",
        "value": "on",
    }
    assert set(looked_at[1]) == {"step", "clock"}
    assert looked_at[2:] == [
        {
            "step": "action/0",
            "entity_id": "switch.coffee",
            "value": "on",
            "pretended": True,
            "now": "off",
        },
        {
            "step": "action/0",
            "entity_id": "light.lounge",
            "attribute": "brightness",
            "value": 10,
            "pretended": True,
            "now": 153,
        },
    ]
    assert answer["run"]["assumed"] == {
        "read": ["light.lounge", "switch.coffee"],
        "not_read": ["light.porch"],
    }
    # What an entity is, is what it really is.
    assert answer["entities"]["switch.coffee"]["state"] == "off"


async def test_another_time(hass: HomeAssistant) -> None:
    """Test the answer says which moment it is of, and which one was real."""
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    at = datetime(2026, 7, 1, 23, 0, tzinfo=dt_util.get_time_zone("Europe/Amsterdam"))

    answer = await _ask(
        hass,
        automation(HALL, conditions=[{"condition": "time", "after": "22:00:00"}]),
        at=at,
    )

    assert answer["at"] == "2026-07-01T23:00:00+02:00"
    assert answer["time_zone"] == "Europe/Amsterdam"
    (clock,) = [seen for seen in answer["run"]["looked_at"] if "clock" in seen]
    assert clock["clock"] == answer["at"]
    assert clock["now"] == answer["asked_at"]
    assert answer["run"]["conditions"]["result"] is True


async def test_whether_it_asks_for_the_trigger(hass: HomeAssistant) -> None:
    """Test only what the walk ran into asks for one."""
    reads = {"action": "notify.phone", "data": {"message": "{{ trigger.id }}"}}
    by_id = {"condition": "trigger", "id": "door"}
    closed = {"condition": "state", "entity_id": "binary_sensor.door", "state": "off"}

    assert not (await _ask(hass, automation(BOO)))["run"]["asks_for_trigger"]
    assert (await _ask(hass, automation(reads)))["run"]["asks_for_trigger"]
    assert (await _ask(hass, automation(BOO, conditions=[by_id])))["run"][
        "asks_for_trigger"
    ]
    # It never gets there.
    assert not (await _ask(hass, automation(reads, conditions=[closed])))["run"][
        "asks_for_trigger"
    ]

    answer = await _ask(hass, automation(reads), trigger={"index": 0})
    assert not answer["run"]["asks_for_trigger"]
    assert answer["run"]["trigger"]["data"]["value"]["id"] == "door"


async def test_a_run_by_hand_has_no_trigger(hass: HomeAssistant) -> None:
    """Test nothing triggered it, which is known, and not a trigger to ask for."""
    by_id = {"condition": "trigger", "id": "door"}
    says = {
        "action": "notify.phone",
        "data": {
            "message": "{{ trigger.id | default('nobody') }} {{ who is defined }}"
        },
    }
    config = automation(
        {"if": [by_id], "then": [HALL], "else": [says]},
        triggers=[
            {
                "trigger": "state",
                "entity_id": "binary_sensor.door",
                "id": "door",
                "variables": {"who": "door"},
            }
        ],
    )

    run = (await _ask(hass, config, trigger={"by_hand": True}))["run"]

    assert run["steps"][0]["if"] == "else"
    assert run["steps"][1]["data"] == {"value": {"message": "nobody False"}}
    assert run["end"] == {"how": "finished"}
    assert not run["asks_for_trigger"]
    assert "trigger" not in run


async def test_a_run_by_hand_that_needs_its_trigger(hass: HomeAssistant) -> None:
    """Test a template that reads what a trigger brings goes wrong by hand."""
    reads = {
        "action": "notify.phone",
        "data": {"message": "{{ trigger.to_state.state }}"},
    }

    run = (await _ask(hass, automation(reads), trigger={"by_hand": True}))["run"]

    assert run["end"]["how"] == "error"
    assert run["end"]["at"] == "action/0"


async def test_the_fields_of_a_script(hass: HomeAssistant) -> None:
    """Test which there are, which are required, and which were filled in."""
    script = {
        "fields": {
            "level": {"required": True, "selector": {"text": {"prefix": "x"}}},
            "room": {"name": "Room", "default": "Hall"},
        },
        "sequence": [BOO],
    }

    answer = await _ask(hass, script, kind="script", variables={"room": "Attic"})

    level, room = answer["fields"]
    assert (level["field"], level["required"], level["given"]) == ("level", True, False)
    assert level["selector"]["value"]["text"]["prefix"] == "x"
    assert (room["name"], room["required"], room["given"]) == ("Room", False, True)
    assert room["default"] == {"value": "Hall"}
    assert answer["run"]["notes"] == [
        {"code": "fields_not_given", "facts": {"names": ["level"]}}
    ]


@pytest.mark.parametrize(
    ("config", "path"),
    [
        (
            automation(HALL, {"action": "light.turn_on", "nope": 1}),
            ["actions", 1, "nope"],
        ),
        ({"actions": [HALL]}, ["triggers"]),
    ],
)
async def test_the_first_problem_and_where_it_is(
    hass: HomeAssistant, config: dict[str, Any], path: list[Any]
) -> None:
    """Test a draft that is not valid is not walked."""
    answer = await _ask(hass, config)

    assert "run" not in answer
    assert answer["problem"]["code"] == "invalid"
    assert answer["problem"]["path"] == path
    because = answer["problem"]["facts"]["because"]
    assert because["code"] == "home_assistant"


async def test_what_was_asked_is_not_there(hass: HomeAssistant) -> None:
    """Test a trigger that is gone and a value that is none say so."""
    answer = await _ask(hass, automation(HALL), trigger={"index": 3})
    assert answer["problem"] == {
        "code": "no_trigger_at",
        "facts": {"count": 1, "index": 3},
    }

    answer = await _ask(hass, automation(HALL), assume={"light.hall": True})
    assert answer["problem"]["code"] == "assume_no_state"


async def test_it_gives_up_in_time(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a walk that takes too long says so, and nothing half."""

    async def _forever(*_args: Any, **_kwargs: Any) -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(editor, "async_walk", _forever)
    monkeypatch.setattr(editor, "ANSWERS_WITHIN", 0)

    answer = await _ask(hass, automation(HALL))

    assert answer["problem"] == {"code": "too_slow", "facts": {}}
    assert "run" not in answer


async def test_a_large_answer_is_cut(hass: HomeAssistant) -> None:
    """Test the steps that do not fit are counted out, and the end is still told."""
    answer = await _ask(hass, automation(*[BOO] * TOO_MANY, {"stop": "Done"}))

    assert len(answer["run"]["steps"]) < TOO_MANY
    assert answer["run"]["limits"] == ["steps_cut"]
    assert answer["run"]["end"] == {
        "how": "stopped",
        "at": f"action/{TOO_MANY}",
        "stop": "Done",
    }


async def test_a_stop_of_its_own(hass: HomeAssistant) -> None:
    """Test what somebody wrote in a stop is told from a reason of Spook."""
    assert await async_setup_component(hass, "automation", {})
    hass.states.async_set("automation.itself", "on")
    itself = {
        "action": "automation.turn_off",
        "target": {"entity_id": "automation.itself"},
    }

    answer = await _ask(hass, automation(itself), entity_id="automation.itself")

    assert answer["run"]["end"] == {
        "how": "stopped",
        "at": "action/0",
        "why": {"code": "turns_itself_off", "facts": {}},
    }


async def test_a_device_is_asked_about_first(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test nothing is checked before somebody said it may be."""
    monkeypatch.setattr(hass.config, "skip_pip", False)
    checked: list[Any] = []

    async def _checked(*args: Any) -> dict[str, Any]:
        checked.append(args)
        return {"triggers": [], "actions": []}

    monkeypatch.setattr(editor, "async_validated", _checked)
    device = {"trigger": "device", "device_id": "abc", "domain": "hue", "type": "x"}
    config = {"triggers": [device], "actions": []}

    answer = await _ask(hass, config, saved=automation())
    assert not checked
    assert answer["problem"] == {
        "code": "devices_not_loaded",
        "facts": {"names": ["Philips Hue"]},
    }
    assert answer["not_loaded"] == [
        {
            "domain": "hue",
            "name": "Philips Hue",
            "steps": ["trigger/0"],
            "saved_steps": [],
        }
    ]

    # A yes to another integration is not one to this.
    answer = await _ask(hass, config, check_devices=frozenset({"zha"}))
    assert not checked
    assert [asked["domain"] for asked in answer["not_loaded"]] == ["hue"]

    answer = await _ask(hass, config, check_devices=frozenset({"hue"}))
    assert len(checked) == 1
    assert "problem" not in answer


@pytest.mark.parametrize("watches", [1, "light.hall", [{"light.hall": 1}], None])
async def test_data_that_is_called_watches(hass: HomeAssistant, watches: Any) -> None:
    """Test the data of somebody can have any name, and names no entity."""
    step = {"event": "meeting", "event_data": {"watches": watches}}

    answer = await _ask(hass, automation(step, variables={"watches": watches}))

    assert answer["run"]["steps"][0]["data"]["value"] == {"watches": watches}
    assert list(answer["entities"]) == ["binary_sensor.door"]

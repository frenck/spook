"""Tests that the VS Code extension knows what the home can tell it.

The extension words every reason itself, so it has the table of them too:
`vscode/src/editor/dry-run/facts.ts`. And it reads real answers in its own
tests, from `home-answers.json`. Both are held to the home here. After a change
of what a dry run answers, write that file anew:

    WRITE_HOME_ANSWERS=1 uv run pytest tests/dry_run/test_facts_extension.py
    npx prettier --write vscode/test/editor/dry-run/home-answers.json
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run.editor import Question, async_editor_dry_run
from custom_components.spook.dry_run.facts import reason
from custom_components.spook.dry_run.why import WORDS, facts_of, why

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

_VSCODE: Final = Path(__file__).parents[2] / "vscode"
_TABLE: Final = _VSCODE / "src/editor/dry-run/facts.ts"
_ANSWERS: Final = _VSCODE / "test/editor/dry-run/home-answers.json"

# The one that stands in for a reason the extension does not know.
_OF_THE_EXTENSION: Final = "not_told"

# An example of each fact.
_FACTS: Final[dict[str, Any]] = {
    "action": "light.turn_on",
    "asked": "kitchen light",
    "because": why("reads_unknown", name="trigger", because=why("no_trigger_given")),
    "count": 2,
    "depth": 10,
    "domain": "light",
    "entity_id": "light.hall",
    "event": "boo",
    "field": "brightness",
    "handed_to": "light.turn_on",
    "id": "door",
    "index": 1,
    "key": "timeout",
    "kind": "state",
    "max": 100.0,
    "message": "Broken",
    "min": 0.0,
    "mode": "single",
    "name": "level",
    "names": ["brightness", "room"],
    "rounds": 1000,
    "said": "extra keys not allowed",
    "state": "off",
    "step": "action/0",
    "tag": "laundry",
    "value": "eco",
}

# Noon where the tests are, and late that evening.
_NOW: Final = datetime(2026, 12, 20, 20, 0, tzinfo=UTC)
_LATE: Final = _NOW + timedelta(hours=11)

_DOOR: Final = "binary_sensor.door"
_BOO: Final = {"action": "notify.phone", "data": {"message": "Boo"}}
_TRIGGER: Final = {"trigger": "state", "entity_id": _DOOR, "to": "on", "id": "door"}
_IS_OPEN: Final = {"condition": "state", "entity_id": _DOOR, "state": "on"}

# One that meets every kind of step the walk takes.
_EVERYTHING: Final = {
    "alias": "Everything",
    "triggers": [_TRIGGER, {**_TRIGGER, "to": "off", "enabled": False}],
    "conditions": [
        {"or": [{**_IS_OPEN, "state": "off"}, _IS_OPEN, _IS_OPEN]},
        {"condition": "time", "after": "00:00:00"},
        "{{ state_attr('light.lounge', 'brightness') == 153 }}",
        {**_IS_OPEN, "enabled": False},
    ],
    "actions": [
        {
            "variables": {
                "level": "{{ states('input_number.level') | int }}",
                "who": "{{ trigger.to_state.context.user_id }}",
            }
        },
        {
            "action": "light.turn_on",
            "target": {"entity_id": ["light.lounge", "light.hall", "light.porch"]},
            "data": {"brightness": "{{ level }}"},
        },
        {**_BOO, "enabled": False},
        {
            "action": "notify.phone",
            "data": {"message": "{{ who }} is in", "title": "Door"},
        },
        {
            "choose": [
                {
                    "conditions": [{**_IS_OPEN, "state": "off"}],
                    "sequence": [_BOO],
                },
                {"conditions": [_IS_OPEN], "sequence": [_BOO]},
            ]
        },
        {"if": [{**_IS_OPEN, "state": "off"}], "then": [_BOO], "else": [_IS_OPEN]},
        {"action": "lock.unlock", "target": {"entity_id": "lock.front"}},
        {"set_conversation_response": "The level is {{ level }}"},
        {"event": "door_opened", "event_data": {"level": "{{ level }}"}},
        {"wait_template": "{{ is_state('switch.coffee', 'on') }}", "timeout": 60},
        {
            "wait_for_trigger": [{**_TRIGGER, "to": "off"}],
            "timeout": 60,
            "continue_on_timeout": True,
        },
        {"delay": {"minutes": 2}},
        {"action": "lock.lock", "target": {"entity_id": "{{ who }}"}},
        {"action": "cover.open_cover", "target": {"entity_id": "cover.garage"}},
    ],
}

_SCRIPTS: Final = {
    "dim": {
        "sequence": [
            {
                "action": "light.turn_on",
                "target": {"entity_id": "light.hall"},
                "data": {"brightness": "{{ level }}"},
            },
            {"variables": {"answer": {"level": "{{ level }}"}}},
            {"stop": "Dimmed", "response_variable": "answer"},
        ]
    },
    "busy": {"sequence": [{"wait_template": "{{ false }}"}]},
}

_QUESTIONS: Final[dict[str, Question]] = {
    "everything": Question(
        kind="automation",
        config=_EVERYTHING,
        saved={**_EVERYTHING, "actions": [_BOO, *_EVERYTHING["actions"][1:4]]},
        trigger={"index": 0},
        assume={_DOOR: "on", "input_number.level": "20", "sensor.gone": "1"},
    ),
    "at_another_time": Question(
        kind="automation",
        config={
            "triggers": [],
            "conditions": [{"condition": "time", "after": "22:00:00"}],
            "actions": [_BOO, {"stop": "Enough"}],
        },
        at=_LATE,
    ),
    "a_script": Question(
        kind="script",
        config={
            "fields": {
                "level": {"name": "Level", "required": True, "default": 20},
                "room": {"selector": {"text": {}}},
            },
            "sequence": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": "light.hall"},
                    "data": {"brightness": "{{ level }}"},
                },
                {"repeat": {"count": 2, "sequence": [_BOO]}},
            ],
        },
        variables={"room": "hall"},
    ),
    "loops_and_scripts": Question(
        kind="automation",
        config={
            "triggers": [],
            "actions": [
                {
                    "repeat": {
                        "for_each": [40, "{{ trigger.x }}"],
                        "sequence": [
                            {
                                "action": "script.dim",
                                "data": {"level": "{{ repeat.item }}"},
                                "response_variable": "dimmed",
                            },
                            {**_IS_OPEN, "state": "off"},
                        ],
                    }
                },
                {"repeat": {"until": ["{{ repeat.index > 1 }}"], "sequence": [_BOO]}},
                {
                    "action": "script.turn_on",
                    "target": {"entity_id": ["script.dim", "script.busy"]},
                    "data": {"variables": {"level": 10}},
                },
                {
                    "repeat": {
                        "while": ["{{ is_state('light.hall', 'on') }}"],
                        "sequence": [_BOO],
                    }
                },
                {"action": "lock.unlock", "target": {"entity_id": "lock.front"}},
            ],
        },
    ),
    "with_a_mistake": Question(
        kind="automation",
        config={"triggers": [], "actions": [{"action": "light.turn_on", "x": 1}]},
    ),
}


def _in_the_extension() -> dict[str, list[str]]:
    """Return every reason the extension knows, with the names of its facts."""
    source = _TABLE.read_text(encoding="utf-8")
    table = source.partition("const codes = {")[2].partition("} as const")[0]
    return {
        code: re.findall(r"(\w+):", facts)
        for code, facts in re.findall(r"(\w+): \{([^}]*)\}", table)
    }


def test_the_extension_knows_every_reason() -> None:
    """Test neither of them has a reason, or a fact, the other does not."""
    known = _in_the_extension()

    assert not known.pop(_OF_THE_EXTENSION)
    assert known == {code: facts_of(code) for code in WORDS}


async def _async_answers(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    """Return what the home answers to each of the questions."""
    for domain in ("cover", "lock"):
        assert await async_setup_component(hass, domain, {})
    assert await async_setup_component(hass, "script", {"script": _SCRIPTS})
    # One that runs, and waits for somebody to come in.
    await hass.services.async_call("script", "busy")
    hass.states.async_set("lock.front", "locked", {"friendly_name": "Front door"})
    hass.states.async_set("cover.garage", "closed", {"device_class": "garage"})

    answers = {
        name: await async_editor_dry_run(hass, question)
        for name, question in _QUESTIONS.items()
    }

    # A device of an integration that is not there: checking would install it.
    monkeypatch.setattr(hass.config, "skip_pip", False)
    device = {"trigger": "device", "device_id": "abc", "domain": "hue", "type": "x"}
    answers["asks_about_a_device"] = await async_editor_dry_run(
        hass, Question(kind="automation", config={"triggers": [device], "actions": []})
    )
    return answers


@pytest.mark.usefixtures("house")
async def test_the_extension_reads_what_the_home_answers(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the answers in the tests of the extension are those of the home."""
    freezer.move_to(_NOW)
    said = {
        "reasons": [
            reason(why(code, **{name: _FACTS[name] for name in facts_of(code)}))
            for code in WORDS
        ],
        "answers": await _async_answers(hass, monkeypatch),
    }

    if os.environ.get("WRITE_HOME_ANSWERS"):
        _ANSWERS.write_text(json.dumps(said, indent=2) + "\n", encoding="utf-8")
    assert json.loads(json.dumps(said)) == json.loads(
        _ANSWERS.read_text(encoding="utf-8")
    )

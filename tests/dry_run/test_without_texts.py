"""Tests for an answer about what is loaded, with none of its texts in it."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from custom_components.spook.dry_run.without_texts import without_texts

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _bare(hass: HomeAssistant, **run: Any) -> dict[str, Any]:
    """Return the walk of an answer without the texts in it."""
    whole = {
        "steps": [],
        "end": {"how": "finished"},
        "changes": "something",
        "unsure": [],
        "notes": [],
        "doors": [],
        "may_reach": [],
        "asks_for_trigger": False,
        "limits": [],
        **run,
    }
    answer = {"kind": "script", "fields": [], "run": whole}
    return without_texts(hass, answer)["run"]


def test_what_may_be_reached_keeps_its_door(hass: HomeAssistant) -> None:
    """Name what opens or unlocks, and not why Spook is unsure of it."""
    hass.states.async_set("lock.front", "locked")
    why = {"code": "data_unknown", "facts": {"because": "hunter2"}}
    reached = {"step": "sequence/0", "action": "lock.unlock", "why": why}

    run = _bare(
        hass,
        may_reach=[
            {**reached, "entity_id": "lock.front", "door": "lock"},
            {**reached, "action": None, "any": True},
        ],
        unsure=[why],
        end={"how": "stopped", "at": "sequence/1", "stop": "hunter2", "why": why},
    )

    assert run["may_reach"] == [
        {
            "step": "sequence/0",
            "action": "lock.unlock",
            "entity_id": "lock.front",
            "door": "lock",
        },
        {"step": "sequence/0", "any": True},
    ]
    assert run["end"] == {"how": "stopped", "at": "sequence/1"}
    assert "hunter2" not in json.dumps(run)


def test_a_script_and_a_loop_keep_when_things_happen(hass: HomeAssistant) -> None:
    """Keep the round and the script of a step, and none of what they say."""
    hass.states.async_set("script.leave", "off")
    hass.states.async_set("lock.front", "locked")
    why = {"code": "script_runs_already", "facts": {"mode": "hunter2"}}
    end = {"how": "stopped", "at": "sequence/0", "stop": "hunter2", "why": why}
    unlock = {
        "step": "sequence/0/repeat/sequence/0",
        "rounds": [2],
        "action": None,
        "entity_id": "lock.front",
        "door": "lock",
        "verdict": {"is": "unknown", "why": why},
    }

    run = _bare(
        hass,
        steps=[
            {
                "kind": "repeat",
                "path": "sequence/0",
                "repeat": "for_each",
                "times": 1,
                "walked": 1,
                "items": {"value": ["hunter2"]},
                "checked": [{"path": "hunter2"}],
            },
            {
                "kind": "call_service",
                "path": "sequence/0/repeat/sequence/0",
                "rounds": [1],
                "background": True,
                "ends": why,
                "runs": [
                    {
                        "entity_id": "script.leave",
                        "waits": True,
                        "end": {**end, "rounds": [1], "response": {"value": "hunter2"}},
                    },
                    {"entity_id": "script.leave", "not_started": why},
                    {"entity_id": "script.hunter2", "end": {**end, "error": why}},
                ],
            },
        ],
        doors=[unlock],
    )

    assert run["steps"] == [
        {"kind": "repeat", "path": "sequence/0"},
        {
            "kind": "call_service",
            "path": "sequence/0/repeat/sequence/0",
            "rounds": [1],
            "background": True,
            "runs": [
                {
                    "entity_id": "script.leave",
                    "waits": True,
                    "end": {"how": "stopped", "at": "sequence/0"},
                },
                {
                    "entity_id": "script.leave",
                    "not_started": {"code": "script_runs_already", "facts": {}},
                },
                {
                    "entity_id": "missing.entity_1",
                    "end": {"how": "stopped", "at": "sequence/0"},
                },
            ],
        },
    ]
    assert run["doors"][0]["rounds"] == [2]
    assert "hunter2" not in json.dumps(run)


def test_an_action_the_home_does_not_have_is_no_name(hass: HomeAssistant) -> None:
    """Keep a step whose action can be any text, without that text."""
    run = _bare(
        hass,
        steps=[
            {"kind": "call_service", "path": "sequence/0", "call": "hunter.two"},
            {"kind": "event", "path": "sequence/1", "event": "hunter_two"},
            {"kind": "delay", "path": "sequence/2", "delay": 5, "waits": True},
        ],
    )

    assert run["steps"] == [
        {"kind": "call_service", "path": "sequence/0"},
        {"kind": "event", "path": "sequence/1"},
        {"kind": "delay", "path": "sequence/2", "delay": 5, "waits": True},
    ]

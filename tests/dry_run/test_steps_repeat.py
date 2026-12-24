"""Tests for loops: every round a run surely takes, and where that ends."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final

import pytest

from custom_components.spook.dry_run import walk as walking
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

GUEST: Final = "input_boolean.guest"
TOGGLE: Final = {"action": "input_boolean.toggle", "target": {"entity_id": GUEST}}
AFTER: Final = {"action": "notify.phone", "data": {"message": "After"}}
# A loop somebody wrote by mistake, and more steps than anybody reads.
FAR_TOO_OFTEN: Final = 5000
STEPS_OF_AN_AGENT: Final = 200


def _say(message: Any) -> dict[str, Any]:
    """Return a step that says something."""
    return {"action": "notify.phone", "data": {"message": message}}


def _repeat(*steps: Any, **how: Any) -> dict[str, Any]:
    """Return a loop."""
    return {"repeat": {**how, "sequence": [*steps]}}


async def _run(hass: HomeAssistant, *steps: Any) -> dict[str, Any]:
    """Return the walk of these steps."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps))
    )
    return answer["run"]


def _said(run: dict[str, Any]) -> list[Any]:
    """Return what is said, one message after the other."""
    return [step["data"]["value"]["message"] for step in run["steps"] if "data" in step]


@pytest.mark.parametrize(
    ("how", "said"),
    [
        (
            {"count": 2},
            [
                {"first": True, "index": 1, "last": False},
                {"first": False, "index": 2, "last": True},
            ],
        ),
        ({"count": "{{ 1 + 0 }}"}, [{"first": True, "index": 1, "last": True}]),
        ({"count": 0}, []),
        (
            {"for_each": ["{{ 'a' ~ 'b' }}", {"b": 1}]},
            [
                {"first": True, "index": 1, "last": False, "item": "ab"},
                {"first": False, "index": 2, "last": True, "item": {"b": 1}},
            ],
        ),
        # Home Assistant leaves out an item that is nothing.
        ({"for_each": "{{ [none] }}"}, [{"first": True, "index": 1, "last": True}]),
        # Neither of these knows which round is the last.
        ({"while": ["{{ repeat.index < 2 }}"]}, [{"first": True, "index": 1}]),
        ({"until": ["{{ repeat.first }}"]}, [{"first": True, "index": 1}]),
        # A condition that goes wrong ends the loop, both ways.
        ({"while": ["{{ nowhere.near }}"]}, []),
        ({"until": ["{{ nowhere.near }}"]}, [{"first": True, "index": 1}]),
    ],
)
async def test_each_round_has_its_own_repeat(
    hass: HomeAssistant, how: dict[str, Any], said: list[Any]
) -> None:
    """Test what `repeat` holds in every round, and that it is gone after."""
    run = await _run(
        hass, _repeat(_say("{{ repeat }}"), **how), _say("{{ repeat is defined }}")
    )

    assert _said(run) == [*said, False]
    assert run["end"] == {"how": "finished"}

    loop, *rounds, _after = run["steps"]
    assert (loop["repeat"], loop["times"]) == (next(iter(how)), len(said))
    assert [step["rounds"] for step in rounds] == [
        [number] for number in range(1, len(said) + 1)
    ]


async def test_a_loop_in_a_loop(hass: HomeAssistant) -> None:
    """Test a step says the round of each loop it is in."""
    inner = _repeat(_say("{{ repeat.index }}"), count=2)

    run = await _run(hass, _repeat(inner, count=2))

    assert [step["rounds"] for step in run["steps"] if "data" in step] == [
        [1, 1],
        [1, 2],
        [2, 1],
        [2, 2],
    ]


async def test_a_condition_ends_only_its_round(hass: HomeAssistant) -> None:
    """Test the next round comes, and what is after the loop too."""
    odd = {"condition": "template", "value_template": "{{ repeat.index != 2 }}"}

    run = await _run(hass, _repeat(odd, _say("{{ repeat.index }}"), count=3), AFTER)

    assert _said(run) == [1, 3, "After"]
    ended = [step for step in run["steps"] if "ends" in step]
    assert [(step["rounds"], step["ends"]["code"]) for step in ended] == [
        ([2], "ends_this_round")
    ]


async def test_an_item_that_is_not_known(hass: HomeAssistant) -> None:
    """Test how often it goes round is known all the same."""
    run = await _run(
        hass, _repeat(_say("{{ repeat.item }}"), for_each=["a", "{{ trigger.x }}"])
    )

    assert run["end"] == {"how": "finished"}
    first, second = (step["data"] for step in run["steps"][1:])
    assert first == {"value": {"message": "a"}}
    assert second["unknown"][0]["why"]["facts"]["name"] == "repeat.item"


@pytest.mark.parametrize(
    ("how", "because"),
    [
        ({"count": "{{ trigger.x }}"}, "reads_unknown"),
        ({"for_each": "{{ trigger.x }}"}, "reads_unknown"),
        ({"count": "{{ [1, 2] | random }}"}, "drawn"),
    ],
)
async def test_a_number_of_rounds_nobody_knows(
    hass: HomeAssistant, how: dict[str, Any], because: str
) -> None:
    """Test it stops there, rather than taking one or none."""
    run = await _run(hass, _repeat(AFTER, **how), AFTER)

    assert run["end"]["at"] == "action/0"
    assert run["end"]["why"]["code"] == "rounds_unknown"
    assert run["end"]["why"]["facts"]["because"]["code"] == because
    assert [(step["times"], step["walked"]) for step in run["steps"]] == [(None, 0)]


@pytest.mark.parametrize("kind", ["while", "until"])
async def test_a_loop_that_turns_on_what_it_changes(
    hass: HomeAssistant, kind: str
) -> None:
    """Test a condition on what the loop itself changed is not guessed."""
    off = {"condition": "state", "entity_id": GUEST, "state": "off"}

    run = await _run(hass, _repeat(TOGGLE, **{kind: [off]}))

    loop, toggled = run["steps"]
    assert toggled["rounds"] == [1]
    assert (loop["times"], loop["walked"]) == (None, 1)
    assert loop["checked"][0]["path"] == f"action/0/repeat/{kind}/0"
    assert loop["checked"][0]["result"] is None

    # At the loop itself, not in one of its rounds.
    assert (run["end"]["at"], "rounds" in run["end"]) == ("action/0", False)
    why = run["end"]["why"]
    assert (why["code"], why["facts"]["entity_id"]) == ("reads_changed", GUEST)
    assert why["facts"]["because"]["facts"]["step"] == "action/0/repeat/sequence/0"


@pytest.mark.parametrize(
    ("how", "code"),
    [
        ({"count": "{{ 'often' }}"}, "count_no_number"),
        ({"count": "{{ [1] }}"}, "count_no_number"),
        ({"count": "{{ nowhere.near }}"}, "home_assistant"),
        ({"for_each": "{{ 3 }}"}, "items_no_list"),
        ({"for_each": ["{{ nowhere.near }}"]}, "home_assistant"),
    ],
)
async def test_a_loop_that_goes_wrong(
    hass: HomeAssistant, how: dict[str, Any], code: str
) -> None:
    """Test the run ends there, also when errors may pass."""
    run = await _run(hass, {**_repeat(AFTER, **how), "continue_on_error": True}, AFTER)

    assert (run["end"]["how"], run["end"]["at"]) == ("error", "action/0")
    assert run["end"]["error"]["code"] == code


async def test_which_round_it_ends_in(hass: HomeAssistant) -> None:
    """Test the end says so: the path alone is that of every round."""
    third = {"condition": "template", "value_template": "{{ repeat.index == 3 }}"}
    stop = {"if": [third], "then": [{"stop": "Enough"}]}

    run = await _run(hass, _repeat(stop, count=9))

    assert (run["end"]["how"], run["end"]["rounds"]) == ("stopped", [3])


async def test_a_loop_goes_on_for_so_long(hass: HomeAssistant) -> None:
    """Test it stops after a number of steps, and says how far it got.

    Meanwhile, everything else in Home Assistant gets its turn.
    """
    turns = 0

    async def _others() -> None:
        """Count how often something else gets its turn."""
        nonlocal turns
        while True:
            turns += 1
            await asyncio.sleep(0)

    others = asyncio.create_task(_others())
    run = await _run(hass, _repeat(AFTER, count=FAR_TOO_OFTEN))
    others.cancel()

    walked = run["steps"][0]["walked"]
    assert run["steps"][0]["times"] == FAR_TOO_OFTEN
    assert walked == walking.MOST_STEPS / 2
    assert run["end"]["why"] == {"code": "too_many_rounds", "facts": {"rounds": walked}}
    assert turns >= walking.MOST_STEPS


async def test_rounds_that_do_nothing_come_to_an_end(hass: HomeAssistant) -> None:
    """Test a loop that never ends, with nothing in it."""
    run = await _run(hass, _repeat(**{"while": ["{{ true }}"]}))

    assert run["end"]["why"]["code"] == "too_many_rounds"
    assert run["steps"][0]["walked"] == walking.MOST_STEPS


async def test_a_loop_that_is_slow(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test it also stops once it took too long."""
    monkeypatch.setattr(walking, "_FOLLOWS_FOR", -1)

    run = await _run(hass, _repeat(AFTER, count=2))

    assert run["end"]["why"] == {"code": "too_many_rounds", "facts": {"rounds": 0}}


async def test_steps_outside_of_a_loop_do_not_count(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test whatever somebody wrote out is walked, however long."""
    monkeypatch.setattr(walking, "MOST_STEPS", 3)

    run = await _run(hass, *[AFTER] * 9, _repeat(AFTER, count=1))

    assert run["end"] == {"how": "finished"}


async def test_an_agent_reads_no_thousand_steps(hass: HomeAssistant) -> None:
    """Test a long loop is cut for an agent, and says by how much."""
    answer = await dry_run(hass, automation(_repeat(AFTER, count=FAR_TOO_OFTEN)))

    assert len(answer["steps"]) == STEPS_OF_AN_AGENT
    assert answer["steps_left_out"] == walking.MOST_STEPS / 2 + 1 - STEPS_OF_AN_AGENT
    assert answer["why"] == (
        "it repeats too often to follow to the end: Spook stopped after 500 rounds"
    )

    written = await dry_run(hass, automation(*[AFTER] * (STEPS_OF_AN_AGENT + 1)))
    assert len(written["steps"]) == STEPS_OF_AN_AGENT + 1
    assert "steps_left_out" not in written


async def test_a_wait_that_goes_wrong_in_an_option(hass: HomeAssistant) -> None:
    """Test a choose takes that for its condition, and tries the next option."""
    broken = {"wait_template": "{{ nowhere.near }}"}
    holds = {"condition": "template", "value_template": "{{ true }}"}
    choose = {
        "choose": [{"conditions": [holds], "sequence": [broken, _say("Never")]}],
        "default": [_say("Default")],
    }

    run = await _run(hass, choose, AFTER)

    assert _said(run) == ["Default", "After"]
    chosen, failed, *_others = run["steps"]
    assert chosen["choose"] == "default"
    assert failed["error"]["code"] == "home_assistant"
    assert failed["continues"] is True

    # Anywhere else, it ends the run.
    run = await _run(hass, {"sequence": [broken]}, AFTER)
    assert (run["end"]["how"], run["end"]["at"]) == ("error", "action/0/sequence/0")

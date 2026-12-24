"""Tests for what a run opens in loops and in the scripts it calls, or may."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_mock_service

from custom_components.spook.dry_run import walk as walking
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

UNLOCK: Final = {"action": "lock.unlock", "target": {"entity_id": "lock.front"}}
OPEN: Final = {"action": "cover.open_cover", "target": {"entity_id": "cover.garage"}}
CALL: Final = {"action": "script.leave"}
START: Final = {"action": "script.turn_on", "target": {"entity_id": "script.leave"}}
# Spook cannot tell what comes after either of these.
UNKNOWN: Final = {"condition": "template", "value_template": "{{ trigger.x }}"}
STOPS: Final = {"parallel": [UNKNOWN]}

LOCK: Final = "lock.front"
GARAGE: Final = "cover.garage"
INSIDE: Final = "action/0/script.leave/sequence"


@pytest.fixture(autouse=True)
def _what_opens(hass: HomeAssistant) -> None:
    """Add a lock and a garage door."""
    hass.states.async_set(LOCK, "locked")
    hass.states.async_set(GARAGE, "closed", {"device_class": "garage"})
    async_mock_service(hass, "lock", "unlock")
    async_mock_service(hass, "cover", "open_cover")


async def _run(hass: HomeAssistant, leave: list[Any], *steps: Any) -> dict[str, Any]:
    """Return the walk of these steps, with a script to call."""
    assert await async_setup_component(
        hass, "script", {"script": {"leave": {"sequence": leave}}}
    )
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps))
    )
    return answer["run"]


def _names(found: list[dict[str, Any]]) -> list[tuple[str, str]]:
    """Return what was found, and where."""
    return [(each["step"], each.get("entity_id", "any")) for each in found]


@pytest.mark.parametrize("call", [CALL, START])
async def test_what_a_script_opens(hass: HomeAssistant, call: dict[str, Any]) -> None:
    """Test a lock in a script is one the run reaches, waited for or not."""
    run = await _run(hass, [UNLOCK], call, OPEN)

    assert _names(run["doors"]) == [(f"{INSIDE}/0", LOCK), ("action/1", GARAGE)]
    assert run["may_reach"] == []


async def test_what_a_loop_opens(hass: HomeAssistant) -> None:
    """Test one that every round opens is told once."""
    run = await _run(hass, [], {"repeat": {"count": 3, "sequence": [UNLOCK]}})

    assert _names(run["doors"]) == [("action/0/repeat/sequence/0", LOCK)]


async def test_a_round_that_does_something_else(hass: HomeAssistant) -> None:
    """Test a lock that another round locks is told for both, with the round."""
    async_mock_service(hass, "lock", "lock")
    turns = {
        **UNLOCK,
        "action": "lock.{{ 'unlock' if repeat.index in [2, 4] else 'lock' }}",
    }
    run = await _run(hass, [], {"repeat": {"count": 4, "sequence": [turns]}})

    assert [(found["action"], found["rounds"]) for found in run["doors"]] == [
        ("lock.lock", [1]),
        ("lock.unlock", [2]),
    ]


@pytest.mark.parametrize("call", [CALL, START])
async def test_what_a_script_may_still_open(
    hass: HomeAssistant, call: dict[str, Any]
) -> None:
    """Test what comes after where Spook cannot tell, in there and after it."""
    run = await _run(hass, [STOPS, UNLOCK], call, OPEN)

    assert (f"{INSIDE}/1", LOCK) in _names(run["may_reach"])
    told = _names([*run["doors"], *run["may_reach"]])
    assert ("action/1", GARAGE) in told


@pytest.mark.parametrize(
    "steps",
    [
        # It stops before the script.
        [STOPS, CALL],
        [STOPS, START],
        # Or at the call: what it is given is not known.
        [{**CALL, "data": "{{ trigger.x }}"}],
        [{**START, "data": {"variables": "{{ trigger.x }}"}}],
        [{**START, "target": {"entity_id": "{{ trigger.x }}"}}],
        [{"action": "{{ trigger.x }}"}],
        # Or in a branch of a loop that another round may take.
        [
            {
                "repeat": {
                    "count": 2,
                    "sequence": [
                        {
                            "if": ["{{ repeat.index == 2 }}"],
                            "then": [CALL],
                            "else": [STOPS],
                        }
                    ],
                }
            }
        ],
    ],
)
async def test_a_script_the_walk_never_got_into(
    hass: HomeAssistant, steps: list[Any]
) -> None:
    """Test it may open anything, for all Spook looked at."""
    run = await _run(hass, [UNLOCK], *steps)

    assert "any" in [name for _step, name in _names(run["may_reach"])]


async def test_a_script_that_goes_round(hass: HomeAssistant) -> None:
    """Test one that starts itself may open what it has, and more."""
    run = await _run(hass, [UNLOCK, START], CALL)

    assert _names(run["doors"]) == [(f"{INSIDE}/0", LOCK)]
    assert (f"{INSIDE}/1", "any") in _names(run["may_reach"])


async def test_a_loop_that_may_come_round_again(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a branch no round took so far may be taken by a later one."""
    late = {"if": ["{{ repeat.index > 5 }}"], "then": [UNLOCK]}
    loop = {"repeat": {"count": 9, "sequence": [late]}}
    inside = "action/0/repeat/sequence/0/then/0"

    # Where a condition is not known, after the branch.
    stops = {"repeat": {"count": 9, "sequence": [late, UNKNOWN]}}
    run = await _run(hass, [], stops, OPEN)
    assert _names(run["may_reach"]) == [(inside, LOCK), ("action/1", GARAGE)]

    # And where there are too many rounds to follow.
    monkeypatch.setattr(walking, "MOST_STEPS", 4)
    run = await _run(hass, [], loop, OPEN)
    assert run["end"]["why"]["code"] == "too_many_rounds"
    assert _names(run["may_reach"]) == [(inside, LOCK), ("action/1", GARAGE)]


async def test_a_loop_in_a_script(hass: HomeAssistant) -> None:
    """Test the same of a loop around the call, and of one inside the script."""
    late = {"if": ["{{ later }}"], "then": [UNLOCK]}
    call = {**CALL, "data": {"later": "{{ repeat.index > 5 }}"}}
    loop = {"repeat": {"count": 9, "sequence": [call, STOPS]}}

    run = await _run(hass, [late], loop)

    path = "action/0/repeat/sequence/0/script.leave/sequence/0/then/0"
    assert _names(run["may_reach"]) == [(path, LOCK)]


async def test_a_branch_a_script_did_not_take(hass: HomeAssistant) -> None:
    """Test that one is done, and opens nothing."""
    never = {"if": ["{{ false }}"], "then": [UNLOCK]}

    run = await _run(hass, [never], CALL, STOPS)

    assert run["may_reach"] == []

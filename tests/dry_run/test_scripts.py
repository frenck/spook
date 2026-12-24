"""Tests for the scripts a run calls, and the ones it starts beside itself."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import DryRunError, scripts, walk as walking
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run
from custom_components.spook.dry_run.why import why

from .conftest import automation, dry_run

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

GUEST: Final = "input_boolean.guest"
GUEST_ON: Final = {"action": "input_boolean.turn_on", "target": {"entity_id": GUEST}}
IS_GUEST: Final = {"condition": "state", "entity_id": GUEST, "state": "off"}
WAITS: Final = {"wait_template": "{{ is_state('switch.coffee', 'on') }}"}
BROKEN: Final = "{{ nowhere.near }}"


def _say(message: Any) -> dict[str, Any]:
    """Return a step that says something."""
    return {"action": "notify.phone", "data": {"message": message}}


AFTER: Final = _say("After")


def _start(*names: str, **variables: Any) -> dict[str, Any]:
    """Return a step that starts scripts without waiting for them."""
    return {
        "action": "script.turn_on",
        "target": {"entity_id": [f"script.{name}" for name in names]},
        **({"data": {"variables": variables}} if variables else {}),
    }


async def _have(hass: HomeAssistant, **written: Any) -> None:
    """Give the house scripts: their steps, or all of it."""
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                name: script if isinstance(script, dict) else {"sequence": script}
                for name, script in written.items()
            }
        },
    )


async def _run(hass: HomeAssistant, *steps: Any) -> dict[str, Any]:
    """Return the walk of these steps."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=automation(*steps))
    )
    return answer["run"]


def _said(run: dict[str, Any]) -> list[Any]:
    """Return what is said in order, None for what is not known."""
    return [
        (step["data"]["value"] or {}).get("message")
        for step in run["steps"]
        if step.get("call") == "notify.phone"
    ]


def _came_of(run: dict[str, Any], index: int = 0) -> dict[str, Any]:
    """Return what came of the script the step at this place calls."""
    (script,) = run["steps"][index]["runs"]
    return script


async def test_a_script_gets_its_fields_and_gives_its_response(
    hass: HomeAssistant,
) -> None:
    """Test it knows what it is given and nothing else, and answers."""
    await _have(
        hass,
        wake={
            "variables": {"level": 1, "own": "{{ level + 1 }}"},
            "sequence": [
                _say("{{ [level, own, mine is defined, this.entity_id] }}"),
                {"variables": {"answer": {"level": "{{ level }}"}}},
                {"stop": "Done", "response_variable": "answer"},
                _say("Never"),
            ],
        },
    )

    run = await _run(
        hass,
        {"variables": {"mine": 3}},
        {
            "action": "script.wake",
            "data": {"level": "{{ mine * 2 }}"},
            "response_variable": "woken",
        },
        _say("{{ woken.level }}"),
        _say("{{ own is defined }}"),
    )

    # Its own variables never take the place of what it is called with.
    assert _said(run) == [[6, 7, False, "script.wake"], 6, False]
    assert run["end"] == {"how": "finished"}
    assert _came_of(run, 1) == {
        "entity_id": "script.wake",
        "end": {
            "how": "stopped",
            "at": "action/1/script.wake/sequence/2",
            "stop": "Done",
            "response": {"value": {"level": 6}},
        },
    }
    assert [step["path"] for step in run["steps"]][1:4] == [
        "action/1",
        "action/1/script.wake/sequence/0",
        "action/1/script.wake/sequence/1",
    ]


async def test_what_an_agent_is_told_of_a_script(hass: HomeAssistant) -> None:
    """Test it is all there in words, also where Spook cannot tell on."""
    await _have(hass, wake=[GUEST_ON, IS_GUEST])

    answer = await dry_run(hass, automation({"action": "script.wake"}, AFTER))

    cannot_tell = {
        "at": "action/0/script.wake/sequence/1",
        "why": (
            "it reads input_boolean.guest, which action/0/script.wake/sequence/0 "
            "changes"
        ),
    }
    assert answer["ends"] == "cannot_tell"
    assert cannot_tell.items() <= answer.items()
    assert answer["steps"][0] == {
        "path": "action/0",
        "call": "script.wake",
        "runs": [{"entity_id": "script.wake", "ends": "cannot_tell", **cannot_tell}],
    }


@pytest.mark.parametrize(
    "last",
    [
        {"stop": "Enough"},
        {"variables": {"x": 1}},
        {"stop": "No", "error": True},
        {"stop": "Hm", "response_variable": "not_set"},
        {"condition": "template", "value_template": "{{ false }}"},
        {"delay": "{{ 'long' }}"},
        {"repeat": {"count": "{{ 'x' }}", "sequence": [AFTER]}},
    ],
)
async def test_a_script_that_ends_early_ends_only_itself(
    hass: HomeAssistant, last: dict[str, Any]
) -> None:
    """Test whoever called it goes on, with a response that is empty."""
    await _have(hass, wake=[last])

    run = await _run(
        hass,
        {"action": "script.wake", "response_variable": "woken"},
        _say("{{ woken }}"),
    )

    assert run["end"] == {"how": "finished"}
    assert _said(run) == [{}]


@pytest.mark.parametrize(
    ("last", "passes"),
    [
        ({"action": "nobody.home"}, False),
        ({"variables": {"x": BROKEN}}, False),
        ({"wait_template": BROKEN}, False),
        # Home Assistant lets the data of a call go wrong, and also a mistake
        # it does not expect.
        (_say(BROKEN), True),
        ({"repeat": {"count": "{{ [1] }}", "sequence": [AFTER]}}, True),
    ],
)
async def test_what_goes_wrong_in_a_script_goes_wrong_for_the_caller(
    hass: HomeAssistant, last: dict[str, Any], *, passes: bool
) -> None:
    """Test the run ends at the step that calls it."""
    await _have(hass, wake=[last])

    run = await _run(hass, {"action": "script.wake"}, AFTER)
    assert (run["end"]["how"], run["end"]["at"]) == ("error", "action/0")
    assert _came_of(run)["end"]["at"] == "action/0/script.wake/sequence/0"

    run = await _run(hass, {"action": "script.wake", "continue_on_error": True}, AFTER)
    assert run["end"]["how"] == ("finished" if passes else "error")
    # Said at the call, and not as a step of its own.
    assert len([step for step in run["steps"] if step["path"] == "action/0"]) == 1
    assert run["steps"][0].get("continues", False) is passes


async def test_a_field_that_is_not_known(hass: HomeAssistant) -> None:
    """Test the script runs without knowing it, and says so where it reads it."""
    await _have(hass, wake=[_say("{{ level }}"), _say("{{ room }}")])

    run = await _run(
        hass,
        {"action": "script.wake", "data": {"level": "{{ trigger.x }}", "room": 1}},
    )

    assert _said(run) == [None, 1]
    assert run["steps"][0]["data"]["value"] == {"level": None, "room": 1}


@pytest.mark.parametrize(
    "step",
    [
        {"action": "script.wake", "data": "{{ trigger.x }}"},
        {
            "action": "script.turn_on",
            "target": {"entity_id": "script.wake"},
            "data": {"variables": "{{ trigger.x }}"},
        },
    ],
)
async def test_fields_nobody_knows_the_names_of(
    hass: HomeAssistant, step: dict[str, Any]
) -> None:
    """Test it does not walk a script as if it was given nothing."""
    await _have(hass, wake=[_say("{{ level | default('none') }}")])

    run = await _run(hass, step)

    assert _said(run) == []
    codes = [run["end"].get("why", {}).get("code")]
    codes += [reason["code"] for reason in run["unsure"]]
    assert "script_fields_unknown" in codes


async def test_a_script_by_another_name(hass: HomeAssistant) -> None:
    """Test the action has the key of the script, and the path its entity."""
    er.async_get(hass).async_get_or_create(
        "script", "script", "wake", suggested_object_id="good_morning"
    )
    await _have(hass, wake=[AFTER])

    run = await _run(hass, {"action": "script.wake"})

    assert _came_of(run)["entity_id"] == "script.good_morning"
    assert run["steps"][1]["path"] == "action/0/script.good_morning/sequence/0"


# Going round, and going on.


@pytest.mark.parametrize(
    ("written", "at"),
    [
        (
            {"wake": [{"action": "script.wake"}]},
            "action/0/script.wake/sequence/0",
        ),
        (
            {"wake": [{"action": "script.b"}], "b": [_start("wake")]},
            "action/0/script.wake/sequence/0/script.b/sequence/0",
        ),
    ],
)
async def test_a_script_that_calls_itself(
    hass: HomeAssistant, written: dict[str, Any], at: str
) -> None:
    """Test it stops there, directly and through another one."""
    await _have(hass, **written)

    run = await _run(hass, {"action": "script.wake"}, AFTER)

    reasons = [run["end"].get("why"), *run["unsure"]]
    calls_itself = {
        "code": "script_calls_itself",
        "facts": {"entity_id": "script.wake"},
    }
    assert calls_itself in reasons
    assert run["steps"][-1]["path"] in {at, "action/1"}


async def test_a_script_that_is_walked_and_calls_itself(hass: HomeAssistant) -> None:
    """Test the one that is walked counts too, when Home Assistant has it."""
    steps = [{"action": "script.wake"}]
    await _have(hass, wake=steps)

    answer = await dry_run(hass, {"sequence": steps}, "script", entity_id="script.wake")

    assert answer["at"] == "sequence/0"
    assert answer["why"].startswith("script.wake is what runs here already")


async def test_scripts_that_go_too_deep(hass: HomeAssistant) -> None:
    """Test eleven that call each other, one after the other."""
    chain = {f"s{number}": [{"action": f"script.s{number + 1}"}] for number in range(9)}
    await _have(hass, **chain, s9=[AFTER, {"action": "script.s10"}], s10=[AFTER])

    run = await _run(hass, {"action": "script.s1"})
    assert run["end"] == {"how": "finished"}

    run = await _run(hass, {"action": "script.s0"})
    assert _said(run) == ["After"]
    assert run["end"]["why"] == {
        "code": "scripts_too_deep",
        "facts": {"entity_id": "script.s10", "depth": 10},
    }


async def test_scripts_with_more_steps_than_anybody_reads(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the steps of scripts count, and the next one is not walked."""
    monkeypatch.setattr(walking, "MOST_STEPS", 3)
    await _have(hass, wake=[AFTER, AFTER])

    run = await _run(hass, *[{"action": "script.wake"}] * 3)

    assert run["end"]["at"] == "action/2"
    assert run["end"]["why"]["code"] == "too_many_steps"


async def test_a_script_spook_cannot_read(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test it stops at the call when the script does not validate anymore."""
    await _have(hass, wake=[AFTER])

    async def _refuse(*_: Any) -> None:
        """Take nothing."""
        raise DryRunError(why("invalid_no_reason"))

    monkeypatch.setattr(scripts, "async_validated", _refuse)
    run = await _run(hass, {"action": "script.wake"})

    assert run["end"]["at"] == "action/0"
    assert run["end"]["why"]["code"] == "script_unreadable"


# What runs beside the rest.


async def test_a_script_nobody_waits_for(hass: HomeAssistant) -> None:
    """Test it is walked, and what either of them changes is not known after."""
    await _have(hass, wake=[IS_GUEST, GUEST_ON, _say("{{ states('switch.coffee') }}")])
    lounge = _say("{{ states('light.lounge') }}")
    guest = _say(f"{{{{ states('{GUEST}') }}}}")

    run = await _run(hass, _start("wake"), lounge, guest)

    # It may be later than the steps after it, that do who knows what. And
    # those know the lounge, which it leaves alone, but not the guests.
    assert _said(run) == [None, "on", None]
    beside = [step["path"] for step in run["steps"] if step.get("background")]
    assert beside == [f"action/0/script.wake/sequence/{index}" for index in range(3)]
    assert run["steps"][3]["data"]["unknown"][0]["why"]["facts"]["because"] == {
        "code": "step_goes_on",
        "facts": {"step": "action/0"},
    }

    # With nothing after it, nobody is in its way.
    run = await _run(hass, _start("wake"))
    assert _said(run) == ["off"]
    assert run["unsure"] == []


async def test_a_wait_in_a_script_nobody_waits_for(hass: HomeAssistant) -> None:
    """Test no time goes by for whoever started it."""
    await _have(hass, wake=[{"delay": 60}, _say("{{ now() }}")])

    run = await _run(hass, _start("wake"), IS_GUEST, _say("{{ now().year }}"))

    assert run["end"] == {"how": "finished"}
    assert _said(run)[0] is None
    assert _said(run)[1] is not None


async def test_a_script_beside_that_cannot_be_told(hass: HomeAssistant) -> None:
    """Test the run goes on, and knows nothing of the house from there."""
    await _have(hass, wake=[{"scene": "scene.evening"}])

    run = await _run(hass, _start("wake"), AFTER, IS_GUEST)

    assert _said(run) == ["After"]
    assert _came_of(run)["end"]["why"]["code"] == "scene_not_walked"
    assert run["unsure"][0]["code"] == "scene_not_walked"
    assert run["end"]["at"] == "action/2"
    assert run["end"]["why"]["facts"]["because"]["code"] == "step_starts"


async def test_what_goes_wrong_beside_a_run_stays_there(hass: HomeAssistant) -> None:
    """Test nobody who does not wait hears of it."""
    await _have(hass, wake=[_say(BROKEN)])

    run = await _run(hass, _start("wake"), AFTER)

    assert _came_of(run)["end"]["how"] == "error"
    assert run["end"] == {"how": "finished"}


async def test_a_notification_a_script_beside_touches(hass: HomeAssistant) -> None:
    """Test whether it is shown is not known after."""
    assert await async_setup_component(hass, "persistent_notification", {})
    create = {
        "action": "persistent_notification.create",
        "data": {"message": "Boo", "notification_id": "boo"},
    }
    await _have(hass, wake=[create])

    run = await _run(hass, _start("wake"), create)

    verdict = run["steps"][-1]["verdict"]
    assert verdict["is"] == "unknown"
    assert verdict["why"]["code"] == "step_starts"

    run = await _run(hass, {"action": "script.wake"}, create)
    assert run["steps"][-1]["verdict"] == {"is": "already"}


# Scripts that run already.


async def _with_one_that_runs(hass: HomeAssistant, **more: Any) -> None:
    """Have a script that says something and waits, and start it."""
    await _have(hass, wake={"sequence": [AFTER, WAITS], **more})
    await _start_for_real(hass)


async def _start_for_real(hass: HomeAssistant) -> None:
    """Start it, and do not wait: it never ends."""
    await hass.services.async_call(
        "script", "turn_on", {"entity_id": "script.wake"}, blocking=True
    )


@pytest.mark.parametrize(
    ("more", "starts"),
    [
        ({"mode": "single"}, False),
        ({"mode": "restart"}, True),
        ({"mode": "queued", "max": 2}, True),
        ({"mode": "parallel", "max": 2}, True),
    ],
)
async def test_a_script_that_runs_already(
    hass: HomeAssistant, more: dict[str, Any], *, starts: bool
) -> None:
    """Test the mode of the script says what a call does then."""
    await _with_one_that_runs(hass, **more)

    for step in ({"action": "script.wake"}, _start("wake")):
        run = await _run(hass, step, _say("Next"))

        assert _said(run)[-1:] == (["After", "Next"] if starts else ["Next"])[-1:]
        script = _came_of(run)
        if starts:
            assert "end" in script
            continue
        assert script["not_started"] == {
            "code": "script_runs_already",
            "facts": {"entity_id": "script.wake", "mode": "single"},
        }
        assert _said(run) == ["Next"]
    assert run["steps"][0]["entities"] == [
        {"entity_id": "script.wake", "is": "every_run" if starts else "already"}
    ]


async def test_a_script_that_waits_its_turn(hass: HomeAssistant) -> None:
    """Test the house is not known after somebody else is done first."""
    await _with_one_that_runs(hass, mode="queued", max=2)

    run = await _run(hass, {"action": "script.wake"}, IS_GUEST)

    assert run["end"]["why"]["facts"]["because"]["code"] == "step_waits"
    assert _came_of(run)["waits"] is True


async def test_a_script_that_is_full(hass: HomeAssistant) -> None:
    """Test one more than it takes does nothing."""
    await _with_one_that_runs(hass, mode="parallel", max=2)
    await _start_for_real(hass)

    run = await _run(hass, {"action": "script.wake"})

    assert _came_of(run)["not_started"]["facts"]["mode"] == "parallel"


@pytest.mark.parametrize(
    ("more", "tells"),
    [
        ({"mode": "single"}, False),
        # Room for two, so the second one starts. A third may not.
        ({"mode": "queued", "max": 2}, True),
        ({"mode": "restart"}, True),
    ],
)
async def test_a_script_this_run_started_itself(
    hass: HomeAssistant, more: dict[str, Any], *, tells: bool
) -> None:
    """Test it may run still, and that is said."""
    await _have(hass, wake={"sequence": [AFTER], **more})
    call = {"action": "script.wake"}

    run = await _run(hass, _start("wake"), call)

    reasons = [reason["code"] for reason in run["unsure"]]
    if tells:
        assert run["end"] == {"how": "finished"}
        assert "script_may_run_already" in reasons
    else:
        assert run["end"]["why"]["code"] == "script_may_run_already"

    if "max" in more:
        run = await _run(hass, _start("wake"), _start("wake"), call)
        assert run["end"]["at"] == "action/2"
        assert run["end"]["why"]["code"] == "script_may_run_already"


async def test_a_script_called_twice_is_done_in_between(hass: HomeAssistant) -> None:
    """Test whoever waits for it knows that it does not run anymore."""
    await _have(hass, wake=[AFTER])

    run = await _run(hass, *[{"action": "script.wake"}] * 2)
    assert "waits" not in _came_of(run)

    assert _said(run) == ["After", "After"]
    assert run["unsure"] == []


# Turning off whatever called it.


async def test_a_script_that_turns_off_the_automation(hass: HomeAssistant) -> None:
    """Test the whole run ends there, or may end anywhere when nobody waits."""
    turn_off = {
        "action": "automation.turn_off",
        "target": {"entity_id": "automation.hall"},
    }
    await _have(hass, wake=[turn_off, AFTER])
    config = {**automation({"action": "script.wake"}, AFTER), "alias": "Hall"}
    assert await async_setup_component(
        hass, "automation", {"automation": [{"id": "hall", **config}]}
    )

    answer = await dry_run(hass, config, entity_id="automation.hall")
    assert answer["ends"] == "stopped"
    assert answer["at"] == "action/0/script.wake/sequence/0"

    beside = automation(_start("wake"), AFTER)
    answer = await dry_run(hass, beside, entity_id="automation.hall")
    assert (answer["ends"], answer["at"]) == ("cannot_tell", "action/0")
    assert "turns it off" in answer["why"]

    # The last step: whatever comes then, this run did all it does.
    answer = await dry_run(
        hass, automation(AFTER, _start("wake")), entity_id="automation.hall"
    )
    assert answer["ends"] == "finished"

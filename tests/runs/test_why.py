"""Tests for the words spook__why and spook__why_not answer in."""

# The parts that decide which record is which are tested on their own.
# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.util import dt as dt_util

from custom_components.spook.runs import why as why_tools
from custom_components.spook.ectoplasms.homeassistant.tools.why_not import (
    SpookTool as WhyNotTool,
)
from custom_components.spook.runs.why import (
    _row_summary,
    _summary_of_rows,
    _verdict,
    describe_condition,
    describe_trigger,
    spoken_time,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def names(hass: HomeAssistant) -> None:
    """Give the entities the names people know them by."""
    hass.states.async_set("input_boolean.dark", "off", {"friendly_name": "Dark"})
    hass.states.async_set("sensor.outside", "12", {"friendly_name": "Outside"})
    hass.states.async_set(
        "binary_sensor.motion", "off", {"friendly_name": "Porch motion"}
    )


@pytest.mark.parametrize(
    ("condition", "words"),
    [
        (
            {"condition": "state", "entity_id": "input_boolean.dark", "state": "on"},
            "the condition that Dark is on",
        ),
        (
            {
                "condition": "state",
                "entity_id": "input_boolean.dark",
                "state": ["on", "unknown"],
            },
            "the condition that Dark is on or unknown",
        ),
        (
            {"condition": "numeric_state", "entity_id": "sensor.outside", "below": 5},
            "the condition that Outside is below 5",
        ),
        (
            {
                "condition": "time",
                "after": "22:00:00",
                "weekday": ["sat", "sun"],
            },
            "the time condition (after 22:00:00, on sat or sun)",
        ),
        (
            {"condition": "sun", "after": "sunset"},
            "the sun condition (after sunset)",
        ),
        ({"condition": "template", "value_template": "{{ false }}"}, "a template"),
        ("{{ false }}", "a template"),
        ({"condition": "or", "conditions": []}, "the or of its conditions"),
        ({"condition": "zone", "entity_id": "person.frenck"}, "the zone condition"),
    ],
)
def test_conditions_in_words(hass: HomeAssistant, condition: Any, words: str) -> None:
    """Test a condition is said in a few words, with the names people know."""
    assert describe_condition(hass, condition) == words


@pytest.mark.parametrize(
    ("trigger", "words"),
    [
        (
            {"trigger": "state", "entity_id": "binary_sensor.motion", "to": "on"},
            "Porch motion to turn on",
        ),
        (
            {
                "platform": "state",
                "entity_id": "binary_sensor.motion",
                "from": "on",
                "to": "off",
                "for": "00:05:00",
            },
            "Porch motion to go from on to off for 00:05:00",
        ),
        (
            {"trigger": "state", "entity_id": "input_boolean.dark"},
            "Dark to change",
        ),
        (
            {"trigger": "numeric_state", "entity_id": "sensor.outside", "above": 20},
            "Outside to go above 20",
        ),
        ({"trigger": "time", "at": "22:00:00"}, "the time to be 22:00:00"),
        ({"trigger": "sun", "event": "sunset"}, "sunset"),
        (
            {"trigger": "homeassistant", "event": "start"},
            "Home Assistant to start",
        ),
        ({"trigger": "event", "event_type": "doorbell"}, "the event doorbell"),
        ({"trigger": "webhook", "webhook_id": "secret"}, "a webhook trigger"),
    ],
)
def test_triggers_in_words(
    hass: HomeAssistant, trigger: dict[str, Any], words: str
) -> None:
    """Test what a trigger waits for is said in a few words."""
    assert describe_trigger(hass, trigger) == words


async def test_moments_as_people_say_them(freezer: FrozenDateTimeFactory) -> None:
    """Test today and yesterday by name, older by date, in the house's time.

    A minute after midnight in the house, so "today" is a day of its own,
    whatever the clock of the machine says.
    """
    midnight = dt_util.start_of_local_day(dt_util.now())
    freezer.move_to(midnight + timedelta(minutes=1))

    assert spoken_time(midnight) == "today at 00:00"
    assert spoken_time(dt_util.as_utc(midnight - timedelta(minutes=1))) == (
        "yesterday at 23:59"
    )
    long_ago = midnight - timedelta(days=5)
    assert spoken_time(long_ago.isoformat()) == (
        f"on {long_ago.date().isoformat()} at 00:00"
    )


def test_a_moment_past_what_was_read_is_not_known() -> None:
    """Test the state at a moment after the window, or after the rows read, is None.

    A run can call the light after the window ends, and the window's last
    state says nothing about that moment.
    """
    start = dt_util.utc_from_timestamp(1_800_000_000)
    end = start + timedelta(hours=1)
    history = why_tools._History(  # noqa: SLF001
        before="unavailable",
        changes=[],
        read_until=end,
        complete=True,
    )

    assert history.state_at(start + timedelta(minutes=30)) == "unavailable"
    assert history.state_at(end + timedelta(minutes=2)) is None
    assert history.periods(start, end + timedelta(minutes=5))[-1][0] is None


def test_one_sentence_per_automation_most_telling_first() -> None:
    """Test the summary of an automation leads with what tells most."""
    row = {
        "name": "Porch when dark",
        "findings": [
            {
                "finding": "traces_do_not_reach_back",
                "detail": "It keeps a trace of its last 5 runs only. More.",
            },
            {
                "finding": "condition_said_no",
                "detail": "It ran, but a template said no.",
            },
        ],
    }

    assert _row_summary(row) == "Porch when dark ran, but a template said no."
    assert _row_summary({"name": "Quiet", "findings": []}) == (
        "Quiet has nothing on record in the window."
    )


def test_the_verdict_comes_from_the_finding_the_summary_tells() -> None:
    """Test the verdict and the summary rest on the same finding.

    Every verdict there can be is in the description of the tool, so a model
    knows the list.
    """
    row = {
        "name": "Porch when dark",
        "findings": [
            {"finding": "acted", "detail": "It ran and called light.turn_on."},
            {"finding": "condition_said_no", "detail": "It ran, but no."},
        ],
    }

    assert _verdict(row) == "condition_failed"
    assert _row_summary(row) == "Porch when dark ran, but no."
    assert _verdict({"name": "Quiet", "findings": []}) == "cannot_tell"

    verdicts = {*why_tools._VERDICTS.values(), why_tools.CANNOT_TELL}  # noqa: SLF001
    for verdict in verdicts:
        assert verdict in WhyNotTool.description
    for finding in why_tools._TELLING:  # noqa: SLF001
        assert _verdict({"findings": [{"finding": finding}]}) in verdicts


def test_the_most_telling_automation_leads() -> None:
    """Test the automation whose condition said no comes before one that waited."""
    waited = {
        "name": "Porch evening",
        "findings": [
            {
                "finding": "never_triggered",
                "detail": "It did not trigger in the window.",
            }
        ],
    }
    turned_down = {
        "name": "Porch when dark",
        "findings": [
            {
                "finding": "condition_said_no",
                "detail": "It ran, but a template said no.",
            }
        ],
    }

    assert _summary_of_rows([waited, turned_down]) == (
        "Porch when dark ran, but a template said no. "
        "Porch evening did not trigger in the window."
    )


def test_a_template_is_never_shown() -> None:
    """Test a template in any form, anywhere, is never shown as written.

    A condition can be a bare template, and a template can open with any
    of its three markers.
    """
    shown = why_tools.shown(
        [
            "{{ states('sensor.secret') }}",
            {"condition": "template", "value_template": "{% if x %}secret{% endif %}"},
            {"condition": "state", "entity_id": "light.porch", "state": "{# x #}on"},
            {"condition": "state", "entity_id": "light.porch", "state": "on"},
        ]
    )

    assert "secret" not in repr(shown)
    assert shown[0] == "(a template)"
    assert shown[2]["state"] == "(a template)"
    assert shown[3] == {"condition": "state", "entity_id": "light.porch", "state": "on"}


def _write(to: str, seconds: int, microseconds: int = 0) -> why_tools._Change:
    """Return a write of the hallway light, some seconds into the day."""
    return why_tools._Change(  # noqa: SLF001
        entity_id="light.hallway",
        to=to,
        when=dt_util.utc_from_timestamp(1_800_000_000 + seconds)
        + timedelta(microseconds=microseconds),
        context=why_tools._Context("01KB"),  # noqa: SLF001
    )


def test_the_write_asked_about_is_the_one_explained(hass: HomeAssistant) -> None:
    """Test on, off, on in one context explains the last on, not the first."""
    first, off, last = _write("on", 1), _write("off", 2), _write("on", 3)
    facts = why_tools._Facts(first.context, changes=[first, off, last])  # noqa: SLF001

    assert why_tools._Why(hass)._enriched(facts, _write("on", 3)) is last  # noqa: SLF001
    assert why_tools._Why._cause(facts, _write("on", 3)) is last  # noqa: SLF001

    # A write the records do not hold stays as the trace told it.
    unrecorded = _write("on", 4)
    assert why_tools._Why._cause(facts, unrecorded) is unrecorded  # noqa: SLF001


@pytest.mark.parametrize(
    "trigger",
    [
        {
            "trigger": "state",
            "entity_id": "climate.living",
            "attribute": "hvac_action",
            "to": "heating",
        },
        {
            "trigger": "numeric_state",
            "entity_id": "sensor.outside",
            "attribute": "humidity",
            "above": 50,
        },
        {
            "trigger": "numeric_state",
            "entity_id": "sensor.outside",
            "value_template": "{{ state.state | float * 2 }}",
            "above": 50,
        },
    ],
)
def test_no_deduction_from_a_value_the_history_does_not_hold(
    trigger: dict[str, Any],
) -> None:
    """Test a trigger on an attribute or a rendered value is not judged by the state."""
    reached = why_tools._reached(trigger, "Outside", "20", ["20", "21"])  # noqa: SLF001

    assert "deduction" not in reached


_HIDDEN_IN_A_TEMPLATE = "{{ '23:59:59' }}{# hunter2 #}"


@pytest.mark.parametrize(
    "condition",
    [
        {
            "condition": "state",
            "entity_id": "input_boolean.dark",
            "state": _HIDDEN_IN_A_TEMPLATE,
        },
        {
            "condition": "numeric_state",
            "entity_id": "sensor.outside",
            "above": _HIDDEN_IN_A_TEMPLATE,
        },
        {"condition": "time", "after": _HIDDEN_IN_A_TEMPLATE},
    ],
)
def test_a_template_never_ends_up_in_the_words_of_a_condition(
    hass: HomeAssistant, condition: dict[str, Any]
) -> None:
    """Test the words for a condition never carry a template, or what is in it."""
    words = describe_condition(hass, condition)

    assert "hunter2" not in words
    assert "{{" not in words


@pytest.mark.parametrize(
    "trigger",
    [
        {"trigger": "time", "at": _HIDDEN_IN_A_TEMPLATE},
        {
            "trigger": "state",
            "entity_id": "input_boolean.dark",
            "to": _HIDDEN_IN_A_TEMPLATE,
        },
        {
            "trigger": "numeric_state",
            "entity_id": "sensor.outside",
            "above": _HIDDEN_IN_A_TEMPLATE,
        },
    ],
)
def test_a_template_never_ends_up_in_the_words_of_a_trigger(
    hass: HomeAssistant, trigger: dict[str, Any]
) -> None:
    """Test what a trigger waits for, and what it deduces, never carry a template."""
    words = describe_trigger(hass, trigger)
    # Decided on the trigger as written, the way the tool decides.
    reached = why_tools._reached(trigger, "Dark", "off", ["off"])  # noqa: SLF001

    assert "hunter2" not in words
    assert "{{" not in words
    assert "deduction" not in reached


def test_a_rendered_value_is_not_judged_by_the_state(hass: HomeAssistant) -> None:
    """Test the decision reads the trigger as written, not as it is shown.

    Shown, a trigger loses its value_template, and with it what tells the
    history holds something else than what the trigger compares.
    """
    start = dt_util.utc_from_timestamp(1_800_000_000)
    end = start + timedelta(hours=1)
    why_not = why_tools._WhyNot(hass, "light.porch", start, end)  # noqa: SLF001
    why_not.histories["sensor.outside"] = why_tools._History(  # noqa: SLF001
        before="20",
        changes=[(start + timedelta(minutes=1), "21")],
        read_until=end,
        complete=True,
    )

    [watched] = why_not._watched(  # noqa: SLF001
        {
            "trigger": "numeric_state",
            "entity_id": "sensor.outside",
            "value_template": "{{ state.state | float * 2 }}",
            "above": 30,
        }
    )

    assert "deduction" not in watched


def test_the_first_unread_moment_is_not_known() -> None:
    """Test the cutoff of a cut history is unknown, the end of a whole one known.

    The first row not read sits at the cutoff, and it can be the very change
    that matters, like the light coming back.
    """
    start = dt_util.utc_from_timestamp(1_800_000_000)
    cutoff = start + timedelta(minutes=10)
    end = start + timedelta(hours=1)

    cut = why_tools._History(  # noqa: SLF001
        before="unavailable", changes=[], read_until=cutoff, complete=False
    )
    assert cut.state_at(cutoff - timedelta(seconds=1)) == "unavailable"
    assert cut.state_at(cutoff) is None

    whole = why_tools._History(  # noqa: SLF001
        before="on", changes=[], read_until=end, complete=True
    )
    assert whole.state_at(end) == "on"


def _call(path: str, service: str, timestamp: str | None) -> dict[str, Any]:
    """Return a trace step that called an action on the hallway light."""
    step: dict[str, Any] = {
        "path": path,
        "result": {
            "params": {
                "domain": "light",
                "service": service,
                "service_data": {},
                "target": {"entity_id": ["light.hallway"]},
            }
        },
    }
    if timestamp is not None:
        step["timestamp"] = timestamp
    return step


def test_calls_that_cannot_be_told_apart_are_not_named(hass: HomeAssistant) -> None:
    """Test a run whose calls the trace cannot order does not name one of them.

    A step without a moment can have come before or after the one with one,
    so neither is the call that made the change.
    """
    change = _write("on", 10)
    run = why_tools._Run(  # noqa: SLF001
        domain="automation",
        entity_id="automation.blink",
        name="Blink",
        when=change.when - timedelta(seconds=5),
        steps=[
            _call(
                "action/0", "turn_on", (change.when - timedelta(seconds=2)).isoformat()
            ),
            _call("action/1", "toggle", None),
        ],
    )

    link = why_tools._Why(hass)._run_link(run, change)  # noqa: SLF001

    assert "called" not in link
    assert "at_step" not in link
    assert link["calls_on_it"] == 2  # noqa: PLR2004


def test_writes_within_a_millisecond_are_matched_exactly(hass: HomeAssistant) -> None:
    """Test on, off, on inside one millisecond still explains the write asked about.

    The records keep microseconds, so the exact moment decides. A moment
    that matches none exactly, with more than one write that close, is not
    guessed at.
    """
    first, off, last = _write("on", 1), _write("off", 1, 300), _write("on", 1, 600)
    facts = why_tools._Facts(first.context, changes=[first, off, last])  # noqa: SLF001
    why = why_tools._Why(hass)  # noqa: SLF001

    assert why._enriched(facts, _write("on", 1, 600)) is last  # noqa: SLF001

    between = _write("on", 1, 300)
    assert why._enriched(facts, between) is between  # noqa: SLF001
    assert "more than once within a millisecond" in why.notes[-1]


@pytest.mark.parametrize(
    ("step", "called"),
    [
        (
            {
                "domain": "cover",
                "type": "open",
                "device_id": "x",
                "entity_id": "cover.door",
            },
            "cover.open_cover",
        ),
        (
            {
                "domain": "light",
                "type": "flash",
                "device_id": "x",
                "entity_id": "light.a",
            },
            "light.turn_on",
        ),
        (
            {
                "domain": "switch",
                "type": "toggle",
                "device_id": "x",
                "entity_id": "switch.a",
            },
            "switch.toggle",
        ),
        ({"domain": "mobile_app", "type": "notify", "device_id": "x"}, None),
        (
            {"domain": "cover", "type": "dance", "device_id": "x", "entity_id": "c.x"},
            None,
        ),
    ],
)
def test_a_device_action_is_only_named_when_known(
    hass: HomeAssistant, step: dict[str, Any], called: str | None
) -> None:
    """Test a device action is named by the action it calls, never a made-up one.

    One that does not call an action on its entity, like a notification to a
    phone, calls nothing on any of the device's entities.
    """
    found = why_tools._call_of(hass, step)  # noqa: SLF001

    assert (None if found is None else found[0]) == called


def test_the_event_asked_about_is_the_one_explained() -> None:
    """Test two events of one type in a context: the one the trigger named."""
    context = why_tools._Context("01KB")  # noqa: SLF001
    moment = dt_util.utc_from_timestamp(1_800_000_000)
    first, second = (
        why_tools._Event("doorbell", moment + timedelta(seconds=offset), {}, context)  # noqa: SLF001
        for offset in (1, 2)
    )
    facts = why_tools._Facts(context, events=[first, second])  # noqa: SLF001

    hint = why_tools._Event("doorbell", second.when, {}, context)  # noqa: SLF001
    assert why_tools._Why._cause(facts, hint) is second  # noqa: SLF001

    later = moment + timedelta(seconds=9)
    unrecorded = why_tools._Event("doorbell", later, {}, context)  # noqa: SLF001
    assert why_tools._Why._cause(facts, unrecorded) is unrecorded  # noqa: SLF001


def test_a_trace_path_through_a_shorthand_parallel_branch() -> None:
    """Test a branch written as a list, which a trace still calls a sequence."""
    device_step = {"domain": "light", "type": "turn_on", "device_id": "x"}
    config = {"actions": [{"parallel": [[{"delay": 0}, device_step]]}]}

    assert (
        why_tools._config_at(config, "action/0/parallel/0/sequence/1")  # noqa: SLF001
        is device_step
    )


def test_calls_at_the_same_moment_are_not_told_apart(hass: HomeAssistant) -> None:
    """Test two calls the trace keeps at the same last moment: neither is named."""
    change = _write("on", 10)
    moment = (change.when - timedelta(seconds=2)).isoformat()
    run = why_tools._Run(  # noqa: SLF001
        domain="automation",
        entity_id="automation.blink",
        name="Blink",
        when=change.when - timedelta(seconds=5),
        steps=[
            _call("action/0", "turn_on", moment),
            _call("action/1", "toggle", moment),
        ],
    )

    link = why_tools._Why(hass)._run_link(run, change)  # noqa: SLF001

    assert "called" not in link
    assert link["calls_on_it"] == 2  # noqa: PLR2004


async def test_an_unclear_write_stays_unclear_through_the_records(
    hass: HomeAssistant,
) -> None:
    """Test a write more than one record could be is told as unclear, all the way.

    Followed the way the tool follows a change: its records are gathered
    first, then the change is matched against them. Gathering must not make
    the asked write a record of its own, which it would then match exactly.
    """
    first, off, last = _write("on", 1), _write("off", 1, 300), _write("on", 1, 600)
    why = why_tools._Why(hass)  # noqa: SLF001
    why.recorder = True

    async def _recorder(job: Any, *_args: Any) -> Any:
        if job is why_tools._read_contexts:  # noqa: SLF001
            return {
                first.context.id: why_tools._Recorded(  # noqa: SLF001
                    changes=[first, off, last]
                )
            }
        return None

    why.async_ask = _recorder  # type: ignore[method-assign]
    asked = _write("on", 1, 300)

    chain, _end = await why.async_follow(asked)

    assert chain[0]["when"] == why_tools.as_time(asked.when)
    assert any("more than once within a millisecond" in note for note in why.notes)

"""Tests for the words spook__why and spook__why_not answer in."""

# The parts that decide which record is which are tested on their own.
# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.util import dt as dt_util

from custom_components.spook import why_tools
from custom_components.spook.why_tools import (
    _row_summary,
    _summary_of_rows,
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


def _write(to: str, seconds: int) -> why_tools._Change:
    """Return a write of the hallway light, some seconds into the day."""
    return why_tools._Change(  # noqa: SLF001
        entity_id="light.hallway",
        to=to,
        when=dt_util.utc_from_timestamp(1_800_000_000 + seconds),
        context=why_tools._Context("01KB"),  # noqa: SLF001
    )


def test_the_write_asked_about_is_the_one_explained() -> None:
    """Test on, off, on in one context explains the last on, not the first."""
    first, off, last = _write("on", 1), _write("off", 2), _write("on", 3)
    facts = why_tools._Facts(first.context, changes=[first, off, last])  # noqa: SLF001

    assert why_tools._Why._enriched(facts, _write("on", 3)) is last  # noqa: SLF001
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
    reached = why_tools._reached(  # noqa: SLF001
        why_tools.shown(trigger), "Dark", "off", ["off"]
    )

    assert "hunter2" not in words
    assert "{{" not in words
    assert "deduction" not in reached

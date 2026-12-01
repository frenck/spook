"""Tests for the words spook__why and spook__why_not answer in."""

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


async def test_moments_as_people_say_them() -> None:
    """Test today and yesterday by name, older by date, in the house's time."""
    now = dt_util.now()
    long_ago = now - timedelta(days=5)

    assert spoken_time(now) == f"today at {now.strftime('%H:%M')}"
    assert spoken_time(dt_util.as_utc(now - timedelta(days=1))) == (
        f"yesterday at {(now - timedelta(days=1)).strftime('%H:%M')}"
    )
    assert spoken_time(long_ago.isoformat()) == (
        f"on {long_ago.date().isoformat()} at {long_ago.strftime('%H:%M')}"
    )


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

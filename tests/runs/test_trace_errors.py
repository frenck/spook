"""Tests for the error of a run, cleaned before an assistant reads it."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import Any

from custom_components.spook.runs.trace_errors import (
    aborting_error,
    safe_error_message,
)
import pytest

from homeassistant.components.diagnostics import REDACTED


def _no_default(value: str, template: str, action: str = "rendering") -> str:
    """Return the error Home Assistant gives a template function without default."""
    return (
        f"Template error: float got invalid input '{value}' when {action} "
        f"template '{template}' but no default was specified"
    )


def test_a_closing_mark_inside_a_string_of_the_template() -> None:
    """Test a "}}" in a string of the template does not end the template."""
    message = safe_error_message(_no_default("12a", "{{ '}}swordfish' | float }}"))

    assert "swordfish" not in message
    assert message == (
        "Template error: float got invalid input <value> when rendering "
        "template <template> but no default was specified"
    )


def test_a_quote_inside_the_value() -> None:
    """Test a quote in the value it choked on does not end the value."""
    message = safe_error_message(
        _no_default("prefix' swordfish", "{{ states('sensor.x') | float }}")
    )

    assert "swordfish" not in message
    assert "float got invalid input <value>" in message


@pytest.mark.parametrize("action", ["rendering", "compiling", "rendering or compiling"])
def test_every_way_home_assistant_says_it(action: str) -> None:
    """Test the value and the template go, whatever Home Assistant was doing."""
    message = safe_error_message(_no_default("swordfish", "{{ x }}", action))

    assert "swordfish" not in message
    assert f"when {action} template <template>" in message


def test_the_words_after_the_value_are_missing() -> None:
    """Test without the words that end it, the rest of the message goes."""
    message = safe_error_message(
        "Template error: float got invalid input 'prefix' swordfish"
    )

    assert "swordfish" not in message
    assert message == "Template error: float got invalid input <value>"


def test_a_template_without_its_closing_mark() -> None:
    """Test a template that is not closed loses the rest of the message."""
    message = safe_error_message("Error in {{ 'swordfish'")

    assert "swordfish" not in message


@pytest.mark.parametrize(
    "message",
    [
        # Python quotes a value holding both quotes as 'a" b\' swordfish'.
        "could not convert string to float: 'a\" b\\' swordfish'",
        'invalid literal for int() with base 10: "a\' swordfish"',
    ],
)
def test_a_quote_inside_what_python_could_not_convert(message: str) -> None:
    """Test Python's own escaped quotes do not end the value early."""
    cleaned = safe_error_message(message)

    assert "swordfish" not in cleaned
    assert cleaned.endswith(": <value>")


def test_a_list_as_the_value() -> None:
    """Test a list it choked on goes whole, quotes in it and all."""
    message = safe_error_message(_no_default("['public', 'private-7391']", "{{ x }}"))

    assert "private-7391" not in message
    assert "float got invalid input <value> when rendering" in message


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        (
            (
                "In 'numeric_state' condition: entity sensor.code state "
                "'code 7391' it's' cannot be processed as a number"
            ),
            (
                "In 'numeric_state' condition: entity sensor.code state <value> "
                "cannot be processed as a number"
            ),
        ),
        (
            "value 'code 7391' it's' is non-numeric and treated as False",
            "value <value> is non-numeric and treated as False",
        ),
    ],
)
def test_a_state_a_numeric_state_condition_could_not_read(
    message: str, expected: str
) -> None:
    """Test the state a numeric state condition quotes goes whole."""
    assert safe_error_message(message) == expected


def test_a_key_a_lookup_could_not_find() -> None:
    """Test the missing key goes: it can be a value the template read."""
    message = safe_error_message(
        "UndefinedError: 'dict object' has no attribute 'hunter2' it's"
    )

    assert "hunter2" not in message
    assert message == "UndefinedError: 'dict object' has no attribute <name>"


def test_a_missing_key_with_the_words_after_it_inside() -> None:
    """Test a key holding " when rendering " does not end there."""
    message = safe_error_message(
        "'dict object' has no attribute 'prefix when rendering hunter2' when "
        "rendering '{{ lookup[x] }}'"
    )

    assert "hunter2" not in message
    assert message == "'dict object' has no attribute <name>"


def test_a_state_holding_the_words_of_a_missing_key() -> None:
    """Test a state that reads like a missing key still goes whole."""
    message = safe_error_message(
        "entity sensor.code state 'hunter2 has no attribute x' cannot be "
        "processed as a number"
    )

    assert "hunter2" not in message
    assert message == (
        "entity sensor.code state <value> cannot be processed as a number"
    )


def test_a_value_home_assistant_could_not_convert() -> None:
    """Test the value today_at() could not read goes, quotes in it and all."""
    message = safe_error_message(
        "TemplateError: could not convert str to datetime: 'hunter2' it's'"
    )

    assert "hunter2" not in message
    assert message == "TemplateError: could not convert str to datetime: <value>"


@pytest.mark.parametrize(
    "reason",
    [
        '{"authToken": "hunter2", "room": "hallway"}',
        "{'api_key': 'hunter2', 'room': 'hallway'}",
        '{"password": hunter2, "room": "hallway"}',
    ],
)
def test_a_credential_field_in_text(reason: str) -> None:
    """Test a field holding a credential loses its value, not the rest.

    What cleans diagnostics catches a credential field first, so the value
    is marked the way diagnostics mark it.
    """
    message = safe_error_message(reason)

    assert "hunter2" not in message
    assert REDACTED in message
    assert "hallway" in message


def test_an_ordinary_message_stays_readable() -> None:
    """Test a message without anything a template read is left as it is."""
    assert safe_error_message("Nobody home") == "Nobody home"


@pytest.mark.parametrize(
    ("steps", "expected"),
    [
        ({}, None),
        # An error that did not end the run, before a condition that did.
        (
            {
                "action/0": [{"timestamp": "1", "error": "continued"}],
                "action/1": [{"timestamp": "2", "result": {"result": False}}],
            },
            None,
        ),
        (
            {"action/0": [{"timestamp": "1", "error": "Too warm"}]},
            ("action/0", "Too warm"),
        ),
        # A branch that failed while the other one was still going.
        (
            {
                "action/0": [{"timestamp": "1", "error": "Too warm"}],
                "action/0/parallel/1/sequence/0": [{"timestamp": "2"}],
            },
            ("action/0", "Too warm"),
        ),
    ],
)
def test_what_aborted_a_run(
    steps: dict[str, list[dict[str, Any]]], expected: tuple[str, str] | None
) -> None:
    """Test an error and a condition, which end a run under the same name."""
    assert aborting_error(steps) == expected

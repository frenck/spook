"""Tests for finding states compared with numbers, as they are.

First the premise, held to a real Home Assistant: a state is text, and
text is never equal to a number or a boolean. `==` is false every time it
is rendered, `!=` true, for an entity that is there and for one that is
not, and the same for `in`, `not in` and `is_state`. Nothing raises. Then
the reader, which finds the state as it is, straight against such a value,
and leaves anything in between alone.
"""

# pylint: disable=wrong-import-order,protected-access,duplicate-code  # Mirrors test_states_used_as_numbers by design.
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_capture_events
import pytest

from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component

from custom_components.spook.templates import rendered_in_full
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.states_compared_with_numbers import (
    states_compared_with_numbers,
)
from custom_components.spook.templates.reading import (
    StateComparedWithNumber,
    StateLookup,
    read_template,
    states_compared_with_numbers_in_configuration,
    states_compared_with_numbers_in_template,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

COMPARED = "{{ states('sensor.temperature') == 5 }}"
FIXED = "{{ states('sensor.temperature') == '5' }}"

# Every way to get the state as text, of an entity whose state looks like a
# number, one whose state is no number at all, and one that is not there.
STATES = [
    "states('{entity}')",
    "states('{entity}', rounded=True)",
    "states(entity_id='{entity}')",
    "'{entity}' | states",
    "states.{entity}.state",
    "states['{entity}'].state",
    "states.{entity}['state']",
]
ENTITIES = ["sensor.temperature", "switch.kitchen", "sensor.gone"]

# What never holds with text on one side, for any text, and what always does.
NEVER = [
    "{state} == 5",
    "{state} == 5.0",
    "{state} == -5",
    "{state} == true",
    "{state} == false",
    "{state} == True",
    "5 == {state}",
    "true == {state}",
    "{state} in [5, 6]",
    "{state} in [5, true]",
    "{state} in (5,)",
    "{state} is eq 5",
    "{state} is equalto 5",
    "{state} is in [5]",
]
ALWAYS = [
    "{state} != 5",
    "{state} != true",
    "5 != {state}",
    "{state} not in [5, 6]",
    "{state} is ne 5",
]
IS_STATE = [
    "is_state('{entity}', 5)",
    "is_state('{entity}', 5.0)",
    "is_state('{entity}', true)",
    "is_state('{entity}', [5, 6])",
    "is_state('{entity}', (5, 6))",
    "is_state(entity_id='{entity}', state=5)",
    "'{entity}' is is_state(5)",
    "'{entity}' is is_state 5",
]


async def _set_states(hass: HomeAssistant) -> None:
    """Set the states the premise renders against."""
    hass.states.async_set("sensor.temperature", "5", {"unit_of_measurement": "°C"})
    hass.states.async_set("switch.kitchen", "on")


def _state(shape: str, entity: str) -> str:
    """Return a way to get the state, of one entity."""
    return shape.format(entity=entity)


# The premise, against Home Assistant itself.


@pytest.mark.parametrize("shape", STATES)
@pytest.mark.parametrize("entity", ENTITIES)
async def test_text_is_never_equal_to_a_number(
    hass: HomeAssistant, shape: str, entity: str
) -> None:
    """Test a state never equals a number or a boolean, every time, whatever it is."""
    await _set_states(hass)
    for comparisons, rendered in ((NEVER, False), (ALWAYS, True)):
        for comparison in comparisons:
            template = "{{ " + comparison.format(state=_state(shape, entity)) + " }}"
            for _ in range(2):
                assert Template(template, hass).async_render() is rendered, template


@pytest.mark.parametrize("shape", IS_STATE)
@pytest.mark.parametrize("entity", ENTITIES)
async def test_is_state_never_holds_with_a_number(
    hass: HomeAssistant, shape: str, entity: str
) -> None:
    """Test `is_state` with a number, a boolean, or a list or tuple of those, is false."""
    await _set_states(hass)
    template = "{{ " + _state(shape, entity) + " }}"

    assert Template(template, hass).async_render() is False


@pytest.mark.parametrize(
    ("template", "rendered"),
    [
        # Compared with text.
        (FIXED, True),
        ("{{ states('sensor.temperature') != '5' }}", False),
        ("{{ states('sensor.temperature') in ['5', '6'] }}", True),
        ("{{ is_state('sensor.temperature', '5') }}", True),
        ("{{ is_state('switch.kitchen', 'on') }}", True),
        # A list with text in it may hold the state.
        ("{{ states('sensor.temperature') in ['5', 6] }}", True),
        ("{{ is_state('sensor.temperature', ['5', 6]) }}", True),
        # Made a number first.
        ("{{ states('sensor.temperature') | int(0) == 5 }}", True),
        ("{{ states('sensor.temperature') | float(0) == 5.0 }}", True),
        ("{{ states('switch.kitchen') | bool == true }}", True),
        # In a part that never runs.
        ("{{ false and states('sensor.temperature') == 5 }}", False),
        ("{{ 1 if true else states('sensor.temperature') == 5 }}", 1),
        ("{{ 0 > 1 == (states('sensor.temperature') == 5) }}", False),
        # `is_state` is something else here.
        ("{% set is_state = [5] %}{{ is_state | first == 5 }}", True),
    ],
)
async def test_what_is_left_out_may_hold(
    hass: HomeAssistant, template: str, rendered: Any
) -> None:
    """Test what is left out may well hold, so it is no state compared with a number."""
    await _set_states(hass)

    assert Template(template, hass).async_render() == rendered


async def test_an_automation_never_gets_past_it(hass: HomeAssistant) -> None:
    """Test an automation never gets past a condition comparing a state with a number.

    Not even when the state is `5`. Compared with text, it does.
    """
    after = async_capture_events(hass, "spook_after")
    await _set_states(hass)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "haunted",
                    "triggers": [{"trigger": "event", "event_type": "haunt"}],
                    "conditions": [COMPARED],
                    "actions": [{"event": "spook_after", "event_data": {"a": 1}}],
                },
                {
                    "id": "fixed",
                    "triggers": [{"trigger": "event", "event_type": "haunt"}],
                    "conditions": [FIXED],
                    "actions": [{"event": "spook_after", "event_data": {"a": 2}}],
                },
            ]
        },
    )
    await hass.async_block_till_done()

    for state in ("5", "5.0", "unknown"):
        hass.states.async_set("sensor.temperature", state)
        hass.bus.async_fire("haunt")
        await hass.async_block_till_done()

    assert [event.data["a"] for event in after] == [2]


# The reader.


@pytest.mark.parametrize(
    ("template", "found"),
    [
        (COMPARED, {"states('sensor.temperature') == 5"}),
        (
            '{{ states("sensor.temperature") != 5 }}',
            {"states('sensor.temperature') != 5"},
        ),
        (
            "{{ 5 == states('sensor.temperature') }}",
            {"5 == states('sensor.temperature')"},
        ),
        (
            "{{ states('sensor.temperature') == -5 }}",
            {"states('sensor.temperature') == -5"},
        ),
        (
            "{{ states('sensor.temperature') == 5.0 }}",
            {"states('sensor.temperature') == 5.0"},
        ),
        (
            "{{ states('switch.kitchen') == true }}",
            {"states('switch.kitchen') == true"},
        ),
        (
            "{{ states('switch.kitchen') == True }}",
            {"states('switch.kitchen') == true"},
        ),
        (
            "{{ states('switch.kitchen') != False }}",
            {"states('switch.kitchen') != false"},
        ),
        (
            "{{ states('sensor.mode') in [1, 2] }}",
            {"states('sensor.mode') in [1, 2]"},
        ),
        (
            "{{ states('sensor.mode') not in (1, true) }}",
            {"states('sensor.mode') not in (1, true)"},
        ),
        (
            "{{ states('sensor.mode') in (1,) }}",
            {"states('sensor.mode') in (1,)"},
        ),
        (
            "{{ states('sensor.temperature') is eq 5 }}",
            {"states('sensor.temperature') == 5"},
        ),
        (
            "{{ states('sensor.temperature') is ne 5 }}",
            {"states('sensor.temperature') != 5"},
        ),
        (
            "{{ states('sensor.mode') is in [1, 2] }}",
            {"states('sensor.mode') in [1, 2]"},
        ),
        (
            "{{ states('sensor.temperature', rounded=True) == 5 }}",
            {"states('sensor.temperature') == 5"},
        ),
        (
            "{{ 'sensor.temperature' | states == 5 }}",
            {"'sensor.temperature' | states == 5"},
        ),
        (
            "{{ states.sensor.temperature.state == 5 }}",
            {"states.sensor.temperature.state == 5"},
        ),
        (
            "{{ states['sensor.temperature'].state == 5 }}",
            {"states['sensor.temperature'].state == 5"},
        ),
        # `is_state`, called and as a test.
        (
            "{{ is_state('sensor.temperature', 5) }}",
            {"is_state('sensor.temperature', 5)"},
        ),
        (
            "{{ is_state('switch.kitchen', true) }}",
            {"is_state('switch.kitchen', true)"},
        ),
        (
            "{{ is_state('sensor.mode', [1, 2]) }}",
            {"is_state('sensor.mode', [1, 2])"},
        ),
        (
            "{{ is_state('sensor.mode', (1, 2)) }}",
            {"is_state('sensor.mode', (1, 2))"},
        ),
        (
            "{{ is_state(entity_id='sensor.temperature', state=5) }}",
            {"is_state('sensor.temperature', 5)"},
        ),
        (
            "{{ not is_state('sensor.temperature', 5) }}",
            {"is_state('sensor.temperature', 5)"},
        ),
        (
            "{{ 'sensor.temperature' is is_state(5) }}",
            {"'sensor.temperature' is is_state(5)"},
        ),
        (
            "{{ 'sensor.temperature' is is_state 5 }}",
            {"'sensor.temperature' is is_state(5)"},
        ),
        (
            "{{ 'switch.kitchen' is not is_state(false) }}",
            {"'switch.kitchen' is is_state(false)"},
        ),
        # Handed in a name, or worked out: the state is text all the same.
        ("{{ states(sensor) == 5 }}", {"states(sensor) == 5"}),
        ("{{ is_state(sensor, 5) }}", {"is_state(sensor, 5)"}),
        ("{{ states('sensor.' ~ room) == 5 }}", {"states(...) == 5"}),
        # Each pair of a chain, up to where Python stops it: a pair that
        # never holds stops it too.
        (
            "{{ 6 != states('sensor.temperature') != 5 }}",
            {"6 != states('sensor.temperature')", "states('sensor.temperature') != 5"},
        ),
        (
            "{{ 5 == states('sensor.temperature') != 6 }}",
            {"5 == states('sensor.temperature')"},
        ),
        (
            "{{ states('sensor.mode') in [1] == states('sensor.temperature') == 5 }}",
            {"states('sensor.mode') in [1]"},
        ),
        (
            "{{ states('sensor.a') == 5 == is_state('sensor.b', 6) }}",
            {"states('sensor.a') == 5"},
        ),
        (
            (
                "{% macro m(a=states('sensor.a') == 5 == is_state('sensor.b', 6)) %}"
                "{{ a }}{% endmacro %}{{ m() }}"
            ),
            {"states('sensor.a') == 5"},
        ),
        (
            "{{ states('sensor.a') != 5 == is_state('sensor.b', 6) }}",
            {"states('sensor.a') != 5", "is_state('sensor.b', 6)"},
        ),
        (
            "{{ 2 > 1 == (states('sensor.temperature') == 5) }}",
            {"states('sensor.temperature') == 5"},
        ),
        # Wherever the template gets to.
        (
            "{% if states('sensor.temperature') == 5 %}five{% endif %}",
            {"states('sensor.temperature') == 5"},
        ),
        (
            "{{ x and is_state('sensor.temperature', 5) }}",
            {"is_state('sensor.temperature', 5)"},
        ),
        (
            "{% set five = states('sensor.temperature') == 5 %}{{ five }}",
            {"states('sensor.temperature') == 5"},
        ),
        (
            "{% macro m() %}{{ is_state('sensor.temperature', 5) }}{% endmacro %}{{ m() }}",
            {"is_state('sensor.temperature', 5)"},
        ),
        # The default of a parameter a call leaves out.
        (
            "{% macro m(five=states('sensor.temperature') == 5) %}{{ five }}{% endmacro %}{{ m() }}",
            {"states('sensor.temperature') == 5"},
        ),
        (
            "{% macro m(five=is_state('sensor.temperature', 5)) %}{{ five }}{% endmacro %}{{ m() }}",
            {"is_state('sensor.temperature', 5)"},
        ),
    ],
)
def test_a_state_compared_with_a_number_is_found(
    template: str, found: set[str]
) -> None:
    """Test each shape that never holds, or always does, is found, in short."""
    assert {
        str(compared) for compared in states_compared_with_numbers_in_template(template)
    } == found


@pytest.mark.parametrize(
    "template",
    [
        # Compared with text, or with what may be text.
        FIXED,
        "{{ states('sensor.temperature') != '5' }}",
        "{{ states('sensor.temperature') == limit }}",
        "{{ states('sensor.temperature') == none }}",
        "{{ states('sensor.mode') in ['on', 1] }}",
        "{{ states('sensor.mode') in [] }}",
        "{{ states('sensor.mode') in modes }}",
        "{{ states('sensor.mode') in [1, x] }}",
        "{{ is_state('sensor.temperature', '5') }}",
        "{{ is_state('sensor.mode', ['on', 1]) }}",
        "{{ is_state('sensor.mode', []) }}",
        "{{ is_state('sensor.temperature', limit) }}",
        "{{ 'sensor.temperature' is is_state('5') }}",
        # A list is never equal to text either, but that is no number.
        "{{ states('sensor.mode') == [1] }}",
        # Made a number, or maybe one, in between.
        "{{ states('sensor.temperature') | int(0) == 5 }}",
        "{{ states('sensor.temperature') | float == 5 }}",
        "{{ int(states('sensor.temperature')) == 5 }}",
        "{{ (states('sensor.temperature') or 0) == 5 }}",
        "{{ states('switch.kitchen') | bool == true }}",
        "{% set t = states('sensor.temperature') %}{{ t == 5 }}",
        # A number in front of `in` the state raises instead.
        "{{ 5 in states('sensor.temperature') }}",
        # Something other than the state.
        "{{ states.sensor.temperature.attributes.value == 5 }}",
        "{{ state_attr('sensor.temperature', 'value') == 5 }}",
        "{{ is_state_attr('sensor.temperature', 'value', 5) }}",
        "{{ trigger.to_state.state == 5 }}",
        # A call Python refuses raises on its own.
        "{{ is_state('sensor.temperature') }}",
        "{{ is_state('sensor.temperature', 5, 6) }}",
        "{{ is_state(*x) }}",
        "{{ states() == 5 }}",
        # Run on each item: left alone.
        "{{ ['sensor.temperature'] | select('is_state', 5) | list }}",
        # In a part that never runs.
        "{% if false %}{{ states('sensor.temperature') == 5 }}{% endif %}",
        "{{ 1 if true else is_state('sensor.temperature', 5) }}",
        "{{ false and states('sensor.temperature') == 5 }}",
        "{{ true or is_state('sensor.temperature', 5) }}",
        "{{ 0 > 1 == (states('sensor.temperature') == 5) }}",
        "{% macro m(five=is_state('sensor.temperature', 5)) %}{{ five }}{% endmacro %}{{ m(true) }}",
        "{% macro m() %}{{ is_state('sensor.temperature', 5) }}{% endmacro %}",
        "{% raw %}{{ states('sensor.temperature') == 5 }}{% endraw %}",
        # `states` or `is_state` is not Home Assistant's here.
        "{% set states = x %}{{ states('sensor.temperature') == 5 }}",
        "{% set is_state = x %}{{ is_state('sensor.temperature', 5) }}",
        "{{ is_state('sensor.temperature', 5) }}{% set is_state = x %}",
        "{% macro m(is_state) %}{{ is_state('sensor.temperature', 5) }}{% endmacro %}{{ m(x) }}",
        "{% from 'x.jinja' import is_state %}{{ is_state('sensor.temperature', 5) }}",
    ],
)
def test_anything_in_between_is_left_alone(template: str) -> None:
    """Test what may hold, or never runs, or is not the state, is not found."""
    assert states_compared_with_numbers_in_template(template) == frozenset()


@pytest.mark.parametrize("name", ["states", "is_state"])
def test_a_name_the_configuration_gives_is_left_alone(name: str) -> None:
    """Test `states` or `is_state` given by the configuration is the configuration's."""
    template = "{{ states('sensor.temperature') == 5 or is_state('sensor.a', 5) }}"
    other = "is_state('sensor.a', 5)" if name == "states" else COMPARED[3:-3]

    assert {
        str(compared)
        for compared in states_compared_with_numbers_in_template(
            template, frozenset({name})
        )
    } == {other}


def test_a_test_is_never_shadowed() -> None:
    """Test `is_state` as a test is Jinja's own, whatever the template calls a name."""
    template = "{% set is_state = x %}{{ 'sensor.temperature' is is_state(5) }}"

    assert {
        str(compared) for compared in states_compared_with_numbers_in_template(template)
    } == {"'sensor.temperature' is is_state(5)"}


def test_the_reading_keeps_the_parts() -> None:
    """Test the reading keeps each comparison in parts, in the order met, once."""
    reading = read_template(
        "{{ true != states('sensor.b') }}{{ is_state(x, [1, -2.5]) }}"
        "{{ true != states('sensor.b') }}"
    )

    assert reading.compared_with_numbers == (
        StateComparedWithNumber(
            StateLookup.CALLED,
            "sensor.b",
            literal=True,
            operator="!=",
            value="true",
            value_first=True,
        ),
        StateComparedWithNumber(
            StateLookup.IS_STATE,
            "x",
            literal=False,
            operator="",
            value="[1, -2.5]",
        ),
    )


def test_a_configuration_is_read_with_its_given_names() -> None:
    """Test every template of a configuration is read, with what it is given."""
    config = {"actions": [{"event": "x", "event_data": {"a": COMPARED}}]}

    assert {
        str(compared)
        for compared in states_compared_with_numbers_in_configuration(config)
    } == {"states('sensor.temperature') == 5"}
    assert (
        states_compared_with_numbers_in_configuration(config, frozenset({"states"}))
        == frozenset()
    )


def test_reading_a_long_chain_stays_linear() -> None:
    """Test finding states compared with numbers in 2000 comparisons stays linear.

    Counted in steps, not timed: each operator is looked at once, and each
    side of it in a fixed number of steps. Twice the comparisons, about
    twice the steps.
    """

    def steps(count: int) -> int:
        template = (
            "{{ "
            + " or ".join(
                f"states('sensor.room_{index}') == {index} or "
                f"states.sensor.room_{index}.state in [{index}, true] or "
                f"is_state('sensor.room_{index}', {index})"
                for index in range(count)
            )
            + " }}"
        )
        taken = 0
        bare_state = template_reading._Reader._bare_state  # noqa: SLF001

        def counted(reader: object, *args: object) -> Any:
            nonlocal taken
            taken += 1
            return bare_state(reader, *args)  # type: ignore[arg-type]

        with patch.object(template_reading._Reader, "_bare_state", counted):  # noqa: SLF001
            reading = read_template(template)

        assert len(reading.compared_with_numbers) == 3 * count
        return taken

    assert steps(2000) <= 2.1 * steps(1000)


@pytest.mark.parametrize(
    "scope", ["{% for x in y %}{}{% endfor %}", "{% with x=1 %}{}{% endwith %}"]
)
def test_a_long_chain_in_a_scope_is_read(scope: str) -> None:
    """Test a chain of 2000 `or` in a scope is read, without recursion."""
    chain = " or ".join(["x"] * 2000)
    template = scope.replace("{}", f"{{{{ {chain} or is_state('a.b', 1) }}}}")

    assert {
        str(compared) for compared in states_compared_with_numbers_in_template(template)
    } == {"is_state('a.b', 1)"}


# What of an automation or a script is read.


def _event(value: Any) -> dict[str, Any]:
    """Return a step firing an event with a value."""
    return {"event": "x", "event_data": {"value": value}}


def _condition(enabled: str) -> dict[str, Any]:
    """Return a condition that holds, switched by a templated `enabled`."""
    return {"condition": "template", "value_template": "{{ true }}", "enabled": enabled}


@pytest.mark.parametrize(
    "config",
    [
        {"actions": [_event(COMPARED)]},
        {"actions": [{"variables": {"a": COMPARED}}]},
        {"conditions": [COMPARED]},
        {"conditions": [{"condition": "template", "value_template": COMPARED}]},
        {"triggers": [{"trigger": "template", "value_template": COMPARED}]},
        {
            "triggers": [
                {"trigger": "event", "event_type": "a", "variables": {"a": COMPARED}}
            ]
        },
        {"actions": [{"wait_template": COMPARED}]},
        {"actions": [{"repeat": {"until": [COMPARED], "sequence": []}}]},
        {"sequence": [{"choose": [{"conditions": COMPARED, "sequence": []}]}]},
        # The `enabled` of a step, a condition step too, rendered with the run.
        {"actions": [{"event": "x", "enabled": COMPARED}]},
        {"actions": [_condition(COMPARED)]},
        {"actions": [{"parallel": [{"event": "x", "enabled": COMPARED}]}]},
    ],
)
def test_templates_that_render_in_full_are_read(config: dict[str, Any]) -> None:
    """Test the templates Home Assistant renders in its full environment are read."""
    assert states_compared_with_numbers(config) == {"states('sensor.temperature') == 5"}


@pytest.mark.parametrize(
    "config",
    [
        # Disabled, or never rendered.
        {"actions": [{**_event(COMPARED), "enabled": False}]},
        {"description": COMPARED, "actions": []},
        # Rendered in a limited environment, without `states`.
        {"trigger_variables": {"a": COMPARED}},
        {"triggers": [{"trigger": "event", "event_type": COMPARED}]},
        # Given by the configuration.
        {"variables": {"states": "{{ 1 }}"}, "actions": [_event(COMPARED)]},
        {
            "actions": [
                {"action": "a.b", "response_variable": "is_state"},
                _event("{{ is_state('a.b', 1) }}"),
            ]
        },
        {"fields": {"states": {}}, "sequence": [_event(COMPARED)]},
        # Fixed.
        {"actions": [_event(FIXED)]},
        # The `enabled` of a trigger or of a condition, rendered limited.
        {"triggers": [{"trigger": "event", "event_type": "a", "enabled": COMPARED}]},
        {"conditions": [_condition(COMPARED)]},
        {"actions": [{"if": [_condition(COMPARED)], "then": []}]},
        {"actions": [{"condition": "and", "conditions": [_condition(COMPARED)]}]},
        {"actions": [{"repeat": {"while": [_condition(COMPARED)], "sequence": []}}]},
        {
            "actions": [
                {"choose": [{"conditions": [_condition(COMPARED)], "sequence": []}]}
            ]
        },
        # The `enabled` of a branch of a `parallel`, never rendered.
        {"actions": [{"parallel": [{"sequence": [], "enabled": COMPARED}]}]},
    ],
)
def test_templates_left_out(config: dict[str, Any]) -> None:
    """Test what is never rendered, or not in full, or given a value, is left out."""
    assert states_compared_with_numbers(config) == set()


def test_before_2026_11_the_enabled_of_a_step_is_left_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a step's `enabled` is not read before Home Assistant 2026.11.

    Those render it in a limited environment, without the run variables.
    """
    config = {"actions": [{"event": "x", "enabled": COMPARED}, _condition(COMPARED)]}
    assert states_compared_with_numbers(config) == {"states('sensor.temperature') == 5"}

    monkeypatch.setattr(rendered_in_full, "MAJOR_VERSION", 2026)
    monkeypatch.setattr(rendered_in_full, "MINOR_VERSION", 10)
    # A new configuration: what was read from the first one is remembered.
    config = {"actions": [{"event": "x", "enabled": COMPARED}, _condition(COMPARED)]}
    assert states_compared_with_numbers(config) == set()

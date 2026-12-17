"""Tests for finding states used as numbers, as they are.

First the premise, held to a real Home Assistant: a state is text, and text
against a number with one of the operators read raises every time it is
rendered, for an entity that is there and for one that is not. The other
operators do not, or not every time. Then the reader, which finds the state
as it is, straight against a number, and leaves anything in between alone.
"""

# pylint: disable=wrong-import-order,protected-access
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import async_capture_events, async_fire_time_changed
import pytest

from homeassistant.exceptions import TemplateError
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.templates import rendered_in_full
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.states_used_as_numbers import (
    states_used_as_numbers,
)
from custom_components.spook.templates.reading import (
    StateAsNumber,
    StateLookup,
    read_template,
    states_used_as_numbers_in_configuration,
    states_used_as_numbers_in_template,
)
from custom_components.spook.templates.unknown_functions import TEMPLATE_ENVIRONMENT

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

USED = "{{ states('sensor.temperature') > 20 }}"
FIXED = "{{ states('sensor.temperature') | float(0) > 20 }}"

# Every way to get the state as text, of an entity that is there, one whose
# state is no number at all, and one that is not there.
STATES = [
    "states('{entity}')",
    "states('{entity}', rounded=True)",
    "states('{entity}', with_unit=True)",
    "states(entity_id='{entity}')",
    "'{entity}' | states",
    "'{entity}' | states(rounded=True)",
    "states.{entity}.state",
    "states['{entity}'].state",
    "states.{domain}['{object_id}'].state",
    "states['{domain}']['{object_id}'].state",
    "states.{entity}['state']",
]
ENTITIES = ["sensor.temperature", "sensor.window", "sensor.gone"]

# What raises with text on either side, for any text.
RAISING = [
    "{state} > {number}",
    "{state} >= {number}",
    "{state} < {number}",
    "{state} <= {number}",
    "{state} + {number}",
    "{state} - {number}",
    "{state} / {number}",
    "{state} // {number}",
    "{state} ** {number}",
    "{number} > {state}",
    "{number} <= {state}",
    "{number} + {state}",
    "{number} - {state}",
    "{number} / {state}",
]
NUMBERS = ["20", "-20", "21.5", "0"]


async def _set_states(hass: HomeAssistant) -> None:
    """Set the states the premise renders against."""
    hass.states.async_set("sensor.temperature", "21.5", {"unit_of_measurement": "°C"})
    hass.states.async_set("sensor.window", "open")


def _state(shape: str, entity: str) -> str:
    """Return a way to get the state, of one entity."""
    domain, object_id = entity.split(".")
    return shape.format(entity=entity, domain=domain, object_id=object_id)


# The premise, against Home Assistant itself.


@pytest.mark.parametrize("shape", STATES)
@pytest.mark.parametrize("entity", ENTITIES)
async def test_a_state_is_text(hass: HomeAssistant, shape: str, entity: str) -> None:
    """Test every way to get a state gives text, or undefined for one not there.

    `.state` of an entity that is not there is undefined, which raises
    against a number too (see below).
    """
    await _set_states(hass)
    rendered = Template(
        "{{ (" + _state(shape, entity) + ") is string }}", hass
    ).async_render()

    undefined = entity == "sensor.gone" and shape.endswith(("state", "['state']"))
    assert rendered is not undefined


@pytest.mark.parametrize("shape", STATES)
@pytest.mark.parametrize("entity", ENTITIES)
@pytest.mark.parametrize("strict", [False, True])
async def test_home_assistant_raises_on_every_render(
    hass: HomeAssistant, shape: str, entity: str, *, strict: bool
) -> None:
    """Test a state against a number raises, every time, whatever the state."""
    await _set_states(hass)
    for operation in RAISING:
        for number in NUMBERS:
            template = (
                "{{ "
                + operation.format(state=_state(shape, entity), number=number)
                + " }}"
            )
            for _ in range(2):
                with pytest.raises(TemplateError):
                    Template(template, hass).async_render(strict=strict)


async def test_home_assistant_hands_the_operators_to_python(
    hass: HomeAssistant,
) -> None:
    """Test the sandbox intercepts no operator: Python decides, and refuses."""
    Template("{{ 1 }}", hass).async_render()
    environment = hass.data[TEMPLATE_ENVIRONMENT]

    assert environment.intercepted_binops == frozenset()
    assert environment.intercepted_unops == frozenset()


@pytest.mark.parametrize(
    ("template", "rendered"),
    [
        # Text times a whole number repeats the text.
        ("{{ states('sensor.temperature') * 2 }}", "21.521.5"),
        ("{{ 2 * states('sensor.temperature') }}", "21.521.5"),
        # `%` formats the text, and a state may hold what it formats.
        ("{{ states('sensor.format') % 20 }}", 20),
        # Never equal, but no error.
        ("{{ states('sensor.temperature') == 21.5 }}", False),
        ("{{ states('sensor.temperature') != 21.5 }}", True),
        # Text against text.
        ("{{ states('sensor.temperature') > '20' }}", True),
        # Made a number first.
        (FIXED, True),
        ("{{ states('sensor.temperature') | int(0) + 1 }}", 22),
        ("{{ float(states('sensor.temperature')) > 20 }}", True),
        ("{{ states('sensor.gone') | float(0) > 20 }}", False),
        # In a part that never runs.
        ("{{ false and states('sensor.temperature') > 20 }}", False),
        ("{{ 1 if true else states('sensor.temperature') > 20 }}", 1),
        ("{{ 0 > 1 > states('sensor.temperature') }}", False),
        ("{% if false %}{{ states('sensor.temperature') > 20 }}{% endif %}1", 1),
        (
            "{% macro m() %}{{ states('sensor.temperature') > 20 }}{% endmacro %}1",
            1,
        ),
        ("{% raw %}{{ states('sensor.temperature') > 20 }}{% endraw %}", None),
        # `states` is something else here.
        ("{% set states = [5] %}{{ states | first > 2 }}", True),
    ],
)
async def test_home_assistant_does_not_raise_on_what_is_left_out(
    hass: HomeAssistant, template: str, rendered: Any
) -> None:
    """Test what is left out renders, so it is no state used as a number."""
    await _set_states(hass)
    hass.states.async_set("sensor.format", "%d")

    result = Template(template, hass).async_render()
    if rendered is None:
        assert "states('sensor.temperature') > 20" in result
    else:
        assert result == rendered


async def test_an_automation_stops_at_it_every_run(hass: HomeAssistant) -> None:
    """Test an automation never gets past a condition using a state as a number."""
    after = async_capture_events(hass, "spook_after")
    await _set_states(hass)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "triggers": [{"trigger": "event", "event_type": "haunt"}],
                "conditions": [USED],
                "actions": [{"event": "spook_after"}],
            }
        },
    )
    await hass.async_block_till_done()

    for state in ("25", "15", "unknown", "unavailable"):
        hass.states.async_set("sensor.temperature", state)
        hass.bus.async_fire("haunt")
        await hass.async_block_till_done()

    assert not after


@pytest.mark.parametrize(
    "trigger",
    [
        {"trigger": "state", "entity_id": "sensor.window"},
        {"trigger": "numeric_state", "entity_id": "sensor.temperature", "above": 0},
        {
            "trigger": "template",
            "value_template": "{{ is_state('sensor.window', 'closed') }}",
        },
    ],
)
async def test_how_long_a_trigger_holds_renders_in_full(
    hass: HomeAssistant, trigger: dict[str, Any]
) -> None:
    """Test `for` of a trigger gets `states`, which a limited template has not."""
    after = async_capture_events(hass, "spook_after")
    await _set_states(hass)
    hass.states.async_set("sensor.delay", "0")
    hass.states.async_set("sensor.temperature", "-1")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "triggers": [
                    {
                        **trigger,
                        "for": {"seconds": "{{ states('sensor.delay') | int }}"},
                    }
                ],
                "actions": [{"event": "spook_after"}],
            }
        },
    )
    await hass.async_block_till_done()

    hass.states.async_set("sensor.window", "closed")
    hass.states.async_set("sensor.temperature", "21.5")
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
    await hass.async_block_till_done()

    assert len(after) == 1


# The reader.


@pytest.mark.parametrize(
    ("template", "found"),
    [
        (USED, {"states('sensor.temperature') > 20"}),
        (
            '{{ states("sensor.temperature") >= 20 }}',
            {"states('sensor.temperature') >= 20"},
        ),
        (
            "{{ 20 < states('sensor.temperature') }}",
            {"20 < states('sensor.temperature')"},
        ),
        (
            "{{ states('sensor.temperature') <= -5 }}",
            {"states('sensor.temperature') <= -5"},
        ),
        (
            "{{ states('sensor.temperature') > 20.5 }}",
            {"states('sensor.temperature') > 20.5"},
        ),
        ("{{ states('sensor.power') + 1 }}", {"states('sensor.power') + 1"}),
        ("{{ 100 - states('sensor.power') }}", {"100 - states('sensor.power')"}),
        ("{{ states('sensor.power') / 1000 }}", {"states('sensor.power') / 1000"}),
        ("{{ states('sensor.power') // 2 }}", {"states('sensor.power') // 2"}),
        ("{{ states('sensor.power') ** 2 }}", {"states('sensor.power') ** 2"}),
        (
            "{{ states('sensor.temperature', rounded=True) > 20 }}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{{ states(entity_id='sensor.temperature') > 20 }}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{{ 'sensor.temperature' | states > 20 }}",
            {"'sensor.temperature' | states > 20"},
        ),
        (
            "{{ states.sensor.temperature.state > 20 }}",
            {"states.sensor.temperature.state > 20"},
        ),
        (
            "{{ states.sensor['temperature'].state > 20 }}",
            {"states.sensor.temperature.state > 20"},
        ),
        (
            "{{ states['sensor.temperature'].state > 20 }}",
            {"states['sensor.temperature'].state > 20"},
        ),
        (
            "{{ states.sensor.temperature['state'] > 20 }}",
            {"states.sensor.temperature.state > 20"},
        ),
        # Handed in a name, or worked out: the state is text all the same.
        ("{{ states(sensor) > 20 }}", {"states(sensor) > 20"}),
        ("{{ states('sensor.' ~ room) > 20 }}", {"states(...) > 20"}),
        # Each pair of a chain.
        (
            "{{ 0 < states('sensor.temperature') < 30 }}",
            {"0 < states('sensor.temperature')", "states('sensor.temperature') < 30"},
        ),
        (
            "{{ 2 > 1 > states('sensor.temperature') }}",
            {"1 > states('sensor.temperature')"},
        ),
        (
            "{{ -1 < 0 > (states('sensor.temperature') + 1) }}",
            {"states('sensor.temperature') + 1"},
        ),
        (
            "{{ 2 > 1 > (states('sensor.temperature') + 1) }}",
            {"states('sensor.temperature') + 1"},
        ),
        # Wherever the template gets to.
        (
            "{% if states('sensor.temperature') > 20 %}hot{% endif %}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{% if x %}{{ states('sensor.temperature') > 20 }}{% endif %}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{{ x and states('sensor.temperature') > 20 }}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{% set hot = states('sensor.temperature') > 20 %}{{ hot }}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            "{% macro m() %}{{ states('sensor.temperature') > 20 }}{% endmacro %}{{ m() }}",
            {"states('sensor.temperature') > 20"},
        ),
        (
            (
                "{% macro m() %}{{ states('sensor.temperature') > 20 }}{% endmacro %}"
                "{% set f = m | as_function %}{{ f() }}"
            ),
            {"states('sensor.temperature') > 20"},
        ),
        # The default of a parameter a call leaves out.
        (
            "{% macro m(hot=states('sensor.temperature') > 20) %}{{ hot }}{% endmacro %}{{ m() }}",
            {"states('sensor.temperature') > 20"},
        ),
        # Only where it raises: guarded by asking first, it still gets there.
        (
            "{{ states('sensor.temperature') | is_number and states('sensor.temperature') > 20 }}",
            {"states('sensor.temperature') > 20"},
        ),
    ],
)
def test_a_state_used_as_a_number_is_found(template: str, found: set[str]) -> None:
    """Test each shape that raises every time is found, in short."""
    assert {str(used) for used in states_used_as_numbers_in_template(template)} == found


@pytest.mark.parametrize(
    "template",
    [
        # Made a number, or maybe one, in between.
        FIXED,
        "{{ states('sensor.temperature') | float > 20 }}",
        "{{ states('sensor.temperature') | int(0) + 1 }}",
        "{{ float(states('sensor.temperature')) > 20 }}",
        "{{ (states('sensor.temperature') or 0) > 20 }}",
        "{{ states('sensor.temperature') | default(0) > 20 }}",
        "{{ is_number(states('sensor.temperature')) > 0 }}",
        "{% set t = states('sensor.temperature') %}{{ t > 20 }}",
        "{% macro t() %}{{ states('sensor.temperature') }}{% endmacro %}{{ t() > 20 }}",
        "{{ states('sensor.temperature') > 20 | float }}",
        # No number: text, a name, a bool.
        "{{ states('sensor.temperature') > '20' }}",
        "{{ states('sensor.temperature') > limit }}",
        "{{ states('sensor.temperature') > true }}",
        "{{ states('sensor.temperature') ~ 1 }}",
        # Operators that do not raise every time.
        "{{ states('sensor.temperature') * 2 }}",
        "{{ states('sensor.temperature') % 2 }}",
        "{{ states('sensor.temperature') == 20 }}",
        "{{ states('sensor.temperature') != 20 }}",
        "{{ states('sensor.temperature') in [20] }}",
        # Something other than the state.
        "{{ states.sensor.temperature.attributes.value > 20 }}",
        "{{ states.sensor.temperature.last_changed > 20 }}",
        "{{ states['sensor'].state > 20 }}",
        "{{ trigger.to_state.state > 20 }}",
        "{{ x.state > 20 }}",
        "{{ state_attr('sensor.temperature', 'value') > 20 }}",
        # A call Python refuses raises on its own.
        "{{ states() > 20 }}",
        "{{ states('sensor.temperature', nope=1) > 20 }}",
        # In a part that never runs.
        "{% if false %}{{ states('sensor.temperature') > 20 }}{% endif %}",
        "{{ 1 if true else states('sensor.temperature') > 20 }}",
        "{{ false and states('sensor.temperature') > 20 }}",
        "{{ true or states('sensor.temperature') > 20 }}",
        "{{ 0 > 1 > states('sensor.temperature') }}",
        "{{ 0 > 1 > (states('sensor.temperature') + 1) }}",
        "{{ -1 > 0 > (states('sensor.temperature') + 1) }}",
        "{{ states('sensor.a') == 5 == (states('sensor.b') + 1) }}",
        "{% macro m(hot=0 > 1 > (states('sensor.temperature') + 1)) %}{{ hot }}{% endmacro %}{{ m() }}",
        "{% macro m(hot=states('sensor.temperature') > 20) %}{{ hot }}{% endmacro %}{{ m(true) }}",
        "{% macro m(hot=false and states('sensor.temperature') > 20) %}{{ hot }}{% endmacro %}{{ m() }}",
        "{% for x in [] %}{{ states('sensor.temperature') > 20 }}{% endfor %}",
        "{% macro m() %}{{ states('sensor.temperature') > 20 }}{% endmacro %}",
        (
            "{% macro m() %}{{ states('sensor.temperature') > 20 }}{% endmacro %}"
            "{% if false %}{{ m() }}{% endif %}"
        ),
        "{% raw %}{{ states('sensor.temperature') > 20 }}{% endraw %}",
        # `states` is not Home Assistant's here.
        "{% set states = x %}{{ states('sensor.temperature') > 20 }}",
        "{{ states('sensor.temperature') > 20 }}{% set states = x %}",
        "{% for states in x %}{{ states.sensor.temperature.state > 20 }}{% endfor %}",
        "{% macro m(states) %}{{ states('sensor.temperature') > 20 }}{% endmacro %}{{ m(x) }}",
        "{% with states = x %}{{ states['sensor.temperature'].state > 20 }}{% endwith %}",
        "{% from 'x.jinja' import states %}{{ states('sensor.temperature') > 20 }}",
    ],
)
def test_anything_in_between_is_left_alone(template: str) -> None:
    """Test what may be a number, or never runs, or is not the state, is not found."""
    assert states_used_as_numbers_in_template(template) == frozenset()


def test_a_name_the_configuration_gives_is_left_alone() -> None:
    """Test `states` given by the configuration is the configuration's."""
    assert (
        states_used_as_numbers_in_template(USED, frozenset({"states"})) == frozenset()
    )


def test_the_reading_keeps_the_parts() -> None:
    """Test the reading keeps each use in parts, in the order met, once."""
    reading = read_template(
        "{{ 1 + states('sensor.b') }}{{ states.sensor.a.state > -2.5 }}"
        "{{ 1 + states('sensor.b') }}"
    )

    assert reading.used_as_numbers == (
        StateAsNumber(
            StateLookup.CALLED,
            "sensor.b",
            literal=True,
            operator="+",
            number="1",
            number_first=True,
        ),
        StateAsNumber(
            StateLookup.MEMBER,
            "sensor.a",
            literal=True,
            operator=">",
            number="-2.5",
        ),
    )


def test_a_configuration_is_read_with_its_given_names() -> None:
    """Test every template of a configuration is read, with what it is given."""
    config = {"actions": [{"event": "x", "event_data": {"a": USED}}]}

    assert {str(used) for used in states_used_as_numbers_in_configuration(config)} == {
        "states('sensor.temperature') > 20"
    }
    assert (
        states_used_as_numbers_in_configuration(config, frozenset({"states"}))
        == frozenset()
    )


def test_reading_a_long_chain_stays_linear() -> None:
    """Test finding states used as numbers in 2000 comparisons stays linear.

    Counted in steps, not timed: each operator is looked at once, and each
    side of it in a fixed number of steps. Twice the comparisons, about
    twice the steps.
    """

    def steps(count: int) -> int:
        template = (
            "{{ "
            + " or ".join(
                f"states('sensor.room_{index}') > {index} or "
                f"states.sensor.room_{index}.state + 1"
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

        assert len(reading.used_as_numbers) == 2 * count
        return taken

    assert steps(2000) <= 2.1 * steps(1000)


@pytest.mark.parametrize(
    "scope", ["{% for x in y %}{}{% endfor %}", "{% with x=1 %}{}{% endwith %}"]
)
def test_a_long_chain_in_a_scope_is_read(scope: str) -> None:
    """Test a chain of 2000 `or` in a scope is read, without recursion."""
    chain = " or ".join(["x"] * 2000)
    template = scope.replace("{}", f"{{{{ {chain} or states('a.b') > 1 }}}}")

    assert {str(used) for used in states_used_as_numbers_in_template(template)} == {
        "states('a.b') > 1"
    }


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
        {"actions": [_event(USED)]},
        {"actions": [{"variables": {"a": USED}}]},
        {"conditions": [USED]},
        {"conditions": [{"condition": "template", "value_template": USED}]},
        {"triggers": [{"trigger": "template", "value_template": USED}]},
        {
            "triggers": [
                {"trigger": "event", "event_type": "a", "variables": {"a": USED}}
            ]
        },
        {"actions": [{"wait_template": USED}]},
        {
            "triggers": [
                {
                    "trigger": "numeric_state",
                    "entity_id": "sensor.temperature",
                    "above": 20,
                    "for": {"seconds": USED},
                }
            ]
        },
        {
            "actions": [
                {
                    "wait_for_trigger": [
                        {"trigger": "state", "entity_id": "a.b", "for": USED}
                    ]
                }
            ]
        },
        {"actions": [{"repeat": {"until": [USED], "sequence": []}}]},
        {"sequence": [{"choose": [{"conditions": USED, "sequence": []}]}]},
        # The `enabled` of a step, a condition step too, rendered with the run.
        {"actions": [{"event": "x", "enabled": USED}]},
        {"actions": [_condition(USED)]},
        {"actions": [{"parallel": [{"event": "x", "enabled": USED}]}]},
    ],
)
def test_templates_that_render_in_full_are_read(config: dict[str, Any]) -> None:
    """Test the templates Home Assistant renders in its full environment are read."""
    assert states_used_as_numbers(config) == {"states('sensor.temperature') > 20"}


@pytest.mark.parametrize(
    "config",
    [
        # Disabled, or never rendered.
        {"actions": [{**_event(USED), "enabled": False}]},
        {"description": USED, "actions": []},
        # Rendered in a limited environment, without `states`.
        {"trigger_variables": {"a": USED}},
        {"triggers": [{"trigger": "event", "event_type": USED}]},
        {
            "conditions": [
                {
                    "condition": "state",
                    "entity_id": "a.b",
                    "state": "on",
                    "enabled": USED,
                }
            ]
        },
        # Given by the configuration.
        {"variables": {"states": "{{ 1 }}"}, "actions": [_event(USED)]},
        {"actions": [{"action": "a.b", "response_variable": "states"}, _event(USED)]},
        {"fields": {"states": {}}, "sequence": [_event(USED)]},
        # Fixed.
        {"actions": [_event(FIXED)]},
        # The `enabled` of a trigger or of a condition, rendered limited.
        {"triggers": [{"trigger": "event", "event_type": "a", "enabled": USED}]},
        {"conditions": [_condition(USED)]},
        {"actions": [{"if": [_condition(USED)], "then": []}]},
        {"actions": [{"condition": "and", "conditions": [_condition(USED)]}]},
        {"actions": [{"repeat": {"while": [_condition(USED)], "sequence": []}}]},
        {"actions": [{"choose": [{"conditions": [_condition(USED)], "sequence": []}]}]},
        # The `enabled` of a branch of a `parallel`, never rendered.
        {"actions": [{"parallel": [{"sequence": [], "enabled": USED}]}]},
    ],
)
def test_templates_left_out(config: dict[str, Any]) -> None:
    """Test what is never rendered, or not in full, or given a value, is left out."""
    assert states_used_as_numbers(config) == set()


def test_before_2026_11_the_enabled_of_a_step_is_left_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a step's `enabled` is not read before Home Assistant 2026.11.

    Those render it in a limited environment, without the run variables.
    """
    config = {"actions": [{"event": "x", "enabled": USED}, _condition(USED)]}
    assert states_used_as_numbers(config) == {"states('sensor.temperature') > 20"}

    monkeypatch.setattr(rendered_in_full, "MAJOR_VERSION", 2026)
    monkeypatch.setattr(rendered_in_full, "MINOR_VERSION", 10)
    # A new configuration: what was read from the first one is remembered.
    config = {"actions": [{"event": "x", "enabled": USED}, _condition(USED)]}
    assert states_used_as_numbers(config) == set()

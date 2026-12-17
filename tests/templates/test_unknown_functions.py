"""Tests for finding calls of what Home Assistant's templates do not have.

First the premise, held to a real Home Assistant: a call of a name nothing
defines raises every time it is reached, however the template is rendered.
Then the reader, which finds such calls and leaves every name something
gives a value alone, and the environment the names are held against.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
import gc
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_capture_events
import pytest

from homeassistant.exceptions import TemplateError
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
from homeassistant.util.hass_dict import HassKey

from custom_components.spook.templates import rendered_in_full
from custom_components.spook.templates.reading import (
    called_names_in_configuration,
    called_names_in_template,
    read_template,
)
from custom_components.spook.templates.unknown_functions import (
    TEMPLATE_ENVIRONMENT,
    template_globals,
    unknown_template_functions,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# `states` was meant, and `float(x, 0)`.
TYPO = "{{ state('light.hall') }}"
FROM_ANOTHER_LANGUAGE = "{{ float_or(x, 0) }}"

# How often a test fires the trigger of an automation.
FIRED = 2


# The premise, against Home Assistant itself.


@pytest.mark.parametrize(
    "template",
    [
        TYPO,
        FROM_ANOTHER_LANGUAGE,
        # A `default` after the call does not help: the call raises first.
        "{{ state('light.hall') | default('off') }}",
        # Neither does asking about what it returns.
        "{{ state('light.hall') is defined }}",
        # In a branch that runs.
        "{{ state('light.hall') if x else 'off' }}",
    ],
)
@pytest.mark.parametrize("strict", [False, True])
async def test_home_assistant_raises_on_every_render(
    hass: HomeAssistant, template: str, *, strict: bool
) -> None:
    """Test a call of an unknown name raises every time, with variables or not."""
    for variables in ({"x": 1}, {"x": 1, "this": None, "trigger": {"id": "0"}}):
        for _ in range(3):
            with pytest.raises(TemplateError, match="is undefined"):
                Template(template, hass).async_render(variables, strict=strict)


async def test_home_assistant_raises_in_a_limited_template(hass: HomeAssistant) -> None:
    """Test a limited template raises on it too.

    Its environment has every name the full one has, only some of them
    refuse to run: left out here all the same, see `_rendered_in_full`.
    """
    with pytest.raises(TemplateError, match="is undefined"):
        Template(TYPO, hass).async_render({"x": 1}, limited=True)

    limited = hass.data[HassKey("template.environment_limited")]
    assert set(limited.globals) == template_globals(hass)


@pytest.mark.parametrize(
    "template",
    [
        "{% if false %}{{ state('light.hall') }}{% endif %}fine",
        "{{ 'fine' if true else state('light.hall') }}",
        "{{ state('light.hall') if x else 'fine' }}",
    ],
)
async def test_home_assistant_does_not_raise_where_the_call_is_not_reached(
    hass: HomeAssistant, template: str
) -> None:
    """Test a call in a branch that does not run does not raise."""
    assert Template(template, hass).async_render({"x": 0}) == "fine"


@pytest.mark.parametrize(
    "step",
    [
        {"variables": {"value": "{{ state(hall) }}"}},
        {"condition": "template", "value_template": "{{ state(hall) == 'on' }}"},
        {"delay": "{{ state(hall) }}"},
        {"repeat": {"for_each": "{{ state(hall) }}", "sequence": []}},
        # Rendered with the run, from Home Assistant 2026.11.
        {"event": "spook_skipped", "enabled": "{{ state(hall) == 'on' }}"},
        {
            "condition": "template",
            "value_template": "{{ true }}",
            "enabled": "{{ state(hall) == 'on' }}",
        },
    ],
)
async def test_an_automation_stops_at_the_call_every_run(
    hass: HomeAssistant, step: dict[str, Any]
) -> None:
    """Test an automation stops at a step with the call, whatever the run hands it."""
    after = async_capture_events(hass, "spook_after")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "triggers": [{"trigger": "event", "event_type": "haunt"}],
                "actions": [
                    {"variables": {"hall": "{{ trigger.event.data.hall }}"}},
                    step,
                    {"event": "spook_after"},
                ],
            }
        },
    )
    await hass.async_block_till_done()

    for hall in ("light.hall", "light.attic", None):
        hass.bus.async_fire("haunt", {"hall": hall})
        await hass.async_block_till_done()

    assert not after


@pytest.mark.parametrize("enabled", [TYPO, "{{ false }}"])
async def test_a_parallel_branch_never_renders_its_enabled(
    hass: HomeAssistant, enabled: str
) -> None:
    """Test a branch of a `parallel` with a `sequence` of its own ignores its `enabled`.

    The branch becomes a script of its own, handed the template as it is:
    never rendered, so it always runs.
    """
    after = async_capture_events(hass, "spook_after")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "triggers": [{"trigger": "event", "event_type": "haunt"}],
                "actions": [
                    {
                        "parallel": [
                            {"sequence": [{"event": "spook_after"}], "enabled": enabled}
                        ]
                    }
                ],
            }
        },
    )
    await hass.async_block_till_done()

    for _ in range(FIRED):
        hass.bus.async_fire("haunt")
        await hass.async_block_till_done()

    assert len(after) == FIRED


async def test_a_trigger_with_the_call_in_its_variables_never_runs(
    hass: HomeAssistant,
) -> None:
    """Test the variables of a trigger are rendered in full, every time it fires.

    Rendered in a limited environment, `float` would refuse to run as well.
    Home Assistant lets the error out of the trigger, unhandled, every time:
    caught here, where the test would otherwise fail on it.
    """
    after = async_capture_events(hass, "spook_after")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": name,
                    "triggers": [
                        {
                            "trigger": "event",
                            "event_type": "haunt",
                            "variables": {"value": value},
                        }
                    ],
                    "actions": [{"event": "spook_after", "event_data": {"name": name}}],
                }
                for name, value in (("full", "{{ float(1) }}"), ("typo", TYPO))
            ]
        },
    )
    await hass.async_block_till_done()

    loop = asyncio.get_running_loop()
    handler = loop.get_exception_handler()
    raised: list[Any] = []
    loop.set_exception_handler(
        lambda _loop, context: raised.append(context.get("exception"))
    )
    try:
        for _ in range(FIRED):
            hass.bus.async_fire("haunt")
            await hass.async_block_till_done()
        gc.collect()
    finally:
        loop.set_exception_handler(handler)

    assert [event.data["name"] for event in after] == ["full"] * FIRED
    assert len(raised) == FIRED
    assert all(isinstance(error, TemplateError) for error in raised)


async def test_an_event_step_goes_on_without_its_data(hass: HomeAssistant) -> None:
    """Test an event step logs the failed template, and fires without that data.

    The one step that does not stop: what it was told to send never arrives.
    """
    fired = async_capture_events(hass, "spook_during")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "triggers": [{"trigger": "event", "event_type": "haunt"}],
                "actions": [
                    {
                        "event": "spook_during",
                        "event_data": {"value": TYPO},
                    },
                ],
            }
        },
    )
    await hass.async_block_till_done()

    hass.bus.async_fire("haunt")
    await hass.async_block_till_done()

    assert [event.data for event in fired] == [{}]


# The reader.


@pytest.mark.parametrize(
    ("template", "called"),
    [
        (TYPO, {"state"}),
        (FROM_ANOTHER_LANGUAGE, {"float_or"}),
        ("{{ states('sensor.load') | float_or(0) }}", {"states"}),
        ("{% if x %}{{ nope() }}{% endif %}", {"nope"}),
        ("{{ nope() if x else 0 }}", {"nope"}),
        # A call block calls the macro it names.
        ("{% call nope() %}x{% endcall %}", {"nope"}),
        # Calling it from a macro fails just the same.
        ("{% macro m() %}{{ nope() }}{% endmacro %}{{ m() }}", {"nope"}),
    ],
)
def test_a_called_name_is_found(template: str, called: set[str]) -> None:
    """Test a bare name called is found, whatever it is."""
    assert called_names_in_template(template) == called


@pytest.mark.parametrize(
    "template",
    [
        # Given a value by the template itself.
        "{% set f = x %}{{ f() }}",
        "{{ f() }}{% set f = x %}",
        "{% macro f() %}{% endmacro %}{{ f() }}",
        "{% from 'tools.jinja' import f %}{{ f() }}",
        "{% from 'tools.jinja' import tool as f %}{{ f() }}",
        "{% import 'tools.jinja' as tools %}{{ tools.f() }}",
        "{% for f in xs %}{{ f() }}{% endfor %}",
        "{% for a, f in xs %}{{ f() }}{% endfor %}",
        "{% with f = x %}{{ f() }}{% endwith %}",
        "{% macro m(f) %}{{ f() }}{% endmacro %}",
        "{% macro m(f=x) %}{{ f() }}{% endmacro %}",
        "{% call(f) m() %}{{ f() }}{% endcall %}{% macro m() %}{% endmacro %}",
        "{% set ns = x %}{{ ns.f() }}",
        # Given by Jinja where it is written.
        "{% macro m() %}{{ caller() }}{% endmacro %}",
        "{% for x in xs recursive %}{{ loop(x) }}{% endfor %}",
        # Guarded.
        "{% if f is defined %}{{ f() }}{% endif %}",
        "{% if f is not undefined %}{{ f() }}{% endif %}",
        "{{ f() if f is callable }}",
        "{{ f is defined and f() }}",
        "{{ f | default(none) }}{{ f() }}",
        "{{ (f | d(g))() }}",
        # Not a bare name.
        "{{ x.f() }}",
        "{{ x['f']() }}",
        "{{ x | f }}",
        "{{ x is f }}",
        # Never runs.
        "{% if false %}{{ f() }}{% endif %}",
        "{% macro m() %}{{ f() }}{% endmacro %}",
        "{{ 0 if true else f() }}",
        "{{ false and f() }}",
        # Text, rendered by somebody else later.
        "{% raw %}{{ f() }}{% endraw %}",
        # Cannot be read at all: Home Assistant refuses it itself.
        "{{ f( }}",
    ],
)
def test_a_name_given_a_value_is_left_alone(template: str) -> None:
    """Test a name the template gives a value, or guards, is not found."""
    assert called_names_in_template(template) == frozenset()


# Macros run where they are called from code that runs.

_BROKEN = "{% macro m() %}{{ nope() }}{% endmacro %}"


@pytest.mark.parametrize(
    "template",
    [
        f"{_BROKEN}{{{{ m() }}}}",
        f"{_BROKEN}{{% if x %}}{{{{ m() }}}}{{% endif %}}",
        # Through another macro that is called, however many steps away.
        f"{_BROKEN}{{% macro u() %}}{{{{ m() }}}}{{% endmacro %}}{{{{ u() }}}}",
        (
            f"{_BROKEN}{{% macro u() %}}{{{{ m() }}}}{{% endmacro %}}"
            "{% macro v() %}{{ u() }}{% endmacro %}{{ v() }}"
        ),
        # As the macro of a call block.
        f"{_BROKEN}{{% call m() %}}x{{% endcall %}}",
        # As a function, by an alias or straight away.
        f"{_BROKEN}{{% set f = m | as_function %}}{{{{ f() }}}}",
        f"{_BROKEN}{{{{ (m | as_function)() }}}}",
        f"{_BROKEN}{{% set run = m %}}{{{{ run() }}}}",
        f"{_BROKEN}{{% set run = m %}}{{% set again = run %}}{{{{ again() }}}}",
    ],
)
def test_what_a_macro_that_runs_calls_is_found(template: str) -> None:
    """Test a call in a macro counts when the macro is called from code that runs."""
    assert called_names_in_template(template) == {"nope"}


@pytest.mark.parametrize(
    "template",
    [
        _BROKEN,
        f"{_BROKEN}{{% if false %}}{{{{ m() }}}}{{% endif %}}",
        f"{_BROKEN}{{{{ 0 if true else m() }}}}",
        # Only called from a macro nobody calls, or from each other.
        f"{_BROKEN}{{% macro u() %}}{{{{ m() }}}}{{% endmacro %}}",
        (
            "{% macro a() %}{{ b() }}{{ nope() }}{% endmacro %}"
            "{% macro b() %}{{ a() }}{% endmacro %}"
        ),
        # An alias that is never called.
        f"{_BROKEN}{{% set f = m | as_function %}}",
        f"{_BROKEN}{{% set run = m %}}",
        # A macro defined in a scope of its own is gone outside of it: the
        # name is Home Assistant's again there. Inside it, it is not followed.
        (
            "{% with x=1 %}{% macro dict() %}{{ nope() }}{% endmacro %}{% endwith %}"
            "{{ dict() }}"
        ),
        "{% with x=1 %}{% macro m() %}{{ nope() }}{% endmacro %}{{ m() }}{% endwith %}",
        # The body of a call block runs when its macro calls `caller`.
        "{% macro m() %}{% endmacro %}{% call m() %}{{ nope() }}{% endcall %}",
    ],
)
def test_what_a_macro_that_never_runs_calls_is_left_alone(template: str) -> None:
    """Test a call in a macro nothing that runs calls is not found."""
    assert called_names_in_template(template) == frozenset()


def test_a_call_block_body_counts_when_its_macro_calls_caller() -> None:
    """Test the body of a call block runs when the macro it calls calls `caller`."""
    assert called_names_in_template(
        "{% macro m() %}{{ caller() }}{% endmacro %}"
        "{% call m() %}{{ nope() }}{% endcall %}"
    ) == {"nope"}


_CALLS_CALLER = "{% macro m() %}{{ caller() }}{% endmacro %}"


def test_each_call_block_runs_on_its_own() -> None:
    """Test a block that runs does not make another of the same macro run."""
    unused = "{% macro unused() %}{% call m() %}{{ nope() }}{% endcall %}{% endmacro %}"

    assert (
        called_names_in_template(
            f"{_CALLS_CALLER}{unused}{{% call m() %}}ok{{% endcall %}}"
        )
        == frozenset()
    )
    assert called_names_in_template(f"{_CALLS_CALLER}{unused}{{{{ unused() }}}}") == {
        "nope"
    }


@pytest.mark.parametrize(
    "template",
    [
        # A parameter, a loop, a `with` or a `set` by the name of the macro.
        f"{_BROKEN}{{% macro run(m) %}}{{{{ m() }}}}{{% endmacro %}}{{{{ run(dict) }}}}",
        f"{_BROKEN}{{% for m in [dict] %}}{{{{ m() }}}}{{% endfor %}}",
        f"{_BROKEN}{{% with m = dict %}}{{{{ m() }}}}{{% endwith %}}",
        f"{_BROKEN}{{% if x %}}{{% set m = dict %}}{{% endif %}}{{{{ m() }}}}",
        # The same for a name a `set` handed the macro.
        f"{_BROKEN}{{% set run = m %}}{{% for run in [dict] %}}{{{{ run() }}}}{{% endfor %}}",
        (
            f"{_BROKEN}{{% set run = m | as_function %}}"
            "{% macro u(run) %}{{ run() }}{% endmacro %}{{ u(dict) }}"
        ),
        # Set again to something else, or set where it may not hold.
        f"{_BROKEN}{{% set run = m %}}{{% set run = dict %}}{{{{ run() }}}}",
        f"{_BROKEN}{{% if x %}}{{% set run = m %}}{{% endif %}}{{{{ run() }}}}",
        (
            f"{_BROKEN}{{% for i in xs %}}{{% set run = m %}}"
            "{{ run() }}{% endfor %}"
        ),
        # And for the macro of a call block.
        (
            f"{_CALLS_CALLER}{{% for m in [dict] %}}"
            "{% call m() %}{{ nope() }}{% endcall %}{% endfor %}"
        ),
    ],
)
def test_a_name_that_may_be_something_else_runs_no_macro(template: str) -> None:
    """Test a call by a name the template also gives another value runs no macro."""
    assert called_names_in_template(template) == frozenset()


@pytest.mark.parametrize(
    "template",
    [
        f"{_BROKEN}{{% macro run(f) %}}{{{{ m() }}}}{{% endmacro %}}{{{{ run(dict) }}}}",
        f"{_BROKEN}{{% for f in [dict] %}}{{{{ m() }}}}{{% endfor %}}",
        f"{_BROKEN}{{% set run = m %}}{{{{ run() }}}}",
    ],
)
def test_a_name_that_is_only_the_macro_runs_it(template: str) -> None:
    """Test other names given around the call do not keep the macro from running."""
    assert called_names_in_template(template) == {"nope"}


@pytest.mark.parametrize(
    ("call", "called"),
    [
        # Left out, so the default runs.
        ("m()", {"nope"}),
        ("m(1)", {"nope"}),
        ("m(1, z=2)", {"nope"}),
        # Handed over, so it never does.
        ("m(1, 2)", set()),
        ("m(y=2)", set()),
        ("m(1, y=2)", set()),
        # Could be handed over by what is spread into it.
        ("m(*xs)", set()),
        ("m(**kw)", set()),
    ],
)
def test_a_default_runs_when_a_call_leaves_it_out(call: str, called: set[str]) -> None:
    """Test a parameter's default is read for a call that leaves it out."""
    template = (
        "{% macro m(x=1, y=nope(), z=0) %}{{ x }}{{ y }}{% endmacro %}"
        f"{{{{ {call} }}}}"
    )
    assert called_names_in_template(template) == called


def test_a_default_of_a_macro_that_never_runs_is_left_alone() -> None:
    """Test a default runs only for a call that runs."""
    assert (
        called_names_in_template(
            "{% macro m(y=nope()) %}{% endmacro %}{% if false %}{{ m() }}{% endif %}"
        )
        == frozenset()
    )


@pytest.mark.parametrize(
    "template",
    [
        (
            "{% macro m(caller=nope()) %}{{ caller() }}{% endmacro %}"
            "{% call m() %}ok{% endcall %}"
        ),
        "{% macro m(returns=nope()) %}x{% endmacro %}{{ (m | as_function)() }}",
    ],
)
def test_a_default_the_caller_hands_over_itself_is_left_alone(template: str) -> None:
    """Test a call block hands over `caller` and `as_function` `returns`."""
    assert called_names_in_template(template) == frozenset()


def test_a_name_the_configuration_gives_is_left_alone() -> None:
    """Test a name handed in as shadowed is the configuration's."""
    assert called_names_in_template(TYPO, frozenset({"state"})) == frozenset()


def test_the_reading_says_what_it_calls() -> None:
    """Test the reading lists the names in the order they are met, once."""
    assert read_template("{{ b() }}{{ a() }}{{ b() }}").called == ("b", "a")


def test_a_configuration_is_read_with_its_given_names() -> None:
    """Test every template of a configuration is read, with what it is given."""
    config = {
        "variables": {"state": "{{ 'on' }}"},
        "actions": [{"event": "x", "event_data": {"a": TYPO, "b": "{{ nope() }}"}}],
    }

    assert called_names_in_configuration(config) == {"state", "nope"}
    assert called_names_in_configuration(config, frozenset({"state"})) == {"nope"}


# What Home Assistant has, asked at the time of the look.


async def test_globals_are_those_of_the_running_environment(
    hass: HomeAssistant,
) -> None:
    """Test the names are the environment's, made if nothing rendered yet."""
    assert TEMPLATE_ENVIRONMENT not in hass.data

    names = template_globals(hass)

    environment = hass.data[TEMPLATE_ENVIRONMENT]
    assert names == set(environment.globals)
    assert {"states", "float", "range", "namespace", "lipsum"} <= names
    assert "state" not in names

    # The very environment Home Assistant renders a template in.
    Template("{{ 1 }}", hass).async_render()
    assert hass.data[TEMPLATE_ENVIRONMENT] is environment


async def test_a_function_added_while_running_counts(hass: HomeAssistant) -> None:
    """Test a function an integration adds later is known from then on."""
    config = {"actions": [{"event": "x", "event_data": {"a": "{{ spooky(1) }}"}}]}
    assert unknown_template_functions(hass, config) == {"spooky"}

    hass.data[TEMPLATE_ENVIRONMENT].globals["spooky"] = lambda value: value

    assert unknown_template_functions(hass, config) == set()
    assert Template("{{ spooky(1) }}", hass).async_render() == 1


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
        {"actions": [_event(TYPO)]},
        {"actions": [{"variables": {"a": TYPO}}]},
        {"conditions": [TYPO]},
        {"conditions": [{"condition": "template", "value_template": TYPO}]},
        {"triggers": [{"trigger": "template", "value_template": TYPO}]},
        {"trigger": [{"platform": "template", "value_template": TYPO}]},
        {"triggers": [{"triggers": [{"trigger": "template", "value_template": TYPO}]}]},
        {
            "actions": [
                {"wait_for_trigger": [{"trigger": "template", "value_template": TYPO}]}
            ]
        },
        {"actions": [{"if": [TYPO], "then": [], "enabled": True}]},
        # How long a trigger has to hold, rendered in full.
        {"triggers": [{"trigger": "state", "entity_id": "a.b", "for": TYPO}]},
        {
            "actions": [
                {
                    "wait_for_trigger": [
                        {
                            "trigger": "state",
                            "entity_id": "a.b",
                            "for": {"seconds": TYPO},
                        }
                    ]
                }
            ]
        },
        # The variables of a trigger, rendered in full each time it fires.
        {
            "triggers": [
                {"trigger": "event", "event_type": "a", "variables": {"a": TYPO}}
            ]
        },
        {
            "triggers": [
                {
                    "triggers": [
                        {
                            "trigger": "event",
                            "event_type": "a",
                            "variables": {"a": TYPO},
                        }
                    ]
                }
            ]
        },
        {
            "actions": [
                {
                    "wait_for_trigger": [
                        {
                            "trigger": "event",
                            "event_type": "a",
                            "variables": {"a": TYPO},
                        }
                    ]
                }
            ]
        },
        {"actions": [{"repeat": {"for_each": TYPO, "sequence": []}}]},
        {"sequence": [{"choose": [{"conditions": TYPO, "sequence": []}]}]},
        # The `enabled` of a step, a condition step too, rendered with the run.
        {"actions": [{"event": "x", "enabled": TYPO}]},
        {"actions": [_condition(TYPO)]},
        {"actions": [{"parallel": [{"event": "x", "enabled": TYPO}]}]},
    ],
)
async def test_templates_that_render_in_full_are_read(
    hass: HomeAssistant, config: dict[str, Any]
) -> None:
    """Test the templates Home Assistant renders in its full environment are read."""
    assert unknown_template_functions(hass, config) == {"state"}


@pytest.mark.parametrize(
    "config",
    [
        # Disabled, or never rendered.
        {"actions": [{**_event(TYPO), "enabled": False}]},
        {"description": TYPO, "actions": []},
        {"fields": {"a": {"description": TYPO}}, "sequence": []},
        # Rendered in a limited environment.
        {"trigger_variables": {"a": TYPO}},
        {"triggers": [{"trigger": "event", "event_type": TYPO}]},
        {"triggers": [{"trigger": "time", "at": TYPO}]},
        {
            "triggers": [
                {"trigger": "template", "value_template": "{{ 1 }}", "enabled": TYPO}
            ]
        },
        {
            "conditions": [
                {
                    "condition": "state",
                    "entity_id": "a.b",
                    "state": "on",
                    "enabled": TYPO,
                }
            ]
        },
        {
            "actions": [
                {"wait_for_trigger": [{"trigger": "event", "event_data": {"a": TYPO}}]}
            ]
        },
        # Given by the configuration, or by Home Assistant to every run.
        {"variables": {"state": "{{ 1 }}"}, "actions": [_event(TYPO)]},
        {"actions": [{"action": "a.b", "response_variable": "state"}, _event(TYPO)]},
        {"fields": {"state": {}}, "sequence": [_event(TYPO)]},
        {"actions": [_event("{{ trigger() }} {{ this() }} {{ repeat() }}")]},
        {"actions": [_event("{{ wait() }} {{ context() }}")]},
        # The `enabled` of a condition in the actions, rendered limited.
        {"actions": [{"if": [_condition(TYPO)], "then": []}]},
        {"actions": [{"condition": "and", "conditions": [_condition(TYPO)]}]},
        {"actions": [{"repeat": {"while": [_condition(TYPO)], "sequence": []}}]},
        {"actions": [{"choose": [{"conditions": [_condition(TYPO)], "sequence": []}]}]},
        # The `enabled` of a branch of a `parallel`, never rendered.
        {"actions": [{"parallel": [{"sequence": [], "enabled": TYPO}]}]},
    ],
)
async def test_templates_left_out(hass: HomeAssistant, config: dict[str, Any]) -> None:
    """Test what is never rendered, or not in full, or given a value, is left out."""
    assert unknown_template_functions(hass, config) == set()


async def test_before_2026_11_the_enabled_of_a_step_is_left_out(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a step's `enabled` is not read before Home Assistant 2026.11.

    Those render it in a limited environment, without the run variables.
    """
    config = {"actions": [{"event": "x", "enabled": TYPO}, _condition(TYPO)]}
    assert unknown_template_functions(hass, config) == {"state"}

    monkeypatch.setattr(rendered_in_full, "MAJOR_VERSION", 2026)
    monkeypatch.setattr(rendered_in_full, "MINOR_VERSION", 10)
    # A new configuration: what was read from the first one is remembered.
    config = {"actions": [{"event": "x", "enabled": TYPO}, _condition(TYPO)]}
    assert unknown_template_functions(hass, config) == set()


@pytest.mark.parametrize(
    "scope", ["{% for x in y %}{}{% endfor %}", "{% with x=1 %}{}{% endwith %}"]
)
def test_a_long_chain_in_a_scope_is_read(scope: str) -> None:
    """Test finding the scoped macros does not recurse into a long chain.

    A chain of 2000 `or` is 2000 levels deep, which `Node.find_all` cannot
    walk. The template is still read, and the call in it found.
    """
    chain = " or ".join(["x"] * 2000)
    template = scope.replace("{}", f"{{{{ {chain} or nope() }}}}")

    assert called_names_in_template(template) == {"nope"}

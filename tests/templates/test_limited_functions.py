"""Tests for finding what limited templates use that they may not.

First the premise, held to a real Home Assistant: in each part it renders
in its limited environment, a call, a filter or a test it refuses raises
every time, and what goes wrong then depends on the part. What it allows
works. Then what Home Assistant refuses, asked of the environment itself,
and the reader, which finds those uses where they are rendered limited.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_capture_events, async_fire_time_changed
import pytest

from homeassistant.exceptions import TemplateError
from homeassistant.helpers import template as template_helper
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.templates.limited_functions import (
    LIMITED_TEMPLATE_ENVIRONMENT,
    limited_template_functions,
    refused_in_limited_templates,
)
from custom_components.spook.templates.rendered_in_full import (
    names_given_when_set_up,
    rendered_limited,
)
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.reading import FunctionUse, read_template

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Looks up the home: refused in a limited template.
REFUSED = "{{ states('input_text.event') }}"
# Works in any template.
ALLOWED = "{{ 'haunt' ~ ('1' | int(0) + 1 - 2) | string | replace('0', '') }}"

EVENT = {"trigger": "event", "event_type": "haunt"}

# How often a test fires the trigger of an automation.
FIRED = 2


async def _set_up(hass: HomeAssistant, **config: Any) -> list[Any]:
    """Set up the haunted automation, and return the runs it makes."""
    runs = async_capture_events(hass, "spook_ran")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "haunted",
                "alias": "Haunted",
                "triggers": [EVENT],
                "actions": [{"event": "spook_ran"}],
                **config,
            }
        },
    )
    await hass.async_block_till_done()
    return runs


async def _haunt(hass: HomeAssistant, times: int = FIRED) -> None:
    """Fire the event the triggers wait for, a few times."""
    for _ in range(times):
        hass.bus.async_fire("haunt")
        await hass.async_block_till_done()


# The premise, against Home Assistant itself.


@pytest.mark.parametrize(
    ("template", "name"),
    [
        (REFUSED, "states"),
        ("{{ 'input_text.event' | states }}", "states"),
        ("{{ 'input_text.event' is has_value }}", "has_value"),
        ("{{ now() }}", "now"),
        ("{{ ['a.b'] | map('states') | list }}", "states"),
        ("{{ ['a.b'] | select('is_state', 'on') | list }}", "is_state"),
        # The stand-in is a plain function: two steps deep reads nothing.
        ("{{ states.input_text.event }}", "states"),
        ("{{ states['input_text.event'].state }}", "states"),
        ("{{ states.input_text.event.state is defined }}", "states"),
    ],
)
async def test_a_limited_template_raises_every_render(
    hass: HomeAssistant, template: str, name: str
) -> None:
    """Test a refused call, filter or test raises in a limited template, every time."""
    refused = (
        f"Use of '{name}' is not supported in limited"
        if "states." not in template and "states[" not in template
        else "'function object' has no attribute"
    )
    for _ in range(2):
        with pytest.raises(TemplateError, match=refused):
            Template(template, hass).async_render(limited=True)

    # Rendered in full, it works.
    Template(template, hass).async_render()


@pytest.mark.parametrize(
    ("template", "rendered"),
    [
        (ALLOWED, "haunt"),
        ("{{ 1 + 1 }}", 2),
        ("{{ '5' | int }}", 5),
        ("{{ 'a' is string }}", True),
        # Read one step deep, the stand-in gives nothing.
        ("{{ states.input_text is defined }}", False),
        ("{{ states['input_text.event'] is defined }}", False),
        # Never reached.
        ("{{ 1 if true else states('a.b') }}", 1),
        ("{% if false %}{{ now() }}{% endif %}2", 2),
    ],
)
async def test_a_limited_template_renders_what_it_allows(
    hass: HomeAssistant, template: str, rendered: Any
) -> None:
    """Test what the limited environment allows, or never gets to, renders."""
    assert Template(template, hass).async_render(limited=True) == rendered


async def test_the_trigger_variables_set_up_no_trigger(hass: HomeAssistant) -> None:
    """Test a refused call in the trigger variables keeps every trigger from being set up."""
    runs = await _set_up(hass, trigger_variables={"a": REFUSED})

    assert hass.states.get("automation.haunted").state == "on"
    await _haunt(hass)
    assert not runs


async def test_allowed_trigger_variables_set_up_the_triggers(
    hass: HomeAssistant,
) -> None:
    """Test the same automation runs with what a limited template may use."""
    runs = await _set_up(
        hass,
        trigger_variables={"a": ALLOWED, "b": "{{ states.input_text }}"},
        triggers=[{"trigger": "event", "event_type": "{{ a }}"}],
    )

    await _haunt(hass)
    assert len(runs) == FIRED


@pytest.mark.parametrize(
    "trigger",
    [
        {"trigger": "event", "event_type": REFUSED},
        {"trigger": "event", "event_type": "haunt", "event_data": {"a": REFUSED}},
        {"trigger": "event", "event_type": "haunt", "context": {"user_id": REFUSED}},
        {"trigger": "event", "event_type": "haunt", "enabled": "{{ now() != 0 }}"},
        {"trigger": "time", "at": "{{ today_at('10:00') }}"},
    ],
)
async def test_a_trigger_that_renders_a_refused_call_never_fires(
    hass: HomeAssistant, trigger: dict[str, Any]
) -> None:
    """Test such a trigger is never set up, or skipped. The others still are."""
    hass.states.async_set("input_text.event", "haunt")
    runs = await _set_up(
        hass,
        triggers=[trigger, {"trigger": "event", "event_type": "other"}],
    )

    await _haunt(hass)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(days=1))
    await hass.async_block_till_done()
    assert not runs

    hass.bus.async_fire("other")
    await hass.async_block_till_done()
    assert len(runs) == 1


@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_an_mqtt_trigger_with_a_refused_topic_is_not_set_up(
    hass: HomeAssistant, mqtt_mock: Any
) -> None:
    """Test the topic of an MQTT trigger is rendered limited, and fails."""
    runs = await _set_up(
        hass,
        triggers=[
            {"trigger": "mqtt", "topic": "{{ states('input_text.room') }}/motion"},
            EVENT,
        ],
    )

    assert not [
        call
        for call in mqtt_mock.async_subscribe.call_args_list
        if "motion" in str(call)
    ]
    await _haunt(hass, times=1)
    assert len(runs) == 1


async def test_a_condition_in_the_actions_fails_its_step_every_run(
    hass: HomeAssistant,
) -> None:
    """Test a refused call in the `enabled` of a condition in an `if` fails every run."""
    after = async_capture_events(hass, "spook_after")
    runs = await _set_up(
        hass,
        actions=[
            {"event": "spook_ran"},
            {
                "if": [
                    {
                        "condition": "template",
                        "value_template": "{{ true }}",
                        "enabled": "{{ is_state('input_boolean.on', 'on') }}",
                    }
                ],
                "then": [],
            },
            {"event": "spook_after"},
        ],
    )

    await _haunt(hass)
    assert len(runs) == FIRED
    assert not after


async def test_a_condition_step_renders_its_enabled_in_full(
    hass: HomeAssistant,
) -> None:
    """Test a condition step's `enabled` is rendered with the run, in full."""
    runs = await _set_up(
        hass,
        actions=[
            {
                "condition": "template",
                "value_template": "{{ true }}",
                "enabled": "{{ now() is not none }}",
            },
            {"event": "spook_ran"},
        ],
    )

    await _haunt(hass)
    assert len(runs) == FIRED


@pytest.mark.parametrize(("enabled", "ran"), [("on", FIRED), ("off", 0)])
async def test_a_step_renders_its_enabled_in_full(
    hass: HomeAssistant, enabled: str, ran: int
) -> None:
    """Test a step's `enabled` is rendered with the run, in full.

    From Home Assistant 2026.11. It looks up the home, and is handed the
    variables of the run: the step runs, or is skipped, without an error.
    """
    hass.states.async_set("input_boolean.haunted", enabled)
    after = async_capture_events(hass, "spook_after")
    runs = await _set_up(
        hass,
        variables={"haunted": "input_boolean.haunted"},
        actions=[
            {"event": "spook_ran", "enabled": "{{ is_state(haunted, 'on') }}"},
            {"event": "spook_after"},
        ],
    )

    await _haunt(hass)
    assert len(runs) == ran
    assert len(after) == FIRED


async def test_a_condition_of_the_automation_keeps_it_from_being_set_up(
    hass: HomeAssistant,
) -> None:
    """Test a refused call in the `enabled` of an automation's condition: no automation."""
    await _set_up(
        hass,
        conditions=[
            {
                "condition": "template",
                "value_template": "{{ true }}",
                "enabled": "{{ now() is not none }}",
            }
        ],
    )

    assert hass.states.get("automation.haunted") is None


async def test_a_wait_for_a_trigger_it_cannot_set_up_ends_right_away(
    hass: HomeAssistant,
) -> None:
    """Test the wait does not wait when none of its triggers is set up."""
    after = async_capture_events(hass, "spook_after")
    await _set_up(
        hass,
        actions=[
            {"wait_for_trigger": [{"trigger": "event", "event_type": REFUSED}]},
            {"event": "spook_after", "event_data": {"completed": "{{ wait.trigger }}"}},
        ],
    )

    await _haunt(hass, times=1)
    assert len(after) == 1
    assert after[0].data["completed"] is None


# What a lazy filter holds back, and what goes through it.
LAZY = "['a.b'] | map('states')"
GONE_THROUGH = [
    *(
        "{{ " + LAZY + " | " + consuming + " }}"
        for consuming in sorted(template_reading._CONSUMING_FILTERS)  # noqa: SLF001 # pylint: disable=protected-access
    ),
    "{{ " + LAZY + " | unique | select('eq', 'x') | batch(1) | slice(1) | list }}",
    "{{ " + LAZY + " | reject('eq', 'x') | rejectattr('a') | selectattr('a') | list }}",
    *(
        "{{ " + consuming + "(" + LAZY + ") }}"
        for consuming in sorted(template_reading._CONSUMING_FUNCTIONS)  # noqa: SLF001 # pylint: disable=protected-access
    ),
    "{% for x in " + LAZY + " %}{% endfor %}",
    "{{ 'x' in " + LAZY + " }}",
    "{{ 'x' not in " + LAZY + " }}",
]
HELD_BACK = [
    "{{ " + LAZY + " }}",
    "{% set u = " + LAZY + " %}x",
    "{{ " + LAZY + " | string }}",
    "{{ " + LAZY + " | unique | select('eq', 'x') }}",
    "{% macro m(u) %}x{% endmacro %}{{ m(" + LAZY + ") }}",
    # A function that hands back something lazy itself.
    "{{ zip(" + LAZY + ") is defined }}",
]


@pytest.mark.parametrize("template", GONE_THROUGH)
async def test_what_a_lazy_filter_holds_back_runs_when_gone_through(
    hass: HomeAssistant, template: str
) -> None:
    """Test a refused filter `map` runs fails once what it hands back is gone through."""
    with pytest.raises(TemplateError, match="Use of 'states' is not supported"):
        Template(template, hass).async_render(limited=True)


@pytest.mark.parametrize("template", HELD_BACK)
async def test_what_a_lazy_filter_holds_back_never_runs_otherwise(
    hass: HomeAssistant, template: str
) -> None:
    """Test what is not gone through renders: the refused filter never runs."""
    Template(template, hass).async_render(limited=True)


@pytest.mark.parametrize("filter_name", ["count", "length", "last"])
async def test_some_filters_refuse_a_generator_before_going_through(
    hass: HomeAssistant, filter_name: str
) -> None:
    """Test these fail on what a lazy filter hands back, but not on what it holds back."""
    with pytest.raises(TemplateError) as raised:
        Template("{{ " + LAZY + " | " + filter_name + " }}", hass).async_render(
            limited=True
        )
    assert "not supported in limited" not in str(raised.value)


@pytest.mark.parametrize("template", GONE_THROUGH)
def test_what_is_gone_through_is_read(template: str) -> None:
    """Test the reader notes what a lazy filter runs where it is gone through."""
    assert "states" in read_template(template).filtered


@pytest.mark.parametrize(
    "template",
    [
        # More than one argument: `max` and `min` compare them instead.
        "{{ max(" + LAZY + ", 1) }}",
        "{{ min(" + LAZY + ", x) }}",
        # Not Home Assistant's function here.
        "{% set max = x %}{{ max(" + LAZY + ") }}",
        "{% macro m(max) %}{{ max(" + LAZY + ") }}{% endmacro %}{{ m(x) }}",
    ],
)
def test_a_function_that_does_not_go_through_it_is_left_alone(template: str) -> None:
    """Test a call with more arguments, or of a name the template gives, counts nothing."""
    assert "states" not in read_template(template).filtered


async def test_a_function_with_more_arguments_does_not_go_through_it(
    hass: HomeAssistant,
) -> None:
    """Test `max` with two arguments compares them, and never runs `states`."""
    with pytest.raises(TemplateError) as raised:
        Template("{{ max(" + LAZY + ", 1) }}", hass).async_render(limited=True)
    assert "not supported in limited" not in str(raised.value)


@pytest.mark.parametrize("template", HELD_BACK)
def test_what_is_held_back_is_not_read(template: str) -> None:
    """Test the reader leaves alone what a lazy filter runs where it is not gone through."""
    assert "states" not in read_template(template).filtered


# What Home Assistant refuses, asked of its environment.


async def test_the_limited_environment_is_home_assistants(
    hass: HomeAssistant,
) -> None:
    """Test the environment is the one Home Assistant renders limited templates in."""
    assert LIMITED_TEMPLATE_ENVIRONMENT == template_helper._ENVIRONMENT_LIMITED  # noqa: SLF001 # pylint: disable=protected-access
    assert LIMITED_TEMPLATE_ENVIRONMENT not in hass.data

    refused_in_limited_templates(hass)
    environment = hass.data[LIMITED_TEMPLATE_ENVIRONMENT]

    Template("{{ 1 }}", hass).async_render(limited=True)
    assert hass.data[LIMITED_TEMPLATE_ENVIRONMENT] is environment


async def test_what_is_refused_raises_and_nothing_else_is_refused(
    hass: HomeAssistant,
) -> None:
    """Test every name found refused raises as Home Assistant says, by how it is used.

    Held to Home Assistant itself: a change in how it puts its stand-ins in
    place fails here, instead of finding nothing at all.
    """
    refused = refused_in_limited_templates(hass)

    assert {"states", "is_state", "now", "utcnow", "expand"} <= refused[
        FunctionUse.CALLED
    ]
    assert {"states", "expand", "state_attr", "md5"} <= refused[FunctionUse.FILTER]
    assert {"is_state", "has_value"} <= refused[FunctionUse.TEST]

    # Allowed, and so not refused.
    assert (
        not {"float", "int", "range", "max", "as_datetime"}
        & refused[FunctionUse.CALLED]
    )
    assert (
        not {"int", "float", "regex_match", "from_json"} & refused[FunctionUse.FILTER]
    )
    assert not {"is_number", "match", "contains"} & refused[FunctionUse.TEST]

    shapes = {
        FunctionUse.CALLED: "{{{{ {}() }}}}",
        FunctionUse.FILTER: "{{{{ 1 | {} }}}}",
        FunctionUse.TEST: "{{{{ 1 is {} }}}}",
    }
    for use, names in refused.items():
        for name in names:
            with pytest.raises(
                TemplateError, match=f"Use of '{name}' is not supported in limited"
            ):
                Template(shapes[use].format(name), hass).async_render(limited=True)


# What of an automation or a script is read.


def test_a_draft_with_a_platform_that_is_no_text_is_read() -> None:
    """Test a draft is not validated yet, so its platform may be anything."""
    config = {
        "triggers": [
            {"trigger": [], "event_type": "e", "enabled": "y"},
            {"platform": {"a": 1}, "at": "t"},
        ],
        "actions": [],
    }

    assert rendered_limited(config).when_set_up == [{"enabled": "y"}]


def test_what_is_rendered_limited() -> None:
    """Test only what Home Assistant renders limited is read, each part apart."""
    config = {
        "trigger_variables": {"a": "1"},
        "triggers": [
            {"trigger": "event", "event_type": "e", "event_data": {}, "id": "x"},
            {"triggers": [{"platform": "time", "at": "t", "enabled": "y"}]},
            {"trigger": "mqtt", "topic": "m", "payload": "p"},
            {"trigger": "state", "entity_id": "a.b", "for": "f", "enabled": "z"},
            {"trigger": "template", "value_template": "v"},
        ],
        "conditions": [{"condition": "template", "enabled": "c"}],
        "actions": [
            {"condition": "template", "value_template": "v", "enabled": "s"},
            {"if": [{"or": [{"condition": "state", "enabled": "i"}]}], "then": []},
            {"repeat": {"until": [{"condition": "x", "enabled": "u"}]}},
            {"wait_for_trigger": [{"trigger": "event", "event_type": "w"}]},
            {"event": "x", "event_data": {"enabled": "payload"}},
            {"description": "never", "enabled": "step"},
        ],
    }

    limited = rendered_limited(config)

    assert limited.when_set_up == [
        {"a": "1"},
        {"event_type": "e", "event_data": {}},
        {"at": "t", "enabled": "y"},
        {"topic": "m"},
        {"enabled": "z"},
        "c",
    ]
    assert limited.while_running == ["i", "u", {"event_type": "w"}]
    assert names_given_when_set_up(config) == {"a", "this"}


def _wait(trigger: dict[str, Any]) -> dict[str, Any]:
    """Return a step waiting for one trigger."""
    return {"wait_for_trigger": [trigger]}


@pytest.mark.parametrize(
    ("config", "found"),
    [
        ({"trigger_variables": {"a": REFUSED}}, {"states()"}),
        (
            {"triggers": [{"trigger": "event", "event_type": "{{ now() }}"}]},
            {"now()"},
        ),
        (
            {
                "triggers": [
                    {
                        "trigger": "event",
                        "event_type": "a",
                        "event_data": {"b": "{{ 'a.b' | state_attr('c') }}"},
                    }
                ]
            },
            {"| state_attr"},
        ),
        (
            {
                "triggers": [
                    {"triggers": [{**EVENT, "enabled": "{{ 'a.b' is has_value }}"}]}
                ]
            },
            {"is has_value"},
        ),
        (
            {"triggers": [{"platform": "time", "at": "{{ today_at('10:00') }}"}]},
            {"today_at()"},
        ),
        (
            {
                "triggers": [
                    {"trigger": "mqtt", "topic": "{{ x | map('states') | first }}"}
                ]
            },
            {"| states"},
        ),
        (
            {
                "actions": [
                    {
                        "choose": [
                            {
                                "conditions": [
                                    {
                                        "condition": "template",
                                        "value_template": "{{ true }}",
                                        "enabled": "{{ is_state('a.b', 'on') }}",
                                    }
                                ],
                                "sequence": [],
                            }
                        ]
                    }
                ]
            },
            {"is_state()"},
        ),
        (
            {"sequence": [_wait({"trigger": "event", "event_type": "{{ utcnow() }}"})]},
            {"utcnow()"},
        ),
        (
            {"trigger_variables": {"a": "{{ states.sensor.temperature.state }}"}},
            {"states.sensor.temperature"},
        ),
        (
            {"trigger_variables": {"a": "{{ states['sensor.temperature'].state }}"}},
            {"states['sensor.temperature'].state"},
        ),
        (
            {"trigger_variables": {"a": "{{ states[x].state }}"}},
            {"states[...].state"},
        ),
        (
            # Each by how it is used.
            {
                "trigger_variables": {
                    "a": "{{ states('a.b') ~ ('a.b' | states) }}",
                    "b": "{{ x | select('is_state', 'on') | list }}",
                }
            },
            {"states()", "| states", "is is_state"},
        ),
    ],
)
async def test_what_a_limited_template_may_not_use_is_found(
    hass: HomeAssistant, config: dict[str, Any], found: set[str]
) -> None:
    """Test a refused call, filter or test is found where it is rendered limited."""
    assert limited_template_functions(hass, config) == found


@pytest.mark.parametrize(
    "config",
    [
        # Allowed.
        {"trigger_variables": {"a": ALLOWED}},
        {"triggers": [{"trigger": "event", "event_type": ALLOWED}]},
        # Read one step deep, which gives nothing and raises nothing.
        {"trigger_variables": {"a": "{{ states.sensor is defined }}"}},
        {"trigger_variables": {"a": "{{ states['sensor.x'] is defined }}"}},
        # Read deep, of something that is no stand-in.
        {"trigger_variables": {"a": "{{ this.attributes.id }}"}},
        {"trigger_variables": {"b": "{{ 1 }}", "a": "{{ b.c.d }}"}},
        # Refused as a filter, used as a function, or the other way around:
        # `md5` is refused as both; `base64_encode` only as a filter.
        {"trigger_variables": {"a": "{{ base64_encode('x') }}"}},
        {"trigger_variables": {"a": "{{ 'a.b' is is_state_x }}"}},
        # Rendered in full.
        {"triggers": [{**EVENT, "variables": {"a": REFUSED}}]},
        {"triggers": [{"trigger": "template", "value_template": REFUSED}]},
        {"triggers": [{"trigger": "state", "entity_id": "a.b", "for": REFUSED}]},
        {"actions": [{"event": "x", "event_data": {"a": REFUSED}}]},
        {"actions": [{"event": "x", "enabled": "{{ now() is not none }}"}]},
        {
            "actions": [
                {
                    "condition": "template",
                    "value_template": REFUSED,
                    "enabled": "{{ now() is not none }}",
                }
            ]
        },
        # Never runs, or guarded.
        {"trigger_variables": {"a": "{{ 1 if true else states('a.b') }}"}},
        {"trigger_variables": {"a": "{% raw %}{{ now() }}{% endraw %}"}},
        {"trigger_variables": {"a": "{{ now() if now is defined }}"}},
        {"trigger_variables": {"a": "{{ [] | map('states') | list }}"}},
        # Disabled, or never rendered.
        {"triggers": [{**EVENT, "event_data": {"a": REFUSED}, "enabled": False}]},
        {"description": REFUSED, "trigger_variables": {}},
        # A lazy filter whose result is not gone through right there.
        {"trigger_variables": {"a": "{{ ['a.b'] | map('states') }}"}},
        {"trigger_variables": {"a": "{% set u = x | map('states') %}{{ 1 }}"}},
        # Plain data that looks like a condition, rendered in full.
        {"variables": {"sample": {"if": [{"enabled": "{{ now() }}"}]}}},
        {"sequence": [], "variables": {"sample": {"if": [{"enabled": "{{ now() }}"}]}}},
        {
            "actions": [
                {"variables": {"sample": {"if": [{"enabled": "{{ now() }}"}]}}},
                {"event": "x", "event_data": {"or": [{"enabled": "{{ now() }}"}]}},
            ]
        },
        # Given a value.
        {"trigger_variables": {"now": "{{ 1 }}", "a": "{{ now() }}"}},
        {
            "variables": {"now": "{{ 1 }}"},
            "actions": [_wait({"trigger": "event", "event_type": "{{ now() }}"})],
        },
    ],
)
async def test_what_a_limited_template_may_use_is_left_alone(
    hass: HomeAssistant, config: dict[str, Any]
) -> None:
    """Test what is allowed, rendered in full, never runs, or is given a value is left alone."""
    assert limited_template_functions(hass, config) == set()


async def test_a_name_the_actions_give_is_not_given_to_the_triggers(
    hass: HomeAssistant,
) -> None:
    """Test the `variables` of an automation are not the trigger's: rendered after."""
    config = {
        "variables": {"now": "{{ 1 }}"},
        "triggers": [{"trigger": "event", "event_type": "{{ now() }}"}],
    }

    assert limited_template_functions(hass, config) == {"now()"}


def test_the_reading_says_what_it_filters_and_tests() -> None:
    """Test the reading keeps the filters and tests it uses, where it gets to."""
    reading = read_template(
        "{{ x | map('states') | selectattr('a', 'has_value') | list }}"
        "{% if false %}{{ x | expand }}{% endif %}{{ y is is_state('on') }}"
    )

    assert set(reading.filtered) == {"map", "states", "selectattr", "list"}
    assert set(reading.tested) == {"has_value", "is_state"}

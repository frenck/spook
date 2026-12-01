"""Tests for finding the states a configuration names."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.reference_extraction import (
    AttributeValue,
    extract_state_references_from_config,
)
from custom_components.spook.template_reading import (
    ComparedState,
    state_pairs_in_template,
)
from tests.template_configs import shadowing_configs


def _condition(**extra: Any) -> dict[str, Any]:
    """Return a state condition on the kitchen light being On."""
    return {
        "condition": "state",
        "entity_id": "light.kitchen",
        "state": "On",
        **extra,
    }


def _trigger(**extra: Any) -> dict[str, Any]:
    """Return a state trigger on the kitchen light."""
    return {"trigger": "state", "entity_id": "light.kitchen", **extra}


def _compared(*states: str, negative: bool = False) -> set[tuple[str, ComparedState]]:
    """Return states of the kitchen light, named together in one comparison."""
    listed = frozenset(states)
    return {
        ("light.kitchen", ComparedState(state, negative=negative, listed=listed))
        for state in states
    }


PAIR = {("light.kitchen", "On")}
NOT_ON = _compared("On", negative=True)
ON_AND_DIMMED = _compared("On", "Dimmed")
NOT_ON_AND_DIMMED = _compared("On", "Dimmed", negative=True)


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"triggers": [_trigger(to="On")]}, id="to"),
        pytest.param({"triggers": [_trigger(**{"from": "On"})]}, id="from"),
        pytest.param({"triggers": [_trigger(to=["On"])]}, id="list"),
        pytest.param(
            {
                "trigger": [
                    {"platform": "state", "entity_id": "light.kitchen", "to": "On"}
                ]
            },
            id="legacy trigger",
        ),
        pytest.param({"conditions": [_condition()]}, id="condition"),
        pytest.param({"conditions": [_condition(state=["On"])]}, id="condition list"),
        pytest.param(
            {"actions": [{"choose": [{"conditions": [_condition()], "sequence": []}]}]},
            id="choose",
        ),
        pytest.param(
            {"actions": [{"repeat": {"until": [_condition()], "sequence": []}}]},
            id="repeat until",
        ),
        pytest.param({"sequence": [_condition()]}, id="script condition step"),
        pytest.param(
            {"sequence": [{"wait_for_trigger": [_trigger(to="On")]}]},
            id="wait for trigger",
        ),
        pytest.param(
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": "{{ is_state('light.kitchen', 'On') }}",
                    }
                ]
            },
            id="template condition",
        ),
        pytest.param(
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": "{{ states('light.kitchen') == 'On' }}",
                    }
                ]
            },
            id="template comparison",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "action": "notify.notify",
                        "data": {
                            "message": "{{ is_state('light.kitchen', 'On') }}",
                        },
                    }
                ]
            },
            id="template in action data",
        ),
    ],
)
def test_state_references_are_found(config: dict[str, Any]) -> None:
    """Test every place a state can be named is read."""
    assert extract_state_references_from_config(config).pairs == PAIR


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        pytest.param({"triggers": [_trigger(not_to="On")]}, NOT_ON, id="not to"),
        pytest.param({"triggers": [_trigger(not_from="On")]}, NOT_ON, id="not from"),
        pytest.param(
            {"triggers": [_trigger(not_to=["On", "Dimmed"])]},
            NOT_ON_AND_DIMMED,
            id="not to a list",
        ),
        pytest.param(
            {"triggers": [_trigger(to=["On", "Dimmed"])]}, ON_AND_DIMMED, id="to a list"
        ),
        pytest.param(
            {"triggers": [_trigger(**{"from": ["On", "Dimmed"]})]},
            ON_AND_DIMMED,
            id="from a list",
        ),
        pytest.param(
            {"conditions": [_condition(state=["On", "Dimmed"])]},
            ON_AND_DIMMED,
            id="condition list",
        ),
        # A `not` holds when none of its conditions do: each state condition
        # under it, through any `and` and `or`, is held to not be its state.
        pytest.param(
            {"conditions": [{"condition": "not", "conditions": [_condition()]}]},
            NOT_ON,
            id="not",
        ),
        pytest.param(
            {"conditions": [{"condition": "not", "conditions": _condition()}]},
            NOT_ON,
            id="not with one condition",
        ),
        pytest.param({"conditions": [{"not": [_condition()]}]}, NOT_ON, id="not:"),
        pytest.param(
            {"conditions": [{"not": [_condition(state=["On", "Dimmed"])]}]},
            NOT_ON_AND_DIMMED,
            id="not around a list",
        ),
        pytest.param(
            {
                "conditions": [
                    {
                        "condition": "not",
                        "conditions": [
                            {"or": [{"and": [_condition()]}]},
                        ],
                    }
                ]
            },
            NOT_ON,
            id="not around or and and",
        ),
        pytest.param(
            {
                "conditions": [
                    {"condition": "not", "conditions": [{"not": [_condition()]}]}
                ]
            },
            PAIR,
            id="not twice",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "if": [{"not": [_condition()]}],
                        "then": [{"wait_for_trigger": [_trigger(to="On")]}],
                    }
                ]
            },
            NOT_ON | PAIR,
            id="not ends with its conditions",
        ),
        # A template under a `not` is taken as it is written.
        pytest.param(
            {
                "conditions": [
                    {
                        "not": [
                            {
                                "condition": "template",
                                "value_template": "{{ is_state('light.kitchen', 'On') }}",
                            }
                        ]
                    }
                ]
            },
            PAIR,
            id="template under a not",
        ),
    ],
)
def test_state_references_say_how_they_compare(
    config: dict[str, Any], expected: set[tuple[str, ComparedState]]
) -> None:
    """Test a state named as one of a list, or as what it must not be, says so.

    Each key is a comparison of its own.
    """
    assert extract_state_references_from_config(config).pairs == expected


def test_every_entity_and_state_makes_a_pair() -> None:
    """Test several entities and several states make a pair each."""
    config = {
        "triggers": [
            {
                "trigger": "state",
                "entity_id": ["light.kitchen", "light.hall"],
                "from": "On",
                "to": ["Off", "off"],
            }
        ]
    }
    off = ComparedState("Off", negative=False, listed=frozenset({"Off", "off"}))
    lower_off = ComparedState("off", negative=False, listed=frozenset({"Off", "off"}))

    assert extract_state_references_from_config(config).pairs == {
        ("light.kitchen", "On"),
        ("light.kitchen", off),
        ("light.kitchen", lower_off),
        ("light.hall", "On"),
        ("light.hall", off),
        ("light.hall", lower_off),
    }


@pytest.mark.parametrize(
    "config",
    [
        # Home Assistant refuses anything but text, so such a trigger never
        # loads: nothing to say about what it waits for.
        pytest.param({"triggers": [_trigger(to=True)]}, id="yaml boolean"),
        pytest.param({"triggers": [_trigger(to=1)]}, id="number"),
        pytest.param({"triggers": [_trigger(to=[True, 1.5])]}, id="list of others"),
        pytest.param({"conditions": [_condition(state=True)]}, id="condition boolean"),
        # Any change, or any state.
        pytest.param({"triggers": [_trigger(to=None)]}, id="null"),
        pytest.param({"triggers": [_trigger(to="*")]}, id="match all"),
        pytest.param({"triggers": [_trigger(to="")]}, id="empty"),
        pytest.param({"triggers": [_trigger(to="{{ which }}")]}, id="templated"),
        # The state of the helper it names, not something written out.
        pytest.param(
            {"conditions": [_condition(state="input_select.mode")]},
            id="input helper in a condition",
        ),
        pytest.param(
            {
                "triggers": [
                    {
                        "trigger": "numeric_state",
                        "entity_id": "light.kitchen",
                        "above": 1,
                    }
                ]
            },
            id="numeric state",
        ),
        pytest.param({"conditions": [_condition(enabled=False)]}, id="disabled"),
        pytest.param(
            {"conditions": [_condition(entity_id="{{ which }}")]},
            id="templated entity",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "action": "script.turn_on",
                        "data": {"variables": {"check": _condition()}},
                    }
                ]
            },
            id="payload, not a condition",
        ),
        pytest.param(
            {
                "description": "{{ is_state('light.kitchen', 'On') }}",
                "actions": [],
            },
            id="description",
        ),
    ],
)
def test_state_references_left_alone(config: dict[str, Any]) -> None:
    """Test what is not a state written out, or does not run, is left out."""
    references = extract_state_references_from_config(config)
    assert not references.pairs
    assert not references.followed


MODE_ON = {("light.kitchen", AttributeValue("mode", "On"))}


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"triggers": [_trigger(attribute="mode", to="On")]}, id="to"),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", **{"from": "On"})]}, id="from"
        ),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", not_to=["On"])]}, id="not to"
        ),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", not_from="On")]}, id="not from"
        ),
        pytest.param({"conditions": [_condition(attribute="mode")]}, id="condition"),
        pytest.param(
            {"conditions": [_condition(attribute="mode", state=["On"])]},
            id="condition list",
        ),
    ],
)
def test_attribute_values_are_found(config: dict[str, Any]) -> None:
    """Test with an `attribute:`, what is waited for is a value of it."""
    assert extract_state_references_from_config(config).pairs == MODE_ON


def test_attribute_values_keep_what_yaml_made_of_them() -> None:
    """Test a boolean or a number is a value of its own, not left out.

    Home Assistant compares an attribute with whatever YAML read, so an
    unquoted `off` waits for false.
    """
    config = {"triggers": [_trigger(attribute="mode", to=[False, 2, 1.5, "On"])]}

    assert extract_state_references_from_config(config).pairs == {
        ("light.kitchen", AttributeValue("mode", value=False)),
        ("light.kitchen", AttributeValue("mode", 2)),
        ("light.kitchen", AttributeValue("mode", 1.5)),
        ("light.kitchen", AttributeValue("mode", "On")),
    }


@pytest.mark.parametrize(
    "config",
    [
        # Any change, or any value.
        pytest.param({"triggers": [_trigger(attribute="mode", to=None)]}, id="null"),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", to=[None])]}, id="null in a list"
        ),
        pytest.param({"triggers": [_trigger(attribute="mode", to="*")]}, id="all"),
        pytest.param({"triggers": [_trigger(attribute="mode", to="")]}, id="empty"),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", to="{{ which }}")]},
            id="templated value",
        ),
        pytest.param(
            {"triggers": [_trigger(attribute="{{ which }}", to="On")]},
            id="templated attribute",
        ),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", to={"On": 1})]}, id="mapping"
        ),
        pytest.param(
            {"triggers": [_trigger(attribute="mode", to=[["On"]])]}, id="nested list"
        ),
        # The state of the helper it names, not something written out.
        pytest.param(
            {"conditions": [_condition(attribute="mode", state="input_select.mode")]},
            id="input helper in a condition",
        ),
        pytest.param(
            {"conditions": [_condition(attribute="mode", enabled=False)]},
            id="disabled",
        ),
    ],
)
def test_attribute_values_left_alone(config: dict[str, Any]) -> None:
    """Test what is not a value written out, or does not run, is left out."""
    assert not extract_state_references_from_config(config).pairs


def test_spook_state_trigger_is_handed_back_whole() -> None:
    """Test Spook's own trigger comes back as it is, with each state it names.

    Text only, like Home Assistant's own trigger.
    """
    named = {
        "trigger": "spook.state_changed",
        "options": {"domain": ["light"], "to": ["On"], "not_from": "off"},
    }
    not_text = {
        "trigger": "spook.state_changed",
        "options": {"domain": ["light"], "to": [True]},
    }

    references = extract_state_references_from_config({"triggers": [named, not_text]})

    assert {state for _config, state in references.followed} == {
        "On",
        ComparedState("off", negative=True, listed=frozenset({"off"})),
    }
    assert all(config == named for config, _state in references.followed)
    assert not references.pairs


def test_spook_state_trigger_following_an_attribute_names_its_values() -> None:
    """Test Spook's own trigger following an attribute names values of it.

    Compared as text, the way the trigger compares them. A boolean or a
    number is kept as YAML read it: the checker makes the same text of it
    the trigger does, and shows it the way it was written.
    """
    following = {
        "trigger": "spook.state_changed",
        "options": {
            "domain": ["climate"],
            "attribute": "hvac_action",
            "to": ["Heating", False, 2],
            "not_from": "Idle",
        },
    }

    references = extract_state_references_from_config({"triggers": [following]})

    assert {name for _config, name in references.followed} == {
        AttributeValue("hvac_action", "Heating", as_text=True),
        AttributeValue("hvac_action", value=False, as_text=True),
        AttributeValue("hvac_action", 2, as_text=True),
        AttributeValue("hvac_action", "Idle", as_text=True),
    }
    assert all(config == following for config, _name in references.followed)
    assert not references.pairs


@pytest.mark.parametrize(
    "attribute",
    [
        pytest.param("{{ which }}", id="template"),
        pytest.param("", id="empty"),
        pytest.param(["hvac_action"], id="not text"),
    ],
)
def test_spook_state_trigger_attribute_not_written_out(attribute: Any) -> None:
    """Test a followed attribute that is not written out names no values."""
    following = {
        "trigger": "spook.state_changed",
        "options": {"domain": ["climate"], "attribute": attribute, "to": "Heating"},
    }

    assert not extract_state_references_from_config({"triggers": [following]}).followed


def test_as_text_tells_values_apart() -> None:
    """Test a value compared as text is another one than the same as it is.

    Each comes with its own way of being compared, so a set keeps both.
    """
    as_it_is = AttributeValue("mode", "On")
    as_text = AttributeValue("mode", "On", as_text=True)

    assert as_it_is != as_text
    assert {as_it_is, as_text} - {as_it_is} == {as_text}


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("{{ is_state('light.kitchen', 'On') }}", PAIR),
        ('{{ is_state("light.kitchen","On") }}', PAIR),
        ("{% if is_state('light.kitchen', 'On') %}{% endif %}", PAIR),
        ("{{ not is_state('light.kitchen', 'On') }}", NOT_ON),
        # The test form, which is what Home Assistant offers besides the call.
        ("{{ 'light.kitchen' is is_state('On') }}", PAIR),
        ("{{ 'light.kitchen' is not is_state('On') }}", NOT_ON),
        # A list of states, which core's `is_state` takes as well.
        ("{{ is_state('light.kitchen', ['On', 'Dimmed']) }}", ON_AND_DIMMED),
        ("{{ is_state('light.kitchen', ['On',]) }}", PAIR),
        ("{{ 'light.kitchen' is is_state(['On', 'Dimmed']) }}", ON_AND_DIMMED),
        ("{{ 'light.kitchen' is not is_state(['On']) }}", NOT_ON),
        # Parentheses around one thing only group it.
        ("{{ is_state('light.kitchen', (['On', 'Dimmed'])) }}", ON_AND_DIMMED),
        ("{{ is_state('light.kitchen', ((['On']))) }}", PAIR),
        ("{{ is_state('light.kitchen', ('On')) }}", PAIR),
        ("{{ 'light.kitchen' is is_state((['On', 'Dimmed'])) }}", ON_AND_DIMMED),
        ("{{ 'light.kitchen' is is_state(('On')) }}", PAIR),
        # Literals joined are the one state they make when it renders.
        ("{{ is_state('light.kitchen', 'O' ~ 'n') }}", PAIR),
        ("{{ is_state('light.kitchen', ['O' ~ 'n']) }}", PAIR),
        ("{{ 'light.kitchen' is is_state('O' ~ 'n') }}", PAIR),
        # A test takes one argument without parentheses too.
        ("{{ 'light.kitchen' is is_state ['On'] }}", PAIR),
        ("{{ 'light.kitchen' is is_state 'On' }}", PAIR),
        # Worked out while running.
        ("{{ is_state(which, 'On') }}", set()),
        ("{{ is_state('light.kitchen', which) }}", set()),
        ("{{ is_state('light.kitchen', ['On', which]) }}", set()),
        ("{{ is_state('light.kitchen', []) }}", set()),
        # Core only looks inside a list, so a tuple never matches.
        ("{{ is_state('light.kitchen', ('On', 'Dimmed')) }}", set()),
        ("{{ 'light.kitchen' is is_state(('On', 'Dimmed')) }}", set()),
        ("{{ is_state('light.kitchen', (['On'],)) }}", set()),
        ("{{ is_state('light.kitchen', ('On',)) }}", set()),
        ("{{ 'light.kitchen' is is_state((['On'],)) }}", set()),
        ("{{ is_state('light.kitchen', (['On']) + more) }}", set()),
        ("{{ is_state('light.kitchen', (['On'] + more)) }}", set()),
        ("{{ is_state('light.kitchen', (['On']) }}", set()),
        # Something binding tighter takes part of the list.
        ("{{ is_state('light.kitchen', ['On'] + more) }}", set()),
        ("{{ is_state('light.kitchen', ['On', 'Dimmed'][0]) }}", set()),
        ("{{ is_state('light.kitchen', ['On'] | reverse) }}", set()),
        ("{{ is_state('light.kitchen', ['On'].copy()) }}", set()),
        ("{{ 'light.kitchen' is is_state(['On'] + more) }}", set()),
        ("{{ -'light.kitchen' is is_state(['On']) }}", set()),
        ("{{ 'light.' 'light.kitchen' is is_state('On') }}", set()),
        ("{{ ('light.' ~ room) is is_state('On') }}", set()),
        # A test binds to the literal only, also after `~`.
        ("{{ prefix ~ 'light.kitchen' is is_state('On') }}", PAIR),
        # A sign before it makes the test about the signed value.
        ("{{ -'light.kitchen' is is_state('On') }}", set()),
        ("{{ +'light.kitchen' is is_state('On') }}", set()),
        # Not a lookup of Home Assistant's.
        ("{# is_state('light.kitchen', 'On') #}{{ 1 }}", set()),
        ("is_state('light.kitchen', 'On')", set()),
        (
            (
                "{% macro is_state(a, b) %}{% endmacro %}"
                "{{ is_state('light.kitchen', 'On') }}"
            ),
            set(),
        ),
        (
            (
                "{% set is_state = mine %}"
                "{{ is_state('light.kitchen', ['On', 'Dimmed']) }}"
            ),
            set(),
        ),
        ("{{ is_state_attr('light.kitchen', 'mode', 'On') }}", set()),
    ],
)
def test_state_pairs_in_templates(
    template: str, expected: set[tuple[str, str]]
) -> None:
    """Test only literal `is_state` pairs are read from a template."""
    assert state_pairs_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("{{ states('light.kitchen') == 'On' }}", PAIR),
        ("{{ states('light.kitchen') != 'On' }}", NOT_ON),
        ("{{ 'On' == states('light.kitchen') }}", PAIR),
        ("{{ 'On' != states('light.kitchen') }}", NOT_ON),
        ("{{ states.light.kitchen.state == 'On' }}", PAIR),
        ("{{ 'On' != states.light.kitchen.state }}", NOT_ON),
        ("{{ states('light.kitchen') in ['On', 'Dimmed'] }}", ON_AND_DIMMED),
        ("{{ states('light.kitchen') not in ('On', 'Dimmed',) }}", NOT_ON_AND_DIMMED),
        ("{{ states.light.kitchen.state in ('On',) }}", PAIR),
        # Around it: what is looser than a comparison, or opens and closes.
        ("{% if states('light.kitchen') == 'On' %}{% endif %}", PAIR),
        ("{% if x %}{% elif states('light.kitchen') == 'On' %}{% endif %}", PAIR),
        ("{% set on = states('light.kitchen') == 'On' %}", PAIR),
        ("{{ not states('light.kitchen') == 'On' }}", NOT_ON),
        ("{{ a and states('light.kitchen') == 'On' or b }}", PAIR),
        ("{{ 1 if states('light.kitchen') == 'On' else 2 }}", PAIR),
        ("{{ (states('light.kitchen') == 'On') }}", PAIR),
        ("{{ [states('light.kitchen') == 'On', 1] }}", PAIR),
        ("{{ iif(states('light.kitchen') == 'On', 1, 2) }}", PAIR),
        ("{{ x if 'On' == states('light.kitchen') else y }}", PAIR),
        # A filter, method, subscript or maths takes part of a side.
        ("{{ states('light.kitchen') | lower == 'on' }}", set()),
        ("{{ states('light.kitchen') == 'On' | lower }}", set()),
        ("{{ 'On' | lower == states('light.kitchen') }}", set()),
        ("{{ 'On' == states('light.kitchen') | lower }}", set()),
        ("{{ states('light.kitchen').upper() == 'ON' }}", set()),
        ("{{ states.light.kitchen.state[0] == 'O' }}", set()),
        ("{{ states.light.kitchen.state_with_unit == 'On' }}", set()),
        ("{{ 'pre' ~ states('light.kitchen') == 'preOn' }}", set()),
        ("{{ states('light.kitchen') ~ 'x' == 'Onx' }}", set()),
        ("{{ states('light.kitchen') + 'x' == 'Onx' }}", set()),
        ("{{ - states('light.kitchen') == 'On' }}", set()),
        ("{{ states('light.kitchen') == 'On'.upper() }}", set()),
        ("{{ states('light.kitchen') == 'On'[0] }}", set()),
        ("{{ states('light.kitchen') is string == 'On' }}", set()),
        ("{{ x is not states('light.kitchen') == 'On' }}", set()),
        # After a `|` or an `is`, the dotted name is a filter or test name.
        ("{{ 'x' | states.light.kitchen.state == 'On' }}", set()),
        ("{{ 'On' == 'x' | states.light.kitchen.state }}", set()),
        ("{{ 'x' is states.light.kitchen.state == 'On' }}", set()),
        ("{{ 'x' is not states.light.kitchen.state == 'On' }}", set()),
        ("{{ x is defined and states.light.kitchen.state == 'On' }}", PAIR),
        # Literals joined are the one state they make. `~` binds tighter
        # than `==`, so what is held is all of what it joins.
        ("{{ states('light.kitchen') == 'O' ~ 'n' }}", PAIR),
        ("{{ 'O' ~ 'On' == states('light.kitchen') }}", {("light.kitchen", "OOn")}),
        # Chained: Python holds each side to the one next to it.
        ("{{ states('light.kitchen') == 'On' == x }}", PAIR),
        ("{{ x == 'On' == states('light.kitchen') }}", PAIR),
        ("{{ 1 < states('light.kitchen') == 'On' }}", PAIR),
        ("{{ x in states('light.kitchen') == 'On' }}", PAIR),
        # Not a literal, or not only literals.
        ("{{ states('light.kitchen') == which }}", set()),
        ("{{ states('light.kitchen') in ['On', which] }}", set()),
        ("{{ states('light.kitchen') in ('On') }}", set()),
        ("{{ states('light.kitchen') in 'On Dimmed' }}", set()),
        ("{{ states('light.kitchen') in [] }}", set()),
        ("{{ states('light.kitchen') in ['On' }}", set()),
        ("{{ 'On' in states('light.kitchen') }}", set()),
        ("{{ states('light.kitchen') < 'On' }}", set()),
        # More than the state.
        ("{{ states('light.kitchen', rounded=True) == 'On' }}", set()),
        ("{{ states('light.kitchen', with_unit=True) == 'On' }}", set()),
        ("{{ states(which) == 'On' }}", set()),
        ("{{ states.light.kitchen == 'On' }}", set()),
        ("{{ x.states('light.kitchen') == 'On' }}", set()),
        ("{{ states('light.' ~ room) == 'On' }}", set()),
        # A template with a `states` of its own.
        ("{% set states = {} %}{{ states('light.kitchen') == 'On' }}", set()),
        (
            (
                "{% macro states(x) %}{% endmacro %}"
                "{{ states.light.kitchen.state == 'On' }}"
            ),
            set(),
        ),
    ],
)
def test_state_comparisons_in_templates(
    template: str, expected: set[tuple[str, str]]
) -> None:
    """Test a state compared to literals is read only when nothing else takes part."""
    assert state_pairs_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # A `not` right before it, or before parentheses around just it.
        ("{{ not (states('light.kitchen') == 'On') }}", NOT_ON),
        ("{{ not 'On' == states('light.kitchen') }}", NOT_ON),
        ("{{ not (is_state('light.kitchen', 'On')) }}", NOT_ON),
        ("{{ not 'light.kitchen' is is_state('On') }}", NOT_ON),
        ("{% if not is_state('light.kitchen', 'On') %}{% endif %}", NOT_ON),
        # Twice turned around is back where it started.
        ("{{ not states('light.kitchen') != 'On' }}", PAIR),
        ("{{ not 'light.kitchen' is not is_state('On') }}", PAIR),
        # A `not` that belongs to something else.
        ("{{ not x or states('light.kitchen') == 'On' }}", PAIR),
        ("{{ iif(states('light.kitchen') == 'On', 1, 2) }}", PAIR),
        # Further away, through `and`, `or` and the branches of a ternary,
        # the way `not (a and b)` is `not a or not b`.
        ("{{ not (x and states('light.kitchen') == 'On') }}", NOT_ON),
        ("{{ not (states('light.kitchen') == 'On' and x) }}", NOT_ON),
        ("{{ not (true and states('light.kitchen') == 'On') }}", NOT_ON),
        ("{{ not (x or (y and is_state('light.kitchen', 'On'))) }}", NOT_ON),
        (
            "{{ not (x or states('light.kitchen') in ['On', 'Dimmed']) }}",
            NOT_ON_AND_DIMMED,
        ),
        (
            "{% if not (x and states('light.kitchen') == 'On') %}{% endif %}",
            NOT_ON,
        ),
        ("{{ not (is_state('light.kitchen', 'On') if x else y) }}", NOT_ON),
        ("{{ not (y if x else is_state('light.kitchen', 'On')) }}", NOT_ON),
        # Not the test of a ternary: that only picks a branch.
        ("{{ not (x if is_state('light.kitchen', 'On') else y) }}", PAIR),
        # A second `not` inside turns it back.
        ("{{ not (x and not is_state('light.kitchen', 'On')) }}", PAIR),
        ("{{ not (x and states('light.kitchen') != 'On') }}", PAIR),
        # So does holding all of it to `false`, and holding it to `false`
        # once more turns it around again.
        ("{{ (is_state('light.kitchen', 'On') and x) == false }}", NOT_ON),
        ("{{ not ((is_state('light.kitchen', 'On') and x) == false) }}", PAIR),
        ("{{ (not (is_state('light.kitchen', 'On') and x)) == false }}", PAIR),
        # The side Jinja never gets to is not read at all.
        ("{{ not (false and is_state('light.kitchen', 'On')) }}", set()),
        # Turned around once more, by a second `not` or by what it is then
        # compared with: taken as it is written too.
        ("{{ not not is_state('light.kitchen', 'On') }}", PAIR),
        ("{{ not is_state('light.kitchen', 'On') == false }}", PAIR),
        ("{{ not (states('light.kitchen') == 'On') is false }}", PAIR),
        ("{{ not is_state('light.kitchen', 'On') in [false] }}", PAIR),
        ("{{ not is_state('light.kitchen', 'On') not in [true] }}", PAIR),
        # Parentheses around all of it do not hide a second turn.
        ("{{ (not is_state('light.kitchen', 'On')) == false }}", PAIR),
        ("{{ not (not is_state('light.kitchen', 'On')) }}", PAIR),
        ("{{ ((not is_state('light.kitchen', 'On'))) is false }}", PAIR),
        ("{{ not ((not is_state('light.kitchen', 'On'))) }}", PAIR),
        # And they do not make a guard any less of one.
        ("{{ not ((is_state('light.kitchen', 'On'))) }}", NOT_ON),
        ("{{ not ((states('light.kitchen') == 'On')) }}", NOT_ON),
        ("{{ (not is_state('light.kitchen', 'On')) }}", NOT_ON),
        ("{{ x and (not is_state('light.kitchen', 'On')) }}", NOT_ON),
        ("{{ iif(not is_state('light.kitchen', 'On'), 1, 2) }}", NOT_ON),
        # Parentheses that belong to a call are no parentheses around it.
        ("{{ not foo(is_state('light.kitchen', 'On')) }}", PAIR),
        # A comma left behind the states does not move where the call ends.
        ("{{ not is_state('light.kitchen', 'On',) }}", NOT_ON),
        ("{{ not (is_state('light.kitchen', 'On',) and x) }}", NOT_ON),
    ],
)
def test_a_not_next_to_a_comparison_turns_it_around(
    template: str, expected: set[tuple[str, str | ComparedState]]
) -> None:
    """Test a `not` makes a comparison negative, and a second one turns it back."""
    assert state_pairs_in_template(template) == expected


def test_own_is_state_leaves_comparisons_alone() -> None:
    """Test a template with an `is_state` of its own still has its comparisons.

    And the other way around: one bad name does not hide the other.
    """
    assert (
        state_pairs_in_template(
            "{% macro is_state(a, b) %}{% endmacro %}"
            "{{ is_state('light.kitchen', 'Off') or states('light.kitchen') == 'On' }}"
        )
        == PAIR
    )
    assert (
        state_pairs_in_template(
            "{% set states = {} %}{{ is_state('light.kitchen', 'On') }}"
        )
        == PAIR
    )


@pytest.mark.parametrize(
    "config",
    [
        *shadowing_configs("states", "{{ states.light.kitchen.state == 'On' }}"),
        *shadowing_configs("states", "{{ states('light.kitchen') == 'On' }}"),
        *shadowing_configs("is_state", "{{ is_state('light.kitchen', 'On') }}"),
    ],
)
def test_names_the_configuration_gives_are_no_lookups(config: dict[str, Any]) -> None:
    """Test a template is not read for a name its configuration took over."""
    assert not extract_state_references_from_config(config).pairs


@pytest.mark.parametrize(
    "config",
    shadowing_configs("is_state", "{{ 'light.kitchen' is is_state('On') }}"),
)
def test_names_the_configuration_gives_hide_no_test(config: dict[str, Any]) -> None:
    """Test a name the configuration took over still leaves the test alone.

    Its names are values handed to the template, and Jinja looks a test up
    in a registry of its own.
    """
    assert extract_state_references_from_config(config).pairs == PAIR


def test_other_names_leave_lookups_alone() -> None:
    """Test a variable by any other name does not stop a lookup being read."""
    config = {
        "variables": {"level": 1},
        "actions": [
            {"variables": {"mode": "x"}},
            {"wait_template": "{{ states('light.kitchen') == 'On' }}"},
        ],
    }

    assert extract_state_references_from_config(config).pairs == PAIR


def test_what_an_action_is_handed_names_nothing_here() -> None:
    """Test variables handed to a called script are that script's, not ours.

    A variable with a name of its own inside a variables block is not one
    either: only the block's own keys are names.
    """
    config = {
        "variables": {"level": {"states": 1}},
        "actions": [
            {
                "action": "script.turn_on",
                "target": {"entity_id": "script.other"},
                "data": {"variables": {"states": {}}},
            },
            {"event": "spooky", "event_data": {"response_variable": "states"}},
            {"wait_template": "{{ states('light.kitchen') == 'On' }}"},
        ],
    }

    assert extract_state_references_from_config(config).pairs == PAIR


def test_a_value_compared_as_text_is_written_down_apart() -> None:
    """Test core's and Spook's own reading of one value stay two findings.

    Each can have another best guess, and which one the issue shows must not
    depend on the order a set happens to give.
    """
    # pylint: disable-next=import-outside-toplevel,protected-access
    from custom_components.spook.repairs import _finding_reference  # noqa: PLC0415

    core = _finding_reference("climate.hall", AttributeValue("hvac_action", "TRUE"))
    spook = _finding_reference(
        "climate.hall", AttributeValue("hvac_action", "TRUE", as_text=True)
    )

    assert core == 'climate.hall[hvac_action]:"TRUE"'
    assert spook != core

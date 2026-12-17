"""Tests for finding the attributes a configuration names."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.references.extraction import (
    extract_attribute_references_from_config,
)
from custom_components.spook.templates.reading import attribute_pairs_in_template
from tests.references.template_configs import shadowing_configs


def _state(**extra: Any) -> dict[str, Any]:
    """Return a state condition on the kitchen light's brightness."""
    return {
        "condition": "state",
        "entity_id": "light.kitchen",
        "attribute": "brightness",
        "state": "255",
        **extra,
    }


PAIR = {("light.kitchen", "brightness")}


@pytest.mark.parametrize(
    "config",
    [
        pytest.param(
            {
                "triggers": [
                    {
                        "trigger": "state",
                        "entity_id": "light.kitchen",
                        "attribute": "brightness",
                    }
                ]
            },
            id="state trigger",
        ),
        pytest.param(
            {
                "trigger": [
                    {
                        "platform": "state",
                        "entity_id": "light.kitchen",
                        "attribute": "brightness",
                    }
                ]
            },
            id="legacy state trigger",
        ),
        pytest.param(
            {
                "triggers": [
                    {
                        "trigger": "numeric_state",
                        "entity_id": "light.kitchen",
                        "attribute": "brightness",
                        "above": 10,
                    }
                ]
            },
            id="numeric state trigger",
        ),
        pytest.param({"conditions": [_state()]}, id="state condition"),
        pytest.param(
            {"conditions": [{"condition": "and", "conditions": [_state()]}]},
            id="and",
        ),
        pytest.param(
            {
                "conditions": [
                    {
                        "condition": "or",
                        "conditions": [
                            {"condition": "not", "conditions": [_state()]},
                        ],
                    }
                ]
            },
            id="or and not",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "choose": [
                            {"conditions": [_state()], "sequence": []},
                        ]
                    }
                ]
            },
            id="choose",
        ),
        pytest.param(
            {"actions": [{"if": [_state()], "then": []}]},
            id="if",
        ),
        pytest.param(
            {"actions": [{"repeat": {"while": [_state()], "sequence": []}}]},
            id="repeat while",
        ),
        pytest.param(
            {"actions": [{"repeat": {"count": 2, "sequence": [_state()]}}]},
            id="repeat sequence",
        ),
        pytest.param(
            {"actions": [{"sequence": [_state()]}]},
            id="sequence",
        ),
        pytest.param({"sequence": [_state()]}, id="script condition step"),
        pytest.param(
            {
                "sequence": [
                    {
                        "wait_for_trigger": [
                            {
                                "trigger": "state",
                                "entity_id": "light.kitchen",
                                "attribute": "brightness",
                            }
                        ]
                    }
                ]
            },
            id="wait for trigger",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "action": "notify.notify",
                        "data": {
                            "message": "{{ state_attr('light.kitchen', 'brightness') }}"
                        },
                    }
                ]
            },
            id="template in action data",
        ),
        pytest.param(
            {
                "conditions": [
                    {
                        "condition": "template",
                        "value_template": (
                            "{{ is_state_attr('light.kitchen', 'brightness', 255) }}"
                        ),
                    }
                ]
            },
            id="template condition",
        ),
    ],
)
def test_attribute_references_are_found(config: dict[str, Any]) -> None:
    """Test every place an attribute can be named is read."""
    assert extract_attribute_references_from_config(config).pairs == PAIR


def test_every_entity_of_a_list_is_a_pair() -> None:
    """Test a trigger watching several entities names the attribute of each."""
    config = {
        "triggers": [
            {
                "trigger": "state",
                "entity_id": ["light.kitchen", "light.hall"],
                "attribute": "brightness",
            },
            {
                "trigger": "state",
                "entity_id": "light.attic, light.cellar",
                "attribute": "brightness",
            },
        ]
    }

    assert extract_attribute_references_from_config(config).pairs == {
        ("light.kitchen", "brightness"),
        ("light.hall", "brightness"),
        ("light.attic", "brightness"),
        ("light.cellar", "brightness"),
    }


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"conditions": [_state(enabled=False)]}, id="disabled condition"),
        pytest.param(
            {"actions": [{"if": [_state()], "then": [], "enabled": False}]},
            id="disabled step",
        ),
        pytest.param(
            {
                "actions": [
                    {
                        "action": "script.turn_on",
                        "data": {"variables": {"check": _state()}},
                    }
                ]
            },
            id="payload, not a condition",
        ),
        pytest.param(
            {"conditions": [_state(attribute="{{ which }}")]},
            id="templated attribute",
        ),
        pytest.param(
            {"conditions": [_state(entity_id="{{ which }}")]},
            id="templated entity",
        ),
        pytest.param(
            {"conditions": [{"condition": "state", "entity_id": "light.kitchen"}]},
            id="no attribute",
        ),
        pytest.param(
            {
                "triggers": [
                    {
                        "trigger": "event",
                        "event_type": "x",
                        "event_data": {
                            "condition": "state",
                            "entity_id": "light.kitchen",
                            "attribute": "brightness",
                        },
                    }
                ]
            },
            id="event data",
        ),
        pytest.param(
            {
                "alias": "{{ state_attr('light.kitchen', 'Brightness') }}",
                "description": "Uses {{ state_attr('light.kitchen', 'Brightness') }}",
                "actions": [
                    {
                        "alias": "{{ state_attr('light.kitchen', 'Brightness') }}",
                        "delay": 1,
                    }
                ],
            },
            id="names and descriptions",
        ),
        pytest.param(
            {
                "fields": {
                    "level": {
                        "example": "{{ state_attr('light.kitchen', 'Brightness') }}"
                    }
                },
                "sequence": [],
            },
            id="script fields",
        ),
    ],
)
def test_attribute_references_left_alone(config: dict[str, Any]) -> None:
    """Test what is not an attribute reference, or does not run, is left out."""
    references = extract_attribute_references_from_config(config)
    assert not references.pairs
    assert not references.followed


def test_payloads_named_like_metadata_are_still_read() -> None:
    """Test a payload keeps a key that would be metadata elsewhere.

    A calendar event has a `description`, and an action's data is rendered,
    so the template in it is a lookup like any other.
    """
    references = extract_attribute_references_from_config(
        {
            "description": "Not rendered",
            "actions": [
                {
                    "action": "calendar.create_event",
                    "data": {
                        "description": (
                            "{{ state_attr('light.kitchen', 'brightness') }}"
                        )
                    },
                },
                {
                    "variables": {
                        "alias": "{{ state_attr('light.hall', 'brightness') }}"
                    }
                },
            ],
        }
    )

    assert references.pairs == {
        ("light.kitchen", "brightness"),
        ("light.hall", "brightness"),
    }


def test_spook_state_trigger_is_handed_back_whole() -> None:
    """Test Spook's own trigger comes back as it is, with what it follows.

    Which entities it watches depends on the house, and its own filters, so
    that is resolved later the way the trigger does it. One following an
    attribute that is worked out at runtime is not handed back at all.
    """
    followed = {
        "trigger": "spook.state_changed",
        "options": {"domain": ["light"], "attribute": "brightness"},
    }
    templated = {
        "trigger": "spook.state_changed",
        "options": {"domain": ["light"], "attribute": "{{ which }}"},
    }

    references = extract_attribute_references_from_config(
        {"triggers": [followed, templated]}
    )

    assert references.followed == ((followed, "brightness"),)
    assert not references.pairs


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("{{ state_attr('light.kitchen', 'brightness') }}", PAIR),
        ('{{ state_attr("light.kitchen","brightness") }}', PAIR),
        ("{{ is_state_attr('light.kitchen', 'brightness', 255) }}", PAIR),
        ("{{ 'light.kitchen' | state_attr('brightness') }}", PAIR),
        ("{{ 'light.kitchen' is is_state_attr('brightness', 255) }}", PAIR),
        ("{{ 'light.kitchen' is not is_state_attr('brightness', 255) }}", PAIR),
        # The test's arguments are the attribute and the value, not a call.
        (
            "{{ 'light.kitchen' is is_state_attr('light.hall', 'x') }}",
            {("light.kitchen", "light.hall")},
        ),
        # A name the template defines hides no filter or test.
        (
            "{% set state_attr = 1 %}{{ 'light.kitchen' | state_attr('brightness') }}",
            PAIR,
        ),
        (
            (
                "{% macro is_state_attr(a, b, c) %}{% endmacro %}"
                "{{ 'light.kitchen' is is_state_attr('brightness', 255) }}"
            ),
            PAIR,
        ),
        # Not where Home Assistant has no such filter or test.
        ("{{ 'light.kitchen' | is_state_attr('brightness', 255) }}", set()),
        ("{{ 'light.kitchen' is state_attr('brightness') }}", set()),
        ("{{ 'light.kitchen' is state_attr('light.hall', 'x') }}", set()),
        # Nor a piece of the entity, or a signed literal.
        ("{{ 'light.' 'light.kitchen' is is_state_attr('brightness', 1) }}", set()),
        ("{{ -'light.kitchen' is is_state_attr('brightness', 1) }}", set()),
        # Literals joined are the one attribute they make when it renders.
        ("{{ 'light.kitchen' is is_state_attr('bright' ~ 'ness', 1) }}", PAIR),
        ("{{ states.light.kitchen.attributes.brightness }}", PAIR),
        ("{{ states.light.kitchen.attributes['brightness'] }}", PAIR),
        ("{{ states.light.kitchen.attributes.get('brightness', 0) }}", PAIR),
        (
            "{{ state_attr('light.kitchen', 'Color Temp') }}",
            {("light.kitchen", "Color Temp")},
        ),
        # Worked out while running: nothing to check.
        ("{{ state_attr(which, 'brightness') }}", set()),
        ("{{ state_attr('light.kitchen', which) }}", set()),
        ("{{ state_attr('light.' ~ room, 'brightness') }}", set()),
        # A method on the attributes is not an attribute.
        ("{{ states.light.kitchen.attributes.items() | list }}", set()),
        # After a `|` or an `is`, Jinja reads the whole dotted name as the
        # name of a filter or a test, which does not exist.
        ("{{ 'x' | states.light.kitchen.attributes.brightness }}", set()),
        ("{{ 'x' is states.light.kitchen.attributes.brightness }}", set()),
        ("{{ 'x' is not states.light.kitchen.attributes.brightness }}", set()),
        # A test further back is no part of it.
        ("{{ x is defined and states.light.kitchen.attributes.brightness }}", PAIR),
        # Commented out.
        ("{# state_attr('light.kitchen', 'brightness') #}{{ 1 }}", set()),
        # Not a template at all, or outside of the expressions.
        ("state_attr('light.kitchen', 'brightness')", set()),
        ("state_attr('light.kitchen', 'brightness') {{ 1 }}", set()),
        # Inside a block works as well as inside a variable.
        ("{% if is_state_attr('light.kitchen', 'brightness', 1) %}{% endif %}", PAIR),
        # Built from literals, it is what they make.
        (
            "{{ state_attr('light.kitchen', 'color_' ~ 'temp_kelvin') }}",
            {("light.kitchen", "color_temp_kelvin")},
        ),
        (
            "{{ states.light.kitchen.attributes.get('color_' ~ 'temp') }}",
            {("light.kitchen", "color_temp")},
        ),
        (
            "{{ states.light.kitchen.attributes['color_' ~ 'temp'] }}",
            {("light.kitchen", "color_temp")},
        ),
        # A method on the attributes, not called, is still the method.
        (
            (
                "{% set getter = states.light.kitchen.attributes.get %}"
                "{{ getter('brightness') }}"
            ),
            set(),
        ),
        ("{{ states.light.kitchen.attributes.items | list }}", set()),
        # A template that gives `states` or `state_attr` a meaning of its own.
        (
            (
                "{% macro state_attr(a, b) %}{{ a }}{% endmacro %}"
                "{{ state_attr('light.kitchen', 'brightness') }}"
            ),
            set(),
        ),
        (
            (
                "{% set states = {'light': 1} %}"
                "{{ states.light.kitchen.attributes.brightness }}"
            ),
            set(),
        ),
        (
            "{% set a, states = 1, 2 %}{{ states.light.kitchen.attributes.brightness }}",
            set(),
        ),
        (
            (
                "{% for states in items %}"
                "{{ states.light.kitchen.attributes.brightness }}{% endfor %}"
            ),
            set(),
        ),
        (
            (
                "{% from 'spooky.jinja' import state_attr %}"
                "{{ state_attr('light.kitchen', 'brightness') }}"
            ),
            set(),
        ),
        # Using them in a statement is not defining them.
        ("{% set level = state_attr('light.kitchen', 'brightness') %}", PAIR),
        (
            (
                "{% for light in states.light %}"
                "{{ state_attr('light.kitchen', 'brightness') }}{% endfor %}"
            ),
            PAIR,
        ),
        # But the default of a macro nobody calls is never worked out.
        (
            (
                "{% macro level(of=state_attr('light.kitchen', 'brightness')) %}"
                "{% endmacro %}"
            ),
            set(),
        ),
    ],
)
def test_attribute_pairs_in_templates(
    template: str, expected: set[tuple[str, str]]
) -> None:
    """Test only literal pairs are read from a template."""
    assert attribute_pairs_in_template(template) == expected


@pytest.mark.parametrize(
    "config",
    [
        *shadowing_configs(
            "state_attr", "{{ state_attr('light.kitchen', 'brightness') }}"
        ),
        *shadowing_configs(
            "states", "{{ states.light.kitchen.attributes.brightness }}"
        ),
        *shadowing_configs(
            "is_state_attr", "{{ is_state_attr('light.kitchen', 'brightness', 255) }}"
        ),
    ],
)
def test_names_the_configuration_gives_are_no_lookups(config: dict[str, Any]) -> None:
    """Test a template is not read for a name its configuration took over."""
    assert not extract_attribute_references_from_config(config).pairs


@pytest.mark.parametrize(
    "config",
    [
        *shadowing_configs(
            "state_attr", "{{ 'light.kitchen' | state_attr('brightness') }}"
        ),
        *shadowing_configs(
            "is_state_attr",
            "{{ 'light.kitchen' is is_state_attr('brightness', 255) }}",
        ),
    ],
)
def test_names_the_configuration_gives_hide_no_filter(config: dict[str, Any]) -> None:
    """Test a name the configuration took over still leaves a filter or test alone.

    Its names are values handed to the template, and Jinja looks filters
    and tests up in registries of their own.
    """
    assert extract_attribute_references_from_config(config).pairs == PAIR


def test_other_names_leave_lookups_alone() -> None:
    """Test a variable by any other name does not stop a lookup being read."""
    config = {
        "variables": {"level": 1},
        "actions": [
            {"wait_template": "{{ state_attr('light.kitchen', 'brightness') }}"}
        ],
    }

    assert extract_attribute_references_from_config(config).pairs == PAIR


def test_an_attribute_a_trigger_follows_is_no_probe_in_a_template() -> None:
    """Test a probe gives way to a trigger on the same attribute.

    The trigger follows the attribute, so it has to be there: whatever the
    template asks, it is reported once, as what the trigger names.
    """
    config = {
        "triggers": [
            {
                "trigger": "state",
                "entity_id": "light.kitchen",
                "attribute": "brightness",
            }
        ],
        "conditions": [
            {
                "condition": "template",
                "value_template": (
                    "{{ state_attr('light.kitchen', 'brightness') is not none }}"
                ),
            }
        ],
    }

    assert extract_attribute_references_from_config(config).pairs == PAIR

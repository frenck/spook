"""Tests for Spook's template formatter."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from unittest.mock import patch

import pytest

from custom_components.spook.templates import formatting
from custom_components.spook.templates.formatting import (
    format_template,
    parse_error,
    renders_the_same,
)

ROOT = Path(__file__).parents[2]


@pytest.mark.parametrize(
    ("template", "formatted"),
    [
        # Spacing inside the delimiters, around operators and filters.
        (
            "{{states('sensor.x')|float(0)>-1}}",
            "{{ states('sensor.x') | float(0) > -1 }}",
        ),
        ("{{position/2}}", "{{ position / 2 }}"),
        ("{{1**2//3}}", "{{ 1 ** 2 // 3 }}"),
        ("{{ x |default }}", "{{ x | default }}"),
        # A unary sign keeps to its value.
        ("{{ x*-1 }}", "{{ x * -1 }}"),
        ("{{ -x }}", "{{ -x }}"),
        ("{{ x if y else -1 }}", "{{ x if y else -1 }}"),
        # Brackets, commas, colons, dots.
        ("{{ {'a':1,\"b\":[1,2]} }}", "{{ {'a': 1, 'b': [1, 2]} }}"),
        ("{{ y[1:-1] }}", "{{ y[1:-1] }}"),
        ("{{ ( 1, ) }}", "{{ (1,) }}"),
        ("{{ f () () }}", "{{ f()() }}"),
        ("{{ 'a' [0] }}", "{{ 'a'[0] }}"),
        ("{{ states . sensor . x }}", "{{ states.sensor.x }}"),
        # Words of the language are not called.
        ("{% if not(a or b) %}{% endif %}", "{% if not (a or b) %}{% endif %}"),
        ("{{ x in[1,2] }}", "{{ x in [1, 2] }}"),
        # Keyword arguments, and `set`.
        ("{{ round(x,2,mode = 'floor') }}", "{{ round(x, 2, mode='floor') }}"),
        ("{% set x=1 %}", "{% set x = 1 %}"),
        ("{% macro m(a,b=1) %}{% endmacro %}", "{% macro m(a, b=1) %}{% endmacro %}"),
        # Single quotes, unless the text holds one or a backslash.
        ('{{ states("sun.sun") }}', "{{ states('sun.sun') }}"),
        ("""{{ "it's" }}""", """{{ "it's" }}"""),
        ('{{ "a\\nb" }}', '{{ "a\\nb" }}'),
        # Whitespace control stays where it is.
        ("{%-if x-%}{%-endif-%}", "{%- if x -%}{%- endif -%}"),
        ("{{-x-}}", "{{- x -}}"),
    ],
)
def test_house_style(template: str, formatted: str) -> None:
    """Test a template is written in house style."""
    assert format_template(template) == formatted
    assert format_template(formatted) == formatted


def test_indents_stripped_whitespace() -> None:
    """Test the lines a `-` strips are indented to their block."""
    template = (
        "{%- for value in range(10) %}\n"
        "{%- if value == 1 -%}\n"
        "{%- continue -%}\n"
        "{%- elif value == 3 -%}\n"
        "nope\n"
        "{%- else -%}\n"
        "{%- endif -%}\n"
        "{{ value }}\n"
        "{%- endfor -%}"
    )

    assert format_template(template) == (
        "{%- for value in range(10) %}\n"
        "  {%- if value == 1 -%}\n"
        "    {%- continue -%}\n"
        "  {%- elif value == 3 -%}\n"
        "    nope\n"
        "  {%- else -%}\n"
        "  {%- endif -%}\n"
        "  {{ value }}\n"
        "{%- endfor -%}"
    )


@pytest.mark.parametrize(
    "template",
    [
        # The indentation is output: no `-` strips it.
        "{% if x %}\n    on\n{% else %}\n        off\n{% endif %}",
        # The text between tags is output, every space of it.
        "Hello   {{ name }}  ,  bye ",
        # Comments and raw blocks are left as written.
        "{#  a   comment #}",
        "{% raw %}{{x|y}}{% endraw %}",
        # A template that does not parse is not ours to touch.
        "{{ states('sensor.x' }}",
        "{% if x %}",
        "{% raw %}",
    ],
)
def test_left_alone(template: str) -> None:
    """Test what the formatter does not touch."""
    assert format_template(template) == template


@pytest.mark.parametrize(
    ("template", "formatted"),
    [
        # Short enough: one line, whatever it was.
        ("{{\n  states('sun.sun')\n}}", "{{ states('sun.sun') }}"),
        # Filters, one per line, under what they filter.
        (
            (
                "{{ states.light | selectattr('state', 'eq', 'on')"
                " | map(attribute='entity_id') | list | count }}"
            ),
            (
                "{{\n"
                "  states.light\n"
                "    | selectattr('state', 'eq', 'on')\n"
                "    | map(attribute='entity_id')\n"
                "    | list\n"
                "    | count\n"
                "}}"
            ),
        ),
        # `and` and `or` line up.
        (
            (
                "{{ is_state('binary_sensor.front_door', 'on') and"
                " is_state('alarm_control_panel.home', 'armed_away') }}"
            ),
            (
                "{{\n"
                "  is_state('binary_sensor.front_door', 'on')\n"
                "  and is_state('alarm_control_panel.home', 'armed_away')\n"
                "}}"
            ),
        ),
        # A choice before anything inside it.
        (
            (
                "{{ 'a very long text, a very long text' if is_state('sun.sun',"
                " 'above_horizon') else 'nope' }}"
            ),
            (
                "{{\n"
                "  'a very long text, a very long text'\n"
                "  if is_state('sun.sun', 'above_horizon')\n"
                "  else 'nope'\n"
                "}}"
            ),
        ),
        # A comparison with filters on both sides breaks before the filters.
        (
            (
                "{{ states('sensor.solar_output_last_5_minutes') | float(0) >"
                " states('input_number.solar_peak_today') | float(0) }}"
            ),
            (
                "{{\n"
                "  states('sensor.solar_output_last_5_minutes') | float(0)\n"
                "  > states('input_number.solar_peak_today') | float(0)\n"
                "}}"
            ),
        ),
        # A short one stays with its filter.
        (
            (
                "{{ states.binary_sensor | selectattr('attributes.device_class',"
                " 'eq', 'door') | list | count == 6 }}"
            ),
            (
                "{{\n"
                "  states.binary_sensor\n"
                "    | selectattr('attributes.device_class', 'eq', 'door')\n"
                "    | list\n"
                "    | count == 6\n"
                "}}"
            ),
        ),
        # Adding, with filters on every side; a sign is not a place to break.
        (
            (
                "{{ (states('sensor.a') | float + states('sensor.b') | float"
                " + states('sensor.c') | float * -1) / 3 }}"
            ),
            (
                "{{\n"
                "  (\n"
                "    states('sensor.a') | float\n"
                "    + states('sensor.b') | float\n"
                "    + states('sensor.c') | float * -1\n"
                "  ) / 3\n"
                "}}"
            ),
        ),
        # Nothing else to break at: the longest brackets, one item per line.
        (
            (
                "{{ {'type': 'gauge', 'entity': 'sensor.power_demand',"
                " 'min': 0, 'max': 5000, 'needle': true} }}"
            ),
            (
                "{{\n"
                "  {\n"
                "    'type': 'gauge',\n"
                "    'entity': 'sensor.power_demand',\n"
                "    'min': 0,\n"
                "    'max': 5000,\n"
                "    'needle': true\n"
                "  }\n"
                "}}"
            ),
        ),
        # A block tag keeps its head on the first line.
        (
            (
                "{% set lights = states.light | selectattr('state', 'eq', 'on')"
                " | map(attribute='entity_id') | list %}"
            ),
            (
                "{% set lights =\n"
                "  states.light\n"
                "    | selectattr('state', 'eq', 'on')\n"
                "    | map(attribute='entity_id')\n"
                "    | list\n"
                "%}"
            ),
        ),
        (
            (
                "{%- if is_state('binary_sensor.front_door', 'on') and"
                " is_state('alarm_control_panel.home', 'armed_away') -%}\nyes\n"
                "{%- endif %}"
            ),
            (
                "{%- if\n"
                "  is_state('binary_sensor.front_door', 'on')\n"
                "  and is_state('alarm_control_panel.home', 'armed_away')\n"
                "-%}\n"
                "  yes\n"
                "{%- endif %}"
            ),
        ),
        # A long one after text wraps from the indentation of its line.
        (
            (
                "  The doors are {{ states.binary_sensor | selectattr("
                "'attributes.device_class', 'eq', 'door') | list | count }} open"
            ),
            (
                "  The doors are {{\n"
                "    states.binary_sensor\n"
                "      | selectattr('attributes.device_class', 'eq', 'door')\n"
                "      | list\n"
                "      | count\n"
                "  }} open"
            ),
        ),
        # Nothing to break at, but it fits on a line of its own.
        (
            (
                "{% set found.batteries = found.batteries + [battery.name ~ ' ('"
                " ~ battery.state ~ '%)'] %}"
            ),
            (
                "{% set found.batteries =\n"
                "  found.batteries + [battery.name ~ ' (' ~ battery.state ~ '%)']\n"
                "%}"
            ),
        ),
        # The filter of a loop is where a loop breaks first.
        (
            (
                "{% for battery in states.sensor if battery.attributes.device_class"
                " == 'battery' and battery.state | float < 20 %}{% endfor %}"
            ),
            (
                "{% for battery in\n"
                "  states.sensor\n"
                "  if battery.attributes.device_class == 'battery' and battery.state"
                " | float < 20\n"
                "%}{% endfor %}"
            ),
        ),
        # Wrapped inside a block, from the block's indentation.
        (
            (
                "{%- if x -%}\n{{ states.light | selectattr('state', 'eq', 'on')"
                " | map(attribute='entity_id') | list }}\n{%- endif %}"
            ),
            (
                "{%- if x -%}\n"
                "  {{\n"
                "    states.light\n"
                "      | selectattr('state', 'eq', 'on')\n"
                "      | map(attribute='entity_id')\n"
                "      | list\n"
                "  }}\n"
                "{%- endif %}"
            ),
        ),
    ],
)
def test_wraps_long_tags(template: str, formatted: str) -> None:
    """Test a tag too long for a line is wrapped, and a short one is not."""
    assert format_template(template) == formatted
    assert format_template(formatted) == formatted


@pytest.mark.parametrize(
    "template",
    [
        # A short one after text on its line stays in the sentence.
        (
            "The sun is doing what it does best right now, which is being"
            " {{ states('sun.sun') }} today"
        ),
        # A block tag without an expression to wrap.
        (
            "{% macro a_long_macro_name(first_argument, second_argument, third_argument,"
            " fourth) %}{% endmacro %}"
        ),
        # Nothing to break at.
        "{{ a_very_long_name_of_a_variable_that_nobody_should_ever_write_but_someone_will_anyway }}",
    ],
)
def test_does_not_wrap(template: str) -> None:
    """Test a long tag that has no good place to break stays on its line."""
    assert format_template(template) == template


def test_refuses_what_parses_differently() -> None:
    """Test a result that parses to another tree is never given back."""
    with patch.object(formatting, "_format", return_value="{{ y }}"):
        assert format_template("{{ x }}") == "{{ x }}"


def test_never_raises() -> None:
    """Test a failure inside the formatter leaves the template alone."""
    with patch.object(formatting, "_format", side_effect=RuntimeError):
        assert format_template("{{x}}") == "{{x}}"


def test_indents_a_capture_block_with_keyword_arguments() -> None:
    """Test the `=` of a keyword argument does not make a capture block a set."""
    template = (
        "{%- set text | replace(old='a', new='b') -%}\n"
        "{{x}}\n"
        "{%- endset -%}\n"
        "{%- if a -%}\n"
        "{{b}}\n"
        "{%- endif -%}"
    )

    assert format_template(template) == (
        "{%- set text | replace(old='a', new='b') -%}\n"
        "  {{ x }}\n"
        "{%- endset -%}\n"
        "{%- if a -%}\n"
        "  {{ b }}\n"
        "{%- endif -%}"
    )


def test_a_failing_check_leaves_the_template_alone() -> None:
    """Test a check that cannot compare the two trees means: not sure."""
    with patch.object(formatting, "renders_the_same", side_effect=RecursionError):
        assert format_template("{{x}}") == "{{x}}"


def test_a_number_python_refuses_is_a_parse_error() -> None:
    """Test a number past Python's digit limit is said, not raised."""
    template = "{{ " + "9" * 5000 + " }}"

    assert parse_error(template) is not None
    assert not renders_the_same(template, template)
    assert format_template(template) == template


def test_renders_the_same() -> None:
    """Test the check compares what Jinja compiles, not the text."""
    assert renders_the_same("{{x}}", "{{ x }}")
    assert renders_the_same('{{ "a" }}', "{{ 'a' }}")
    assert not renders_the_same("{{ x }} ", "{{ x }}")
    assert not renders_the_same("{% if x %} a{% endif %}", "{% if x %}a{% endif %}")
    assert not renders_the_same("{{ x }}", "{{ x ")


def test_every_template_in_the_tests() -> None:
    """Test every template Spook's tests hold formats to the same tree, once."""
    spec = importlib.util.spec_from_file_location(
        "reader_differential", ROOT / "script" / "reader_differential.py"
    )
    assert spec
    assert spec.loader
    reader_differential = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader_differential)
    templates = reader_differential.collect_corpus(ROOT / "tests")["templates"]

    assert templates
    for template in templates:
        formatted = format_template(template)
        assert formatted == template or renders_the_same(template, formatted)
        assert format_template(formatted) == formatted, template

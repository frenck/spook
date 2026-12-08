"""Tests for Spook's template formatter."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from unittest.mock import patch

import pytest

from custom_components.spook.templates import formatting
from custom_components.spook.templates.formatting import (
    format_template,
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


def test_keeps_line_breaks_inside_a_tag() -> None:
    """Test a long expression broken over lines keeps its lines."""
    template = "{{\n  states.light\n    |selectattr('state','eq','on')\n    | list\n}}"

    assert format_template(template) == (
        "{{\n  states.light\n    | selectattr('state', 'eq', 'on')\n    | list\n}}"
    )


def test_refuses_what_parses_differently() -> None:
    """Test a result that parses to another tree is never given back."""
    with patch.object(formatting, "_format", return_value="{{ y }}"):
        assert format_template("{{ x }}") == "{{ x }}"


def test_never_raises() -> None:
    """Test a failure inside the formatter leaves the template alone."""
    with patch.object(formatting, "_format", side_effect=RuntimeError):
        assert format_template("{{x}}") == "{{x}}"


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

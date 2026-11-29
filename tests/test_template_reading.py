"""The foundation of the template reader: parsing, spans, the lookup table.

What the reader finds is held to the construct matrix in
`test_template_reading_side_by_side.py`. This holds the parts it stands on:
that every literal is placed in the source exactly, that a template it
cannot read says so, that Home Assistant's environment parses the way the
spans assume, and that the table of lookups is Home Assistant's own.
"""

# pylint: disable=protected-access
from __future__ import annotations

import inspect
import logging
import sys
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from jinja2 import TemplateError, nodes
from jinja2.ext import Extension
import pytest

from homeassistant.helpers.template import TemplateEnvironment

from custom_components.spook import template_reading
from custom_components.spook.template_reading import (
    HANDING_ON,
    LOOKUPS,
    MAKES_SOMETHING_ELSE,
    TAKES_NO_VALUE,
    Arguments,
    Hands,
    How,
    Kind,
    Span,
    TemplateReading,
    Unread,
    entity_ids_in_reading,
    entity_ids_in_template,
    read_template,
    templates_in_configuration,
    values_given_to_templates,
)
from tests.template_reading_helpers import (
    HARD_CASES,
    corpus_templates,
    hard_case_templates,
    matrix_templates,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from tests.template_reading_helpers import Template


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations() -> None:
    """Start no Home Assistant for every test; the one that needs it asks."""


def _every_template() -> list[Template]:
    """Return the matrix, the corpus and the hard cases, each template once."""
    seen: set[str] = set()
    found = []
    for template in (*matrix_templates(), *corpus_templates(), *hard_case_templates()):
        if template.template not in seen:
            seen.add(template.template)
            found.append(template)
    return found


def _literal_value(text: str) -> object:
    """Return what Jinja makes of a piece of source, read on its own."""
    tree = template_reading._environment().parse("{{ " + text + " }}")  # noqa: SLF001
    output = tree.body[0]
    assert isinstance(output, nodes.Output)
    assert len(output.nodes) == 1
    assert isinstance(output.nodes[0], nodes.Const)
    return output.nodes[0].value


def _span_problems(template: str, span: Span, value: str) -> list[str]:
    """Return what is wrong with one span: not quoted, or not the value."""
    text = template[span.start : span.end]
    if len(text) < 2 or text[0] not in "'\"" or text[-1] not in "'\"":  # noqa: PLR2004
        return [f"{span} is no quoted literal: {text!r}"]
    if (read_back := _literal_value(text)) != value:
        return [f"{span} reads back as {read_back!r}, not {value!r}"]
    return []


# What may not be read in the three sets, and why: templates core cannot
# compile either.
_NOT_READ = {
    "a_template_with_a_syntax_error": Unread.SYNTAX,
    "a_template_with_an_unclosed_block": Unread.SYNTAX,
    "a_template_with_an_unknown_tag": Unread.SYNTAX,
    "a_template_with_an_unclosed_string": Unread.SYNTAX,
    "a_template_opened_and_never_closed": Unread.SYNTAX,
    "deep_parentheses_too_deep_for_core": Unread.TOO_DEEP,
    "deep_lists_too_deep_for_core": Unread.TOO_DEEP,
    "does not parse": Unread.SYNTAX,
    "does not lex": Unread.SYNTAX,
    "an escape that does not exist": Unread.SYNTAX,
    "a comment inside an expression": Unread.SYNTAX,
}


def test_only_what_core_cannot_compile_goes_unread() -> None:
    """A template goes unread for its syntax or its depth, never for its spans."""
    unread = {
        template.origin: reading.unread
        for template in _every_template()
        if (reading := read_template(template.template, template.shadowed)).unread
    }

    assert unread == _NOT_READ


def test_every_finding_reads_back_from_its_span() -> None:
    """`template[start:end]` of each finding is the literal, and its value.

    A finding without a span is one without one literal behind it: spelled
    out after `states.`, or built from several.
    """
    problems: list[str] = []
    findings = 0
    for template in _every_template():
        reading = read_template(template.template, template.shadowed)
        for finding in (*reading.findings, *reading.written):
            findings += 1
            if finding.span is None:
                spelled_out = finding.lookup == "states."
                built = "~" in template.template or "+" in template.template
                if not (spelled_out or built):
                    problems.append(f"{template.origin}: {finding} has no span")
                continue
            problems.extend(
                f"{template.origin}: {problem}"
                for problem in _span_problems(
                    template.template, finding.span, finding.value
                )
            )

    assert not problems
    assert findings > 1000  # noqa: PLR2004 - the sets are this large


def test_every_literal_is_placed() -> None:
    """Every string literal of every template has a span that reads back.

    Not only the findings: a later fix may rewrite any literal. That every
    string in the source is taken by one literal exactly is checked by the
    reader itself, which would leave the template unread otherwise.
    """
    problems: list[str] = []
    literals = 0
    for template in _every_template():
        if (parsed := _parsed(template.template)) is None:
            continue

        tree, spans = parsed
        for node in template_reading._every_node(tree):  # noqa: SLF001
            if not isinstance(node, nodes.Const) or not isinstance(node.value, str):
                continue
            literals += 1
            span = spans[id(node)]
            problems.extend(
                f"{template.origin}: {problem}"
                for problem in _span_problems(template.template, span, node.value)
            )

    assert not problems
    assert literals > 2000  # noqa: PLR2004


def _parsed(template: str) -> tuple[nodes.Template, dict[int, Span]] | None:
    """Return the tree and spans of a template, or `None` when it cannot be read."""
    try:
        return template_reading._parse(template)  # noqa: SLF001
    except template_reading._CouldNotRead, TemplateError, RecursionError:  # noqa: SLF001
        return None


def _quoted(value: str, quote: str) -> str:
    """Return a value as a Jinja literal in the given quote."""
    return quote + value.replace("\\", "\\\\").replace(quote, "\\" + quote) + quote


def test_a_literal_rewritten_by_its_span_changes_nothing_else() -> None:
    """Rewrite each literal by its span: the new tree differs in that one only.

    What a fix flow will do, on every literal of every template up to a
    size that keeps this fast. The new value has both quotes, a backslash
    and a ghost in it.
    """
    rewrites = 0
    for template in _every_template():
        source = template.template
        if len(source) > 5000:  # noqa: PLR2004
            continue
        if (parsed := _parsed(source)) is None:
            continue

        tree, spans = parsed
        for node in template_reading._every_node(tree):  # noqa: SLF001
            if not isinstance(node, nodes.Const) or not isinstance(node.value, str):
                continue
            span = spans[id(node)]
            new_value = node.value + "_renamed 'q\" \\ 👻"
            rewritten = (
                source[: span.start]
                + _quoted(new_value, source[span.start])
                + source[span.end :]
            )
            new_tree, _ = template_reading._parse(rewritten)  # noqa: SLF001

            old_value, node.value = node.value, new_value
            try:
                assert new_tree == tree, f"{template.origin}: {rewritten!r}"
            finally:
                node.value = old_value
            rewrites += 1

    assert rewrites > 900  # noqa: PLR2004


@pytest.mark.parametrize(
    ("template", "spans"),
    [
        ("{{ 'light.' 'kitchen' }}", [Span(3, 21, folded=True)]),
        ("{{ states('a') }}", [Span(10, 13)]),
        ("\r\n{{ states('a') }}", [Span(12, 15)]),
        ("x\r{{ states('👻') }}", [Span(12, 15)]),
        ("  {{- states('a') }}", [Span(13, 16)]),
    ],
)
def test_spans_are_in_the_template_as_held(template: str, spans: list[Span]) -> None:
    """Offsets count code points of the template as held, not stripped."""
    _tree, found = template_reading._parse(template)  # noqa: SLF001

    assert sorted(found.values(), key=lambda span: span.start) == spans


def test_the_environment_parses_the_way_the_spans_assume() -> None:
    """Home Assistant's environment adds no tag or stream change of its own.

    The spans lean on Jinja's lexer handing its tokens to the parser as
    they are. A tag Home Assistant adds, or an extension that rewrites the
    source or the stream, could take or add tokens behind the reader's
    back. Also run against Home Assistant's development branch.
    """
    environment = TemplateEnvironment(None)

    tags = {
        tag for extension in environment.iter_extensions() for tag in extension.tags
    }
    assert tags == {"do", "break", "continue"}

    for extension in environment.iter_extensions():
        assert type(extension).preprocess is Extension.preprocess, extension
        assert type(extension).filter_stream is Extension.filter_stream, extension

    assert environment.line_statement_prefix is None
    assert environment.line_comment_prefix is None
    assert not environment.trim_blocks
    assert not environment.lstrip_blocks
    assert not environment.keep_trailing_newline


def _parameters(function: object) -> tuple[tuple[str, ...], int, tuple[str, ...]]:
    """Return a function's positional parameters, how many are needed, its keywords."""
    # `states` is an object that answers every attribute, `__wrapped__` too.
    if not (inspect.isfunction(function) or inspect.ismethod(function)):
        function = function.__call__  # type: ignore[operator]
    signature = inspect.signature(function)  # type: ignore[arg-type]
    positional = [
        parameter
        for parameter in signature.parameters.values()
        if parameter.kind
        in (parameter.POSITIONAL_ONLY, parameter.POSITIONAL_OR_KEYWORD)
    ]
    keyword_only = tuple(
        parameter.name
        for parameter in signature.parameters.values()
        if parameter.kind is parameter.KEYWORD_ONLY
    )
    required = sum(parameter.default is parameter.empty for parameter in positional)
    return tuple(parameter.name for parameter in positional), required, keyword_only


# What Home Assistant offers only with `hass`, and looks nothing up a
# literal could name: the time, the registries as a whole, and its issues.
_LOOKS_UP_NOTHING_BY_NAME = frozenset(
    {
        "areas",
        "floors",
        "issue",
        "issues",
        "now",
        "relative_time",
        "time_since",
        "time_until",
        "timedelta_string",
        "today_at",
        "utcnow",
    }
)


async def test_the_lookups_are_home_assistants(hass: HomeAssistant) -> None:
    """Every lookup in the table is Home Assistant's, with its forms and parameters.

    And nothing Home Assistant offers with `hass` is missing from the table,
    unless it looks nothing up by name. A new lookup in Home Assistant fails
    this until it is in the table.
    """
    environment = TemplateEnvironment(hass)
    plain = TemplateEnvironment(None)

    for name, lookup in LOOKUPS.items():
        assert (name in environment.globals) is lookup.as_function, name
        assert (name in environment.filters) is lookup.as_filter, name
        assert (name in environment.tests) is lookup.as_test, name

        if lookup.arguments is not Arguments.NAMED:
            function = environment.globals[name]
            positional, _required, _keywords = _parameters(function)
            assert positional == ("args",) or not positional, name
            assert inspect.signature(function).parameters["args"].kind is (
                inspect.Parameter.VAR_POSITIONAL
            ), name
            continue

        forms = [
            registry[name]
            for registry, offered in (
                (environment.globals, lookup.as_function),
                (environment.filters, lookup.as_filter),
                (environment.tests, lookup.as_test),
            )
            if offered
        ]
        for function in forms:
            assert _parameters(function) == (
                lookup.parameters,
                lookup.required,
                lookup.keyword_only,
            ), name
        assert set(lookup.takes) <= set(lookup.parameters), name

    offered_with_hass = {
        name
        for registry, without in (
            (environment.globals, plain.globals),
            (environment.filters, plain.filters),
            (environment.tests, plain.tests),
        )
        for name in registry
        if name not in without
    }
    assert offered_with_hass - set(LOOKUPS) == _LOOKS_UP_NOTHING_BY_NAME


async def test_what_hands_a_value_on_is_home_assistants(hass: HomeAssistant) -> None:
    """Every filter and function is in exactly one table, with its forms.

    A lookup, one that hands a value on, one that makes something else of
    it, or one that takes no value. A new filter or function in
    Home Assistant fails this until somebody says which it is.
    """
    environment = TemplateEnvironment(hass)
    tables = [set(LOOKUPS), set(HANDING_ON), MAKES_SOMETHING_ELSE, TAKES_NO_VALUE]
    for number, table in enumerate(tables):
        for other in tables[number + 1 :]:
            assert not table & other

    for name, entry in HANDING_ON.items():
        assert (name in environment.filters) is entry.as_filter, name
        assert (name in environment.globals) is entry.as_function, name
        assert set(entry.handed) <= {*entry.parameters, "*args"}, name
        assert entry.hands in Hands

    classified = set(LOOKUPS) | set(HANDING_ON) | MAKES_SOMETHING_ELSE
    assert set(environment.filters) - classified == set()
    assert set(environment.globals) - classified - TAKES_NO_VALUE == set()


# Templates and values built to make a reader raise or hang.
_HOSTILE_TEMPLATES = [
    "",
    " ",
    "\n\t",
    "{{",
    "}}",
    "{%",
    "%}",
    "{#",
    "{{ }}",
    "{% %}",
    "{{ " + "9" * 4301 + " }}",
    "{{ 0x" + "f" * 20_000 + " }}",
    "{{ 1e99999 }}",
    "{{ " + "(" * 5000 + "1" + ")" * 5000 + " }}",
    "{{ " + "[" * 5000 + "]" * 5000 + " }}",
    "{{ " + "not " * 5000 + "1 }}",
    "{{ " + " ~ ".join(["'light.'"] * 5000) + " }}",
    "{{ lamps" + "[0]" * 3000 + " }}",
    "{{ lamps" + " | first" * 3000 + " }}",
    "{% set x = x %}{{ states(x) }}",
    "{% set x = x[0] %}{{ states(x.y) }}",
    "{% set ns = namespace(a=ns) %}{% set ns.a = ns %}{{ states(ns.a.a) }}",
    "{% set x = 'light.kitchen' %}" + "{% set x = x or x %}" * 200 + "{{ states(x) }}",
    "{% set x = ['light.kitchen'] %}" + "{% set x = x + x %}" * 200 + "{{ expand(x) }}",
    "{{ states(min()) }}{{ states(shuffle()) }}{{ [][::] }}{{ x | batch }}",
    "{% macro states() %}{% endmacro %}" * 3 + "{{ states('light.kitchen') }}",
    # Each way to `x` is used another way, so none is followed once only.
    "{% set x = "
    + "[" * 25
    + "'light.a'"
    + "]" * 25
    + " %}"
    + "{% set x = x[0] or x[1] %}" * 25
    + "{{ states(x) }}",
    "{% set x = trigger.state %}"
    + "{% if a %}{% set x = x %}{% else %}{% set x = x %}{% endif %}" * 25
    + "{{ x == 'light.a' }}",
]


@pytest.mark.parametrize("template", _HOSTILE_TEMPLATES)
def test_nothing_makes_the_reader_raise(template: str) -> None:
    """Whatever the template, an answer of the right type comes back."""
    given = {
        "x": [None, 1, ["light.a"], "light.kitchen", {None: [{}], 1: "light.b"}],
        "lamps": [None],
    }

    reading = read_template(template)
    assert isinstance(reading, TemplateReading)
    assert isinstance(entity_ids_in_reading(reading, given=given), frozenset)
    assert isinstance(
        entity_ids_in_reading(reading, written_is_reference=True, given=given),
        frozenset,
    )


@pytest.mark.parametrize(
    "config",
    [
        None,
        1,
        [],
        {},
        {"variables": {None: "{{ x }}", 1: [None]}},
        {"variables": {"a": {"b": "{{"}}},
    ],
)
def test_nothing_in_a_configuration_makes_the_reader_raise(config: object) -> None:
    """Whatever the configuration, an answer of the right type comes back."""
    assert isinstance(templates_in_configuration(config), list)
    assert isinstance(values_given_to_templates(config), dict)


def test_a_value_given_that_is_no_text_finds_nothing() -> None:
    """A value that is no text is left out, and the text next to it counts."""
    reading = read_template("{{ states(lamp) }}")

    assert entity_ids_in_reading(
        reading, given={"lamp": [None, 1, "light.kitchen"]}
    ) == {"light.kitchen"}


@pytest.mark.parametrize(
    ("template", "given", "expected"),
    [
        ("{{ states(lamp | first) }}", "light.kitchen", set()),
        (
            "{{ states(lamp[0]) }}",
            ["light.kitchen", "light.hallway"],
            {"light.kitchen"},
        ),
        (
            "{{ states(lamp | last) }}",
            ["light.kitchen", "light.hallway"],
            {"light.hallway"},
        ),
        ("{{ states(lamp[5]) }}", ["light.kitchen"], set()),
        ("{{ states(lamp.kitchen) }}", {"kitchen": "light.kitchen"}, {"light.kitchen"}),
        ("{{ states(lamp.bedroom) }}", {"kitchen": "light.kitchen"}, set()),
        (
            "{{ states(lamp[room]) }}",
            {"a": "light.a", "b": "light.b"},
            {"light.a", "light.b"},
        ),
        ("{{ states(lamp[0].entity_id) }}", [{"entity_id": "light.a"}], {"light.a"}),
        ("{{ states(lamp[0]) }}", ["{{ 'light.kitchen' }}"], set()),
        (
            "{% for x in lamp.values() %}{{ states(x) }}{% endfor %}",
            {"a": "light.a"},
            {"light.a"},
        ),
        ("{% for x in lamp %}{{ states(x) }}{% endfor %}", {"light.a": 1}, {"light.a"}),
        ("{{ states(lamp) }}", ["light.a"], set()),
        ("{{ expand(lamp) }}", [["light.a"], "light.b"], {"light.a", "light.b"}),
        ("{{ expand(lamp) }}", {"light.a": "light.b"}, {"light.a"}),
        (
            "{% macro m(x) %}{% endmacro %}{{ m(lamp) }}",
            {"light.a": "light.b"},
            {"light.a", "light.b"},
        ),
    ],
)
def test_a_value_given_is_taken_where_the_template_uses_it(
    template: str, given: object, expected: set[str]
) -> None:
    """A pick or a member of a value the configuration gives is that part of it."""
    reading = read_template(template)

    assert entity_ids_in_reading(reading, given={"lamp": [given]}) == expected


def test_mappings_given_in_another_order_are_both_kept() -> None:
    """Equal mappings in another order have another first key, so both count."""
    config = {
        "actions": [
            {"variables": {"lamps": {"light.a": 0, "light.b": 0}}},
            {"variables": {"lamps": {"light.b": 0, "light.a": 0}}},
        ]
    }

    given = values_given_to_templates(config)

    assert entity_ids_in_template("{{ states(lamps | first) }}", given=given) == {
        "light.a",
        "light.b",
    }


def test_a_name_is_followed_once_per_way_it_is_used() -> None:
    """A name given from itself again and again costs one look per `set`.

    `x or x` is the `x` before it, twice. Followed both ways at every step,
    25 of them are 33 million looks.
    """
    template = "{% set x = 'light.kitchen' %}" + "{% set x = x or x %}" * 25
    template += "{{ states(x) }}"
    looks = 0
    follow = template_reading._Reader._follow  # noqa: SLF001

    def counted(reader: object, *args: object) -> None:
        nonlocal looks
        looks += 1
        follow(reader, *args)  # type: ignore[arg-type]

    with patch.object(template_reading._Reader, "_follow", counted):  # noqa: SLF001
        found = entity_ids_in_template(template)

    assert found == {"light.kitchen"}
    assert looks < 100  # noqa: PLR2004 - about two per `set`, not millions


def test_a_name_is_followed_so_deep_and_no_deeper() -> None:
    """Past `_FOLLOWING_LIMIT` names, nothing is found: silence, not a guess."""
    limit = template_reading._FOLLOWING_LIMIT  # noqa: SLF001

    def chain(length: int) -> str:
        names = "".join(
            f"{{% set lamp{number + 1} = lamp{number} %}}" for number in range(length)
        )
        return (
            f"{{% set lamp0 = 'light.kitchen' %}}{names}{{{{ states(lamp{length}) }}}}"
        )

    assert entity_ids_in_template(chain(limit - 1)) == {"light.kitchen"}
    assert entity_ids_in_template(chain(limit)) == frozenset()


def test_the_same_literal_in_two_places_is_two_findings() -> None:
    """Equal literals in two branches keep a span each: a rewrite changes both."""
    template = (
        "{% if flag %}{% set lamp = 'light.kitchen' %}"
        "{% else %}{% set lamp = 'light.kitchen' %}{% endif %}{{ states(lamp) }}"
    )
    reading = read_template(template)

    first, second = (finding.span for finding in reading.findings)
    assert first != second
    for span in (first, second):
        assert template[span.start : span.end] == "'light.kitchen'"  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("template", "uses"),
    [
        # The macro holds in the `with` only.
        (
            (
                "{% with %}{% macro states(x) %}{% endmacro %}{% endwith %}"
                "{{ states('light.kitchen') }}"
            ),
            {(How.LOOKED_UP, "states")},
        ),
        (
            "{% macro states(x) %}{% endmacro %}{{ states('light.kitchen') }}",
            {(How.HANDED_ON, "states")},
        ),
        # Either the template's own or Home Assistant's, by `flag`.
        (
            (
                "{% if flag %}{% set states = replacement %}{% endif %}"
                "{{ states('light.kitchen') }}"
            ),
            {(How.HANDED_ON, "states"), (How.LOOKED_UP, "states")},
        ),
        (
            (
                "{% if flag %}{% set states = a %}{% else %}{% set states = b %}"
                "{% endif %}{{ states('light.kitchen') }}"
            ),
            {(How.HANDED_ON, "states")},
        ),
        (
            "{{ iif(value=is_state('light.kitchen', 'on'), if_true='yes') }}",
            {(How.LOOKED_UP, "is_state")},
        ),
        (
            "{{ ['light.kitchen'] | map('expand', 'group.extra') | list }}",
            {(How.LOOKED_UP, "expand")},
        ),
    ],
)
def test_a_name_is_what_is_in_force_where_it_is_used(
    template: str, uses: set[tuple[How, str]]
) -> None:
    """How a literal is used follows the names in force at that point."""
    reading = read_template(template)

    assert {(finding.how, finding.lookup) for finding in reading.findings} == uses


@pytest.mark.parametrize(
    ("template", "picked"),
    [
        ("{{ states(['light.kitchen', 'light.hallway'] | first) }}", "'light.kitchen'"),
        (
            (
                "{% set lamps = {'kitchen': 'light.kitchen'} %}{% set targets = lamps %}"
                "{{ states(targets.kitchen) }}"
            ),
            "'light.kitchen'",
        ),
    ],
)
def test_a_value_picked_or_followed_keeps_the_span_of_its_literal(
    template: str, picked: str
) -> None:
    """Found through a pick or a name, a finding points at the literal itself."""
    (finding,) = read_template(template).findings

    assert template[finding.span.start : finding.span.end] == picked  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("template", "unread"),
    [
        ("{{ states('light.kitchen' }}", Unread.SYNTAX),
        ("{{ 'unterminated }}", Unread.SYNTAX),
        (
            "{{ expand(" + "[" * 1000 + "'light.kitchen'" + "]" * 1000 + ") }}",
            Unread.TOO_DEEP,
        ),
    ],
)
def test_a_template_that_cannot_be_read_says_so(template: str, unread: Unread) -> None:
    """Could not read is not the same as read and found nothing.

    The old readers hide the difference; one of them even lets the
    `RecursionError` escape.
    """
    reading = read_template(template)

    assert reading.unread is unread
    assert reading.findings == reading.written == reading.names == ()
    assert entity_ids_in_reading(reading) == frozenset()
    assert read_template("{{ 1 }}").unread is None


def test_a_number_too_long_for_python_leaves_the_template_unread() -> None:
    """More digits than Python turns into a number: Jinja's lexer raises.

    How many that is can be set when Python starts, so the test sets it.
    """
    limit = sys.get_int_max_str_digits()
    sys.set_int_max_str_digits(4300)
    try:
        reading = read_template("{{ states(" + "9" * 4301 + ") }}")
    finally:
        sys.set_int_max_str_digits(limit)

    assert reading.unread is Unread.SYNTAX
    assert reading.findings == reading.written == reading.names == ()


@pytest.mark.parametrize(
    "template",
    [
        # `x` is used two ways, and each `set` doubles the ways to the first
        # one: 25 of them are 33 million follows.
        "{% set x = "
        + "[" * 25
        + "'light.a'"
        + "]" * 25
        + " %}"
        + "{% set x = x[0] or x[1] %}" * 25
        + "{{ states(x) }}",
        # Two branches give `x` from the `x` before them, 25 times over.
        "{% set x = trigger.state %}"
        + "{% if a %}{% set x = x %}{% else %}{% set x = x %}{% endif %}" * 25
        + "{{ x == 'light.a' }}",
    ],
)
def test_a_template_that_takes_too_much_following_is_given_up_on(
    template: str,
) -> None:
    """Past its budget of follows, a template is unread: not read in part."""
    follows = 0
    spend = template_reading._Reader._spend_a_follow  # noqa: SLF001

    def counted(reader: object) -> None:
        nonlocal follows
        follows += 1
        spend(reader)  # type: ignore[arg-type]

    with patch.object(template_reading._Reader, "_spend_a_follow", counted):  # noqa: SLF001
        reading = read_template(template)

    assert reading.unread is Unread.TOO_MUCH_WORK
    assert reading.findings == reading.written == reading.names == ()
    assert follows < 3000  # noqa: PLR2004 - the budget of this template, not millions


def test_spans_that_do_not_add_up_leave_the_template_unread(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A literal the parser hook did not see makes the template unread, said once.

    Jinja moving its string parsing elsewhere would do this. At runtime it
    reads nothing and says so at debug, once per template, and never raises
    into a repair.
    """
    template = "{{ states('light.spans_that_do_not_add_up') }}"
    with (
        patch.object(
            template_reading._SpanParser,  # noqa: SLF001
            "parse_primary",
            template_reading.Parser.parse_primary,
        ),
        caplog.at_level(logging.DEBUG),
    ):
        first = read_template(template)
        second = read_template(template)

    assert first.unread is second.unread is Unread.SPANS
    said = [
        record for record in caplog.records if "spans_that_do_not" in record.message
    ]
    assert len(said) == 1


def test_a_rewritten_source_leaves_the_template_unread() -> None:
    """An extension that rewrites the source would move every offset."""
    environment = template_reading._environment()  # noqa: SLF001
    with patch.object(
        environment, "preprocess", lambda source, *_args, **_kwargs: source + " "
    ):
        reading = read_template("{{ states('light.rewritten') }}")

    assert reading.unread is Unread.REWRITTEN


def test_a_finding_says_what_it_may_be_and_how_it_is_used() -> None:
    """One record per template, each finding with its kinds, use and span."""
    template = "{{ labels('kitchen') }}{{ states.light.hall }}{{ my_macro('x.y') }}"
    reading = read_template(template, frozenset({"my_macro"}))

    labels, macro, states = sorted(reading.findings, key=lambda finding: finding.lookup)
    assert (labels.value, labels.kinds, labels.how) == (
        "kitchen",
        (Kind.ENTITY_ID, Kind.DEVICE_ID, Kind.AREA_ID),
        How.LOOKED_UP,
    )
    assert template[labels.span.start : labels.span.end] == "'kitchen'"  # type: ignore[union-attr]
    assert (states.value, states.span, states.any_case) == ("light.hall", None, True)
    assert (macro.value, macro.how, macro.lookup) == ("x.y", How.HANDED_ON, "my_macro")


def test_names_are_left_to_whoever_renders_the_template() -> None:
    """A name the template does not give a value is in the record, by name."""
    reading = read_template("{{ states(lamp) }}{{ target }}")

    assert [(finding.value, finding.how) for finding in reading.names] == [
        ("lamp", How.LOOKED_UP),
        ("target", How.WRITTEN),
    ]
    assert entity_ids_in_reading(reading, given={"lamp": ["Light.Kitchen"]}) == {
        "light.kitchen"
    }
    assert entity_ids_in_reading(reading, given={"target": ["light.a, light.b"]}) == (
        frozenset()
    )
    # Written next to what `states` gives, the name is no item of the output.
    assert (
        entity_ids_in_reading(
            reading, written_is_reference=True, given={"target": ["light.a, light.b"]}
        )
        == frozenset()
    )
    assert entity_ids_in_reading(
        read_template("{{ target }}"),
        written_is_reference=True,
        given={"target": ["light.a, light.b"]},
    ) == {"light.a", "light.b"}


def test_the_hard_cases_are_all_there() -> None:
    """The spike's hard cases stay in the set, one per name."""
    assert len(HARD_CASES) == len(hard_case_templates())


def test_a_variable_under_the_data_of_an_event_is_not_handed_out() -> None:
    """Test `variables` in the data of an event are somebody's own data.

    A script hands `reply` out as its response, so what that variable writes
    is a reference. The data of an event can hold a `variables` with a
    `reply` of its own: that one is handed to nobody.
    """
    config = {
        "variables": {"reply": "{{ 'light.kitchen' }}"},
        "sequence": [
            {
                "event": "example",
                "event_data": {"variables": {"reply": "{{ 'light.hallway' }}"}},
            },
            {"stop": "Done", "response_variable": "reply"},
        ],
    }

    assert templates_in_configuration(config) == [
        ("{{ 'light.kitchen' }}", True),
        ("{{ 'light.hallway' }}", False),
    ]


def test_loops_inside_loops_are_not_walked_again_and_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test working out what a template writes does not double per loop.

    A loop is walked more than once to see what a second run adds. With
    loops inside loops that was twice as often for every loop around one:
    twenty of them took seconds, thirty would not have come back.
    """
    depth = 30
    template = (
        "".join(
            f"{{% for lamp_{level} in ['light.a', 'light.b'] %}}"
            for level in range(depth)
        )
        + "{{ states(lamp_0) }}{{ lamp_0 }}"
        + "{% endfor %}" * depth
    )

    walked = 0
    output_walk = template_reading._OutputWalk  # noqa: SLF001
    walk_once = output_walk._loop_once  # noqa: SLF001

    def _counting(walk: Any, node: Any, states: Any) -> Any:
        nonlocal walked
        walked += 1
        return walk_once(walk, node, states)

    monkeypatch.setattr(output_walk, "_loop_once", _counting)

    reading = read_template(template)

    assert reading.unread is None
    assert [finding.value for finding in reading.findings] == ["light.a", "light.b"]
    # A handful per loop, for the few states the output can be in.
    assert walked <= depth * 8

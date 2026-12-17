"""The foundation of the template reader: parsing, spans, the lookup table.

What the reader finds is held to the construct matrix in
`test_template_reading_side_by_side.py`. This holds the parts it stands on:
that every literal is placed in the source exactly, that a template it
cannot read says so, that Home Assistant's environment parses the way the
spans assume, and that the table of lookups is Home Assistant's own. And
the attribute and state pairs, what the registries' lookups are handed,
and what the trigger ID and the ID of a user are held against, form by
form, where the matrix has one row for a family of them.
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

from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.reading import (
    attribute_pairs_in_configuration,
    tokens_in_template,
    HANDING_ON,
    LOOKUPS,
    MAKES_SOMETHING_ELSE,
    TAKES_NO_VALUE,
    Arguments,
    ComparedState,
    Hands,
    How,
    Kind,
    ProbedAttribute,
    Span,
    TemplateReading,
    Unread,
    attribute_pairs_in_reading,
    attribute_pairs_in_template,
    config_entry_ids_in_reading,
    config_entry_ids_in_template,
    device_ids_in_reading,
    device_ids_in_template,
    entity_ids_in_reading,
    entity_ids_in_template,
    integrations_in_reading,
    integrations_in_template,
    lookups_in_reading,
    lookups_in_template,
    not_entity_ids_in_reading,
    read_names_in_configuration,
    read_names_in_reading,
    read_names_in_template,
    read_template,
    registry_lookups_in_reading,
    registry_lookups_in_template,
    state_pairs_in_reading,
    state_pairs_in_template,
    templates_in_configuration,
    trigger_ids_in_reading,
    trigger_ids_in_template,
    user_ids_in_reading,
    user_ids_in_template,
    values_given_to_templates,
    whole_literal_lookups,
)
from tests.templates.template_reading_helpers import (
    HARD_CASES,
    corpus_templates,
    hard_case_templates,
    matrix_templates,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from tests.templates.template_reading_helpers import Template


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


def test_every_pair_reads_back_from_its_spans() -> None:
    """The attribute or state of a pair reads back from its span, like its entity.

    A second half without a span is an attribute spelled out as a name, or
    text built from several literals.
    """
    problems: list[str] = []
    pairs = 0
    for template in _every_template():
        reading = read_template(template.template, template.shadowed)
        for pair in (*reading.attributes, *reading.states):
            pairs += 1
            for value, span in (
                (pair.value, pair.span),
                (pair.entity.value, None if pair.named else pair.entity.span),
            ):
                if span is not None:
                    problems.extend(
                        f"{template.origin}: {problem}"
                        for problem in _span_problems(template.template, span, value)
                    )
            if pair.span is None and f".{pair.value}" not in template.template:
                built = "~" in template.template or "+" in template.template
                if not built:
                    problems.append(f"{template.origin}: {pair} has no span")

    assert not problems
    assert pairs > 400  # noqa: PLR2004 - the sets are this large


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
        for node in template_reading.every_node(tree):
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
        tree, spans, _raw_texts = template_reading._parse(template)  # noqa: SLF001
    except template_reading._CouldNotRead, TemplateError, RecursionError:  # noqa: SLF001
        return None
    return tree, spans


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
        for node in template_reading.every_node(tree):
            if not isinstance(node, nodes.Const) or not isinstance(node.value, str):
                continue
            span = spans[id(node)]
            new_value = node.value + "_renamed 'q\" \\ 👻"
            rewritten = (
                source[: span.start]
                + _quoted(new_value, source[span.start])
                + source[span.end :]
            )
            new_tree, _, _ = template_reading._parse(rewritten)  # noqa: SLF001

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
    _tree, found, _raw_texts = template_reading._parse(template)  # noqa: SLF001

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
    # The same for the pairs: a `not` 5000 deep, a chain of comparisons, a
    # list of states, defaults on defaults, and a state object given from
    # itself in two branches 25 times over.
    "{{ " + "not " * 5000 + "is_state('light.a', 'on') }}",
    "{{ states('light.a')" + " == 'on'" * 3000 + " }}",
    "{{ is_state('light.a', [" + "'on', " * 5000 + "]) }}",
    "{{ states('light.a')" + " | default('off')" * 3000 + " == 'on' }}",
    "{{ state_attr('light.a', " + " ~ ".join(["'b'"] * 5000) + ") }}",
    "{{ states.light.a.attributes" + "['b']" * 3000 + " }}",
    "{% set x = states.light.a %}"
    + "{% if a %}{% set x = x %}{% else %}{% set x = x %}{% endif %}" * 25
    + "{{ x.state == 'on' }}",
    (
        "{{ x | select('is_state') }}{{ x | map('state_attr') }}{{ is_state() }}"
        "{{ state_attr(*x) }}{{ is_state('light.a', **x) }}{{ states(x, *y) == 'on' }}"
    ),
    "{% set states = states %}{{ states('light.a') == 'on' }}{{ x is eq }}",
    # The registries' lookups, handed what the given values hold, spread,
    # mapped over, and short of an argument.
    (
        "{{ device_attr(x, 'a') }}{{ area_entities(x | first) }}{{ x | map('labels') }}"
        "{{ label_entities(*x) }}{{ floor_name(**x) }}{{ x is is_device_attr }}"
        "{{ config_entry_attr(x[1]) }}{{ integration_entities(x.y) }}{{ labels() }}"
    ),
    # The trigger ID and the user, held against what the given values hold,
    # chained 3000 times, given from themselves in two branches 25 times over.
    "{{ trigger.id" + " == x" * 3000 + " }}{{ context.user_id in x }}",
    "{% set t = trigger %}"
    + "{% if a %}{% set t = t %}{% else %}{% set t = t %}{% endif %}" * 25
    + "{{ t.id == 'a' }}{{ t.to_state.context.user_id == 'b' }}",
    (
        "{{ trigger[1:] == 'a' }}{{ is_state_attr(*x) }}{{ x is is_state_attr }}"
        "{{ state_attr(x) == 'b' }}{{ x.attributes.get() == 'c' }}{{ trigger.id is eq }}"
        "{{ is_state_attr('person.a', 'user_id', **x) }}{{ trigger.id is in x, y }}"
    ),
    # Each branch adds a key, so each `set` doubles the lookups the name may
    # start: 20 of them are a million paths, each paid for.
    "{% set t = trigger %}"
    + "{% if a %}{% set t = t.a %}{% else %}{% set t = t.b %}{% endif %}" * 20
    + "{{ t.id == 'x' }}",
    "{% set c = context %}"
    + "{% if a %}{% set c = c.a %}{% else %}{% set c = c.b %}{% endif %}" * 20
    + "{{ c.user_id == 'x' }}",
    # Raw inside raw, 500 deep. The first `endraw` ends the outer block, so
    # its text holds 499 `raw` that never close; closed 500 times over, the
    # template around it does not parse either. And a text nested too deep
    # for Python's stack.
    "{% raw %}" * 500 + "{{ states('light.a') }}" + "{% endraw %}",
    "{% raw %}" * 500 + "{{ states('light.a') }}" + "{% endraw %}" * 500,
    "{% raw %}{{ " + "(" * 5000 + "states('light.a')" + ")" * 5000 + " }}{% endraw %}",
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
    assert isinstance(attribute_pairs_in_reading(reading, given=given), frozenset)
    assert isinstance(state_pairs_in_reading(reading, given=given), frozenset)
    assert isinstance(device_ids_in_reading(reading, given=given), frozenset)
    for kind in ("areas", "floors", "labels"):
        assert isinstance(
            registry_lookups_in_reading(reading, kind, given=given), frozenset
        )
    assert isinstance(lookups_in_reading(reading, given=given), frozenset)
    assert isinstance(config_entry_ids_in_reading(reading, given=given), frozenset)
    assert isinstance(integrations_in_reading(reading, given=given), frozenset)
    assert isinstance(trigger_ids_in_reading(reading, given=given), frozenset)
    assert isinstance(user_ids_in_reading(reading, given=given), frozenset)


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


def test_namespace_set_blocks_take_no_steps_of_their_own() -> None:
    """Test set blocks on a namespace keep the earlier value, however many there are.

    Each block keeps what was in force before it, as it is: read through,
    each would be one more step, and past `_FOLLOWING_LIMIT` the value the
    repairs find would be gone.
    """
    limit = template_reading._FOLLOWING_LIMIT  # noqa: SLF001
    template = (
        "{% set ns = namespace(lamp='light.kitchen') %}"
        + "{% set ns.lamp %}text{% endset %}" * (limit + 8)
        + "{{ states(ns.lamp) }}"
    )

    assert entity_ids_in_template(template) == {"light.kitchen"}


def test_a_long_chain_of_members_keeps_the_rest_of_the_reading() -> None:
    """Test a name given a member of itself, over and over, loses nothing else.

    Worked out one member deeper each time, what the member at the end is
    called on would go past Python's recursion limit, and the template would
    not be read at all. Past `_FOLLOWING_LIMIT` it is a doubt instead:
    `test_template_sureness`.
    """
    template = (
        "{{ states('light.kitchen') }}{% set t = trigger %}"
        + "{% set t = t.a %}" * 1000
        + "{{ t.lower() }}"
    )

    assert entity_ids_in_template(template) == {"light.kitchen"}


def test_a_namespace_set_block_keeps_what_the_new_namespace_holds() -> None:
    """Test a set block after a new namespace keeps its value, not the old one's."""
    template = (
        "{% set ns = namespace(lamp='light.kitchen') %}"
        "{% set ns.lamp = 'light.old' %}"
        "{% set ns = namespace(lamp='light.new') %}"
        "{% set ns.lamp %}text{% endset %}"
        "{{ states(ns.lamp) }}"
    )

    assert entity_ids_in_template(template) == {"light.new"}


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
        # Each branch adds a key, so each `set` doubles the lookups the name may
        # start: 20 of them are a million paths, each paid for.
        "{% set t = trigger %}"
        + "{% if a %}{% set t = t.a %}{% else %}{% set t = t.b %}{% endif %}" * 20
        + "{{ t.id == 'x' }}",
        "{% set c = context %}"
        + "{% if a %}{% set c = c.a %}{% else %}{% set c = c.b %}{% endif %}" * 20
        + "{{ c.user_id == 'x' }}",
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


# The text of a `raw` block that is a template of its own is a template
# rendered further on, an MQTT discovery `value_template` for one: what it
# looks up is a real, indirect reference (Frenck, October 2026, confirmed
# 2026-11-30).
@pytest.mark.parametrize(
    ("template", "entity_ids"),
    [
        pytest.param(
            "{% raw %}{{ states('light.a') }}{% endraw %}", {"light.a"}, id="one"
        ),
        pytest.param(
            "{% raw %}{{ states('light.a') }} {{ is_state('light.b', 'on') }}"
            "{% endraw %}{{ states('light.c') }}{% raw %}{{ states.light.d }}"
            "{% endraw %}",
            {"light.a", "light.b", "light.c", "light.d"},
            id="several",
        ),
        pytest.param(
            "a  {%- raw -%}  {{ states('light.a') }}  {%- endraw -%}  b",
            {"light.a"},
            id="with stripping",
        ),
        pytest.param(
            "x\r\n{% raw %}\r\n{{ states('light.a') }}\r\n{% endraw %}",
            {"light.a"},
            id="windows line endings",
        ),
        pytest.param(
            "{% macro m() %}{% raw %}{{ states('light.a') }}{% endraw %}"
            "{% endmacro %}{% set t %}{% raw %}{{ states('light.b') }}"
            "{% endraw %}{% endset %}",
            {"light.a", "light.b"},
            id="in a macro and a block set",
        ),
        pytest.param(
            "{% if x %}{% raw %}{{ states('light.a') }}{% endraw %}{% endif %}",
            {"light.a"},
            id="under an if that may run",
        ),
        # A branch that never runs passes nothing on.
        pytest.param(
            "{% if false %}{% raw %}{{ states('light.a') }}{% endraw %}{% endif %}",
            set(),
            id="under an if that never runs",
        ),
        pytest.param(
            "{% raw %}states('light.a'), light.b{% endraw %}",
            set(),
            id="no template",
        ),
        # Text outside any expression is never read as a template, and
        # neither is a string an expression writes out: that is one written
        # literal, no entity ID.
        pytest.param("states('light.a') }}", set(), id="plain text"),
        pytest.param(
            "{{ \"{{ states('light.a') }}\" }}", set(), id="a string written out"
        ),
        # The first `endraw` ends the block, so the `raw` inside is never
        # closed: the inner text does not parse.
        pytest.param(
            "{% raw %}{% raw %}{{ states('light.a') }}{% endraw %}",
            set(),
            id="raw inside raw",
        ),
    ],
)
def test_the_text_of_a_raw_block_is_read_as_a_template(
    template: str, entity_ids: set[str]
) -> None:
    """What the text of a `raw` block looks up is a reference, placed where it is written."""
    reading = read_template(template)

    assert reading.unread is None
    assert entity_ids_in_reading(reading) == entity_ids
    assert entity_ids_in_reading(reading, written_is_reference=True) == entity_ids
    for finding in reading.findings:
        if finding.span is not None:
            assert not _span_problems(template, finding.span, finding.value)


def test_a_raw_block_that_does_not_parse_leaves_the_template_read() -> None:
    """A syntax error inside the text leaves that text unread, not the template."""
    reading = read_template(
        "{% raw %}{{ states('light.a' }}{% endraw %}{{ states('light.b') }}"
    )

    assert reading.unread is None
    assert entity_ids_in_reading(reading) == {"light.b"}


def test_a_literal_in_a_raw_block_points_at_it() -> None:
    """The span of a literal in the text is where it is written in the template."""
    template = "a\r\n  {%- raw -%}\r\n {{ is_state('light.' 'a', \"on\") }}{% endraw %}"
    reading = read_template(template)

    (finding,) = reading.findings
    (pair,) = reading.states
    assert finding.span == Span(31, 43, folded=True)
    assert template[finding.span.start : finding.span.end] == "'light.' 'a'"
    assert pair.entity == finding
    assert template[pair.span.start : pair.span.end] == '"on"'  # type: ignore[union-attr]
    assert not _span_problems(template, pair.span, "on")  # type: ignore[arg-type]


def test_what_a_raw_block_names_is_in_every_view_it_belongs_to() -> None:
    """Lookups, comparisons and pairs count; its names, output and runs do not.

    What it looks up keeps how and where: the lookups of the registries read
    it like any other. A name in it, what it writes, and what it holds the
    trigger ID or a user against belong to whoever renders it later, not to
    the configuration around this template.
    """
    reading = read_template(
        "{% raw %}"
        "{{ is_state('light.a', 'on') }}{{ state_attr('light.b', 'brightness') }}"
        "{{ area_entities('Kitchen') }}{{ trigger.entity_id == 'light.c' }}"
        "{{ states(lamp) == 'off' }}{{ 'light.written' }}"
        "{{ trigger.id == 'motion' }}{{ context.user_id == 'abc' }}"
        "{% endraw %}"
    )
    given = {"lamp": ["light.given"]}

    assert all(finding.in_raw for finding in reading.findings)
    assert {
        (finding.value, finding.how, finding.lookup) for finding in reading.findings
    } == {
        ("light.a", How.LOOKED_UP, "is_state"),
        ("light.b", How.LOOKED_UP, "state_attr"),
        ("Kitchen", How.LOOKED_UP, "area_entities"),
        ("light.c", How.COMPARED, ""),
    }
    assert reading.names == reading.written == ()
    assert entity_ids_in_reading(reading, written_is_reference=True, given=given) == {
        "light.a",
        "light.b",
        "light.c",
    }
    assert state_pairs_in_reading(reading, given=given) == {("light.a", "on")}
    assert attribute_pairs_in_reading(reading, given=given) == {
        ("light.b", "brightness")
    }
    assert registry_lookups_in_reading(reading, "areas") == {"Kitchen"}
    assert trigger_ids_in_reading(reading) == frozenset()
    assert user_ids_in_reading(reading) == frozenset()


def test_a_raw_block_spends_the_budget_of_the_template_around_it() -> None:
    """Following names in the text counts against the template, not on its own.

    Each text alone is well within a budget; thirty of them are not.
    """
    text = (
        "{% set x = "
        + "[" * 8
        + "'light.a'"
        + "]" * 8
        + " %}"
        + "{% set x = x[0] or x[1] %}" * 8
        + "{{ states(x) }}"
    )
    raw = "{% raw %}" + text + "{% endraw %}"

    assert entity_ids_in_reading(read_template(text)) == {"light.a"}
    assert entity_ids_in_reading(read_template(raw)) == {"light.a"}
    assert read_template(raw * 30).unread is Unread.TOO_MUCH_WORK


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


# Home Assistant compares these as text, and never renders them.
NEVER_RENDERED = "{{ states('sensor.gone') }}"


@pytest.mark.parametrize(
    "config",
    [
        pytest.param(
            {"trigger": "state", "entity_id": "light.a", "to": NEVER_RENDERED},
            id="to",
        ),
        pytest.param(
            {"platform": "state", "entity_id": "light.a", "from": [NEVER_RENDERED]},
            id="from, old style",
        ),
        pytest.param(
            {"triggers": [{"trigger": "state", "not_to": NEVER_RENDERED}]},
            id="not_to, in a group",
        ),
        pytest.param(
            {
                "wait_for_trigger": [
                    {"trigger": "state", "attribute": "a", "not_from": NEVER_RENDERED}
                ]
            },
            id="not_from, wait for trigger",
        ),
        pytest.param(
            {"trigger": "spook.state_changed", "options": {"to": [NEVER_RENDERED]}},
            id="Spook's state trigger",
        ),
        pytest.param(
            {"condition": "state", "entity_id": "light.a", "state": NEVER_RENDERED},
            id="state condition",
        ),
        pytest.param(
            {"if": [{"condition": "state", "state": ["on", NEVER_RENDERED]}]},
            id="state condition in an if",
        ),
    ],
)
def test_what_a_state_trigger_or_condition_compares_as_text_is_not_a_template(
    config: dict[str, Any],
) -> None:
    """Test the states a state trigger or condition takes are not read."""
    assert not templates_in_configuration(config)


@pytest.mark.parametrize(
    "config",
    [
        pytest.param(
            {
                "trigger": "state",
                "entity_id": "light.a",
                "to": "on",
                "for": NEVER_RENDERED,
            },
            id="for",
        ),
        pytest.param(
            {"condition": "template", "value_template": NEVER_RENDERED},
            id="template condition",
        ),
        pytest.param(
            {"action": "notify.notify", "data": {"to": NEVER_RENDERED}},
            id="to in a payload",
        ),
        pytest.param(
            {
                "event": "haunt",
                "event_data": {"condition": "state", "state": NEVER_RENDERED},
            },
            id="a state condition's shape in a payload",
        ),
        pytest.param(
            {"variables": {"wanted": {"trigger": "state", "to": NEVER_RENDERED}}},
            id="a state trigger's shape in a variable",
        ),
        pytest.param(
            {
                "repeat": {
                    "for_each": [{"condition": "state", "state": NEVER_RENDERED}],
                    "sequence": [],
                }
            },
            id="a state condition's shape in the items of a repeat",
        ),
        pytest.param(
            {
                "variables": {
                    "wanted": {
                        "nested": {"condition": "state", "state": NEVER_RENDERED}
                    }
                }
            },
            id="a state condition's shape deep in a variable",
        ),
        pytest.param(
            {
                "repeat": {
                    "for_each": [
                        {"x": {"condition": "state", "state": NEVER_RENDERED}}
                    ],
                    "sequence": [],
                }
            },
            id="a state condition's shape deep in the items of a repeat",
        ),
        pytest.param(
            {
                "action": "notify.notify",
                "data": {"deep": [{"trigger": "state", "to": NEVER_RENDERED}]},
            },
            id="a state trigger's shape deep in a payload",
        ),
        pytest.param(
            {"attributes": {"condition": "state", "state": NEVER_RENDERED}},
            id="a template entity's attributes shaped like a state condition",
        ),
        pytest.param(
            {"sensor": [{"attributes": {"trigger": "state", "to": NEVER_RENDERED}}]},
            id="a template entity's attributes shaped like a state trigger",
        ),
        pytest.param(
            {
                "trigger": "spook.state_changed",
                "options": {"to": ["on"], "for": NEVER_RENDERED},
            },
            id="for of Spook's state trigger",
        ),
        pytest.param(
            {"trigger": "device", "domain": "climate", "to": NEVER_RENDERED},
            id="another trigger with a to",
        ),
    ],
)
def test_templates_next_to_what_is_compared_as_text_are_read(
    config: dict[str, Any],
) -> None:
    """Test rendered templates, and data, with the same keys are still read."""
    assert templates_in_configuration(config) == [(NEVER_RENDERED, False)]


# A key Home Assistant renders, and the value next to it.
KEY = "{{ states('input_text.field') }}"
VALUE = "{{ states('sensor.value') }}"


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        pytest.param(
            {"action": "light.turn_on", "data": {KEY: 50}},
            [(KEY, False)],
            id="a key of data",
        ),
        pytest.param(
            {"action": "light.turn_on", "data": {KEY: VALUE}},
            [(KEY, False), (VALUE, False)],
            id="a key before its value",
        ),
        pytest.param(
            {"action": "notify.notify", "data": {"data": {"deep": [{KEY: 1}]}}},
            [(KEY, False)],
            id="a key deep in data",
        ),
        pytest.param(
            {"event": "haunt", "event_data": {KEY: 1}},
            [(KEY, False)],
            id="a key of the data of an event",
        ),
        pytest.param(
            {"variables": {"wanted": {KEY: 1}}},
            [(KEY, False)],
            id="a key in the value of a variable",
        ),
        pytest.param(
            {"repeat": {"for_each": [{KEY: 1}], "sequence": []}},
            [(KEY, False)],
            id="a key of the items of a repeat",
        ),
    ],
)
def test_a_templated_key_of_data_is_read(
    config: dict[str, Any], expected: list[tuple[str, bool]]
) -> None:
    """Test Home Assistant renders the keys of data, so they are read.

    `template_complex` renders a key the same way as its value, at any
    depth.
    """
    assert templates_in_configuration(config) == expected


def test_a_templated_key_in_a_variable_handed_out_is_a_reference() -> None:
    """Test a key in a variable a script hands out is judged like its values."""
    config = {
        "variables": {"reply": {KEY: 1}},
        "sequence": [{"stop": "Done", "response_variable": "reply"}],
    }

    assert templates_in_configuration(config) == [(KEY, True)]


@pytest.mark.parametrize(
    "config",
    [
        pytest.param({"variables": {KEY: 1}}, id="the name of a variable"),
        pytest.param(
            {"trigger_variables": {KEY: 1}}, id="the name of a trigger variable"
        ),
        pytest.param({"attributes": {KEY: "on"}}, id="the name of an attribute"),
        pytest.param(
            {"sensor": [{"attributes": {KEY: "on"}}]},
            id="the name of an attribute of a template entity",
        ),
        pytest.param(
            {"trigger": "state", "entity_id": "light.a", KEY: "on"},
            id="a key of a trigger",
        ),
        pytest.param(
            {"condition": "and", "conditions": [{KEY: "on"}]},
            id="a key of a condition",
        ),
        pytest.param(
            {"action": "light.turn_on", "target": {KEY: "light.a"}},
            id="a key of a target",
        ),
    ],
)
def test_a_key_that_is_never_rendered_is_not_read(config: dict[str, Any]) -> None:
    """Test a key outside data is plain text, whatever it looks like."""
    assert not templates_in_configuration(config)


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


def _one_of(state: str, *listed: str) -> ComparedState:
    """Return a state held to be one of a list, the way the state reader names it."""
    return ComparedState(state, negative=False, listed=frozenset(listed))


def _not_one_of(state: str, *listed: str) -> ComparedState:
    """Return a state held to not be any of a list, `listed` or just itself."""
    return ComparedState(state, negative=True, listed=frozenset(listed or (state,)))


_ON = {("light.a", "on")}
_not_on = {("light.a", _not_one_of("on"))}


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Called, and as a test. Home Assistant offers no `is_state` filter.
        ("{{ is_state('light.a', 'on') }}", _ON),
        ("{{ 'light.a' is is_state('on') }}", _ON),
        ("{{ 'light.a' | is_state('on') }}", set()),
        # Bound the way Python binds `StateExtension.is_state(entity_id, state)`.
        ("{{ is_state(entity_id='light.a', state='on') }}", _ON),
        ("{{ is_state('light.a', state='on') }}", _ON),
        ("{{ 'light.a' is is_state(state='on') }}", _ON),
        ("{{ is_state('light.a', 'on', state='off') }}", set()),
        ("{{ is_state('light.a', value='on') }}", set()),
        ("{{ is_state('light.a', *wanted) }}", set()),
        # A list, of literals only. A tuple never matches.
        (
            "{{ is_state('light.a', ['on', 'off']) }}",
            {
                ("light.a", _one_of("on", "on", "off")),
                ("light.a", _one_of("off", "on", "off")),
            },
        ),
        ("{{ is_state('light.a', ['on', wanted]) }}", set()),
        ("{{ is_state('light.a', ('on', 'off')) }}", set()),
        ("{{ is_state('light.a', []) }}", set()),
        # Compared, either way around, and `in` a list or a tuple.
        ("{{ states('light.a') == 'on' }}", _ON),
        ("{{ 'on' == states('light.a') }}", _ON),
        ("{{ states('light.a') != 'on' }}", _not_on),
        ("{{ 'on' != states('light.a') }}", _not_on),
        (
            "{{ states('light.a') in ['on', 'off'] }}",
            {
                ("light.a", _one_of("on", "on", "off")),
                ("light.a", _one_of("off", "on", "off")),
            },
        ),
        (
            "{{ states('light.a') not in ('on', 'off') }}",
            {
                ("light.a", _not_one_of("on", "on", "off")),
                ("light.a", _not_one_of("off", "on", "off")),
            },
        ),
        ("{{ states('light.a') in ['on'] }}", _ON),
        # A text in the state, or the state in a text, looks for a piece.
        ("{{ 'on' in states('light.a') }}", set()),
        ("{{ states('light.a') in 'on off' }}", set()),
        ("{{ states('light.a') in ('on') }}", set()),
        # Chained, like Python: each comparison of two on its own.
        (
            "{{ 'off' != states('light.a') == 'on' }}",
            {("light.a", _not_one_of("off")), ("light.a", "on")},
        ),
        # The comparing tests are the operators.
        ("{{ states('light.a') is eq 'on' }}", _ON),
        ("{{ states('light.a') is equalto 'on' }}", _ON),
        ("{{ states('light.a') is ne 'on' }}", _not_on),
        ("{{ states('light.a') is not eq 'on' }}", _not_on),
        (
            "{{ states('light.a') is not in ['on', 'off'] }}",
            {
                ("light.a", _not_one_of("on", "on", "off")),
                ("light.a", _not_one_of("off", "on", "off")),
            },
        ),
        # A `not` turns around what stands right behind it, a second one
        # turns it back. In front of a chain it turns around all of it, and
        # in front of an `and` or `or` each side of it.
        ("{{ not is_state('light.a', 'on') }}", _not_on),
        ("{{ not (is_state('light.a', 'on')) }}", _not_on),
        ("{{ not not is_state('light.a', 'on') }}", _ON),
        ("{{ 'light.a' is not is_state('on') }}", _not_on),
        ("{{ not 'light.a' is not is_state('on') }}", _ON),
        ("{{ not states('light.a') == 'on' }}", _not_on),
        ("{{ not states('light.a') != 'on' }}", _ON),
        ("{{ not (states('light.a') == 'on' == evening) }}", _ON),
        ("{{ not (is_state('light.a', 'on') and evening) }}", _not_on),
        # A `not` compared once more is taken as written.
        ("{{ (not is_state('light.a', 'on')) == false }}", _ON),
        ("{{ (not states('light.a') == 'on') is false }}", _ON),
        ("{{ not is_state('light.a', 'on') == false }}", _ON),
        # Run on each item: `reject` keeps the ones that are not.
        (
            "{{ ['light.a', 'light.b'] | select('is_state', 'on') | list }}",
            {("light.a", "on"), ("light.b", "on")},
        ),
        (
            "{{ ['light.a', 'light.b'] | reject('is_state', 'on') | list }}",
            {("light.a", _not_one_of("on")), ("light.b", _not_one_of("on"))},
        ),
        ("{{ ['light.a'] | select('is_state', state='on') | list }}", _ON),
        ("{{ ['light.a'] | map('is_state', 'on') | list }}", set()),
        ("{{ [] | select('is_state', 'on') | list }}", set()),
        # The state of a state object, written out or subscripted.
        ("{{ states.light.a.state == 'on' }}", _ON),
        ("{{ states['light.a'].state == 'on' }}", _ON),
        ("{{ states.light['a'].state == 'on' }}", _ON),
        ("{{ states.light.a.attributes.state == 'on' }}", set()),
        ("{{ trigger.to_state.state == 'on' }}", set()),
        # `states` as a filter is the same lookup.
        ("{{ 'light.a' | states == 'on' }}", _ON),
        # Made pretty for people, it is not the state.
        ("{{ states('light.a', rounded=True) == 'on' }}", set()),
        ("{{ states('light.a', True) == 'on' }}", set()),
        ("{{ states('light.a', with_unit=true) == 'on' }}", set()),
        ("{{ states('light.a', rounded=precise) == 'on' }}", set()),
        ("{{ states('light.a', rounded=false, with_unit=false) == 'on' }}", _ON),
        ("{{ 'light.a' | states(rounded=True) == 'on' }}", set()),
        # Through a filter that changes it, it is not the state either.
        ("{{ states('light.a') | lower == 'on' }}", set()),
        ("{{ states('light.a') | trim == 'on' }}", set()),
        ("{{ states('light.a') ~ '' == 'on' }}", set()),
        ("{% set lamp = states('light.a') | lower %}{{ lamp == 'on' }}", set()),
        # `default` never replaces what `states()` gives, unless told to
        # replace what is false too. After `.state` it replaces what an
        # entity that is not there gives.
        ("{{ states('light.a') | default('off') == 'on' }}", _ON),
        ("{{ states('light.a') | d('off', false) == 'on' }}", _ON),
        ("{{ states('light.a') | default('off', true) == 'on' }}", set()),
        ("{{ states('light.a') | default('off', boolean=true) == 'on' }}", set()),
        ("{{ states.light.a.state | default('off') == 'off' }}", set()),
        # The state given a name, and the state object.
        ("{% set lamp = states('light.a') %}{{ lamp == 'on' }}", _ON),
        ("{% set lamp = states.light.a %}{{ lamp.state == 'on' }}", _ON),
        (
            (
                "{% set lamp = states['light.a'] %}{% set same = lamp %}"
                "{{ same.state != 'on' }}"
            ),
            _not_on,
        ),
        # The entity from a `set`, a loop and a macro argument.
        ("{% set lamp = 'light.a' %}{{ is_state(lamp, 'on') }}", _ON),
        (
            (
                "{% for lamp in ['light.a', 'light.b'] %}{{ states(lamp) == 'on' }}"
                "{% endfor %}"
            ),
            {("light.a", "on"), ("light.b", "on")},
        ),
        (
            (
                "{% macro lit(lamp) %}{{ is_state(lamp, 'on') }}{% endmacro %}"
                "{{ lit('light.a') }}"
            ),
            _ON,
        ),
        # The state is a literal, or no pair: never a guess.
        ("{{ is_state('light.a', wanted) }}", set()),
        ("{{ states('light.a') == 'o' ~ suffix }}", set()),
        ("{{ states('light.a') == 'o' ~ 'n' }}", _ON),
        ("{{ states('light.a') == states('light.b') }}", set()),
        # A branch a constant test never takes is no pair.
        ("{% if false %}{{ is_state('light.a', 'on') }}{% endif %}", set()),
        (
            "{{ is_state('light.b', 'on') if false else is_state('light.a', 'on') }}",
            _ON,
        ),
        # The template's own `states` and `is_state`, and somebody's methods.
        (
            (
                "{% set states = mine %}{{ states('light.a') == 'on' }}"
                "{{ states.light.a.state == 'on' }}"
            ),
            set(),
        ),
        (
            (
                "{% macro is_state(a, b) %}{% endmacro %}{{ is_state('light.a', 'on') }}"
                "{{ 'light.b' is is_state('on') }}"
            ),
            {("light.b", "on")},
        ),
        (
            "{{ helper.is_state('light.a', 'on') }}{{ helper.states('light.a') == 'on' }}",
            set(),
        ),
    ],
)
def test_a_state_pair_is_read_the_way_home_assistant_runs_it(
    template: str, expected: set[tuple[str, str | ComparedState]]
) -> None:
    """A state held against an entity, in every form Home Assistant takes it."""
    assert state_pairs_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Called, as a filter, and as a test: only the forms Home Assistant
        # offers (`StateExtension`, extensions/state.py).
        ("{{ state_attr('light.a', 'b') }}", {("light.a", "b")}),
        ("{{ 'light.a' | state_attr('b') }}", {("light.a", "b")}),
        ("{{ 'light.a' is state_attr('b') }}", set()),
        ("{{ is_state_attr('light.a', 'b', 1) }}", {("light.a", "b")}),
        ("{{ 'light.a' is is_state_attr('b', 1) }}", {("light.a", "b")}),
        ("{{ 'light.a' | is_state_attr('b', 1) }}", set()),
        ("{{ state_attr_translated('light.a', 'b') }}", {("light.a", "b")}),
        ("{{ 'light.a' | state_attr_translated('b') }}", {("light.a", "b")}),
        # Each by the name of its own parameter.
        ("{{ state_attr('light.a', name='b') }}", {("light.a", "b")}),
        ("{{ state_attr('light.a', attribute='b') }}", set()),
        ("{{ state_attr_translated('light.a', attribute='b') }}", {("light.a", "b")}),
        ("{{ state_attr_translated('light.a', name='b') }}", set()),
        (
            "{{ is_state_attr(entity_id='light.a', name='b', value=1) }}",
            {("light.a", "b")},
        ),
        ("{{ state_attr('light.a') }}", set()),
        # Run on each item.
        (
            "{{ ['light.a', 'light.b'] | map('state_attr', 'b') | list }}",
            {("light.a", "b"), ("light.b", "b")},
        ),
        (
            "{{ ['light.a'] | select('is_state_attr', 'b', 1) | list }}",
            {("light.a", "b")},
        ),
        ("{{ ['light.a'] | select('state_attr', 'b') | list }}", set()),
        # On a state object: a name, a subscript, and `.get()` as Python
        # takes it.
        ("{{ states.light.a.attributes.b }}", {("light.a", "b")}),
        ("{{ states.light.a.attributes['b'] }}", {("light.a", "b")}),
        ("{{ states.light.a.attributes.get('b') }}", {("light.a", "b")}),
        ("{{ states.light.a.attributes.get('b', 0) }}", {("light.a", "b")}),
        ("{{ states.light.a.attributes.get('b', 0, 1) }}", set()),
        ("{{ states.light.a.attributes.get(key='b') }}", set()),
        ("{{ states['light.a'].attributes.b }}", {("light.a", "b")}),
        ("{{ states.light['a'].attributes.b }}", {("light.a", "b")}),
        ("{% set lamp = states.light.a %}{{ lamp.attributes.b }}", {("light.a", "b")}),
        ("{{ trigger.to_state.attributes.b }}", set()),
        # A method of the mapping is found before an attribute of its name.
        ("{{ states.light.a.attributes.items() | list }}", set()),
        ("{{ states.light.a.attributes['items'] }}", {("light.a", "items")}),
        # The entity from a `set`, a loop and a macro argument.
        ("{% set lamp = 'light.a' %}{{ state_attr(lamp, 'b') }}", {("light.a", "b")}),
        (
            (
                "{% for lamp in ['light.a', 'light.b'] %}{{ state_attr(lamp, 'b') }}"
                "{% endfor %}"
            ),
            {("light.a", "b"), ("light.b", "b")},
        ),
        (
            (
                "{% macro level(lamp) %}{{ state_attr(lamp, 'b') }}{% endmacro %}"
                "{{ level('light.a') }}"
            ),
            {("light.a", "b")},
        ),
        # The attribute is a literal, or no pair.
        ("{{ state_attr('light.a', attribute) }}", set()),
        ("{{ state_attr('light.a', 'b' ~ 'c') }}", {("light.a", "bc")}),
        ("{{ state_attr('light.a', 'b' ~ suffix) }}", set()),
        # A branch a constant test never takes is no pair.
        ("{% if false %}{{ state_attr('light.a', 'b') }}{% endif %}", set()),
        ("{{ states.light.a.attributes.b if 0 else 1 }}", set()),
        # The template's own, and somebody's methods. A name of the
        # template's hides no filter.
        (
            (
                "{% set state_attr = mine %}{{ state_attr('light.a', 'b') }}"
                "{{ 'light.b' | state_attr('c') }}"
            ),
            {("light.b", "c")},
        ),
        (
            "{% set states = mine %}{{ states.light.a.attributes.b }}",
            set(),
        ),
        ("{{ helper.state_attr('light.a', 'b') }}", set()),
    ],
)
def test_an_attribute_pair_is_read_the_way_home_assistant_runs_it(
    template: str, expected: set[tuple[str, str]]
) -> None:
    """An attribute read of an entity, in every form Home Assistant takes it."""
    assert attribute_pairs_in_template(template) == expected


PROBED = {("light.a", ProbedAttribute("b"))}
READ = {("light.a", "b")}


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Asked whether it is there, in every way that only asks that.
        ("{{ state_attr('light.a', 'b') is not none }}", PROBED),
        ("{{ state_attr('light.a', 'b') is none }}", PROBED),
        ("{{ state_attr('light.a', 'b') is defined }}", PROBED),
        ("{{ state_attr('light.a', 'b') is number }}", PROBED),
        ("{{ state_attr('light.a', 'b') != none }}", PROBED),
        ("{{ none == state_attr('light.a', 'b') }}", PROBED),
        ("{{ state_attr('light.a', 'b') in [none, 'x'] }}", PROBED),
        ("{{ 'light.a' | state_attr('b') is none }}", PROBED),
        ("{{ states.light.a.attributes.b is defined }}", PROBED),
        ("{{ states.light.a.attributes.b is number }}", PROBED),
        ("{{ state_attr('light.a', 'b') is sequence }}", PROBED),
        ("{{ states.light.a.attributes.get('b') is none }}", PROBED),
        # A name set to it, only asked about, or only used where it holds
        # a value. Issue #3229.
        ("{% set s = state_attr('light.a', 'b') %}{{ s is not none }}", PROBED),
        (
            (
                "{% set s = state_attr('light.a', 'b') %}"
                "{{ s | int if zha and s is number else 0 }}"
            ),
            PROBED,
        ),
        (
            "{% set s = state_attr('light.a', 'b') %}{% if s %}{{ s }}{% endif %}",
            PROBED,
        ),
        (
            ("{% set s = state_attr('light.a', 'b') %}{{ s is not none and s > 3 }}"),
            PROBED,
        ),
        # Only asked whether it is true, on either side of the `and`.
        (
            (
                "{% set s = state_attr('light.a', 'b') %}"
                "{{ s | int if enabled and s else 0 }}"
            ),
            PROBED,
        ),
        (
            (
                "{% set s = state_attr('light.a', 'b') %}"
                "{% if flag and s %}{{ s }}{% endif %}"
            ),
            PROBED,
        ),
        (
            (
                "{% set s = states.light.a.attributes.b %}"
                "{{ s | int if s is defined else 0 }}"
            ),
            PROBED,
        ),
        # Read for what it holds.
        ("{{ state_attr('light.a', 'b') }}", READ),
        ("{{ state_attr('light.a', 'b') == 3 }}", READ),
        ("{{ state_attr('light.a', 'b') in ['x', 'y'] }}", READ),
        ("{{ is_state_attr('light.a', 'b', 3) is none }}", READ),
        ("{% set s = state_attr('light.a', 'b') %}{{ s | int }}", READ),
        ("{% set s = state_attr('light.a', 'b') %}{{ flag and s }}", READ),
        # Missing, it reads as undefined here, which is not `none`.
        ("{{ states.light.a.attributes.b is not none }}", READ),
        ("{{ states.light.a.attributes.b != none }}", READ),
        # Undefined is empty and can be indexed: it passes as a sequence.
        ("{{ states.light.a.attributes.b is sequence }}", READ),
        (
            (
                "{% set s = states.light.a.attributes.b %}"
                "{{ s | int if s is not none else 0 }}"
            ),
            READ,
        ),
        # The guard was on what the name held before.
        (
            (
                "{% if s %}{% set s = state_attr('light.a', 'b') %}"
                "{{ s + 1 }}{% endif %}"
            ),
            READ,
        ),
        # Used outside of where the test holds.
        (
            "{% set s = state_attr('light.a', 'b') %}{{ s | int if s is none }}",
            READ,
        ),
        (
            (
                "{% set s = state_attr('light.a', 'b') %}"
                "{% if s is defined %}{{ s }}{% endif %}"
            ),
            READ,
        ),
        (
            (
                "{% set s = state_attr('light.a', 'b') %}"
                "{% if s %}{% else %}{{ s }}{% endif %}"
            ),
            READ,
        ),
        # Set and never asked about is no question.
        ("{% set s = state_attr('light.a', 'b') %}", READ),
        # A name given another value too may hold that one where it is used.
        (
            ("{% set s = state_attr('light.a', 'b') %}{% set s = 1 %}{{ s is none }}"),
            READ,
        ),
        # Read outright too, it has to be there.
        (
            (
                "{{ state_attr('light.a', 'b') is none }}"
                "{{ state_attr('light.a', 'b') }}"
            ),
            READ,
        ),
    ],
)
def test_an_attribute_only_asked_about_is_a_probe(
    template: str, expected: set[tuple[str, str | ProbedAttribute]]
) -> None:
    """An attribute read only to see whether the entity has it says so."""
    assert attribute_pairs_in_template(template) == expected


FIXED = {"source": frozenset({"a"})}
READ_IN_B = "{{ state_attr('light.a', 'b') }}"


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Only where `source` is `b`, which it never is. Issue #3245.
        (f"{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}", set()),
        (
            (
                f"{{% if source == 'a' %}}{{% elif source == 'b' %}}{READ_IN_B}"
                "{% endif %}"
            ),
            set(),
        ),
        (f"{{% if source in ['b', 'c'] %}}{READ_IN_B}{{% endif %}}", set()),
        (f"{{% if source == 'b' and x %}}{READ_IN_B}{{% endif %}}", set()),
        ("{{ source == 'b' and state_attr('light.a', 'b') is none }}", set()),
        ("{{ state_attr('light.a', 'b') if source == 'b' else 0 }}", set()),
        (
            f"{{% set s = source %}}{{% if s == 'b' %}}{READ_IN_B}{{% endif %}}",
            set(),
        ),
        (
            (
                "{% if source == 'b' %}{% set v = state_attr('light.a', 'b') %}"
                "{% endif %}{{ v }}"
            ),
            set(),
        ),
        # Read through a state object given before the branch.
        (
            (
                "{% set lamp = states.light.a %}"
                "{% if source == 'b' %}{{ lamp.attributes.b }}{% endif %}"
            ),
            set(),
        ),
        (
            (
                "{% set lamp = states.light.a %}"
                "{% if source == 'b' %}{{ lamp.attributes.get('b') }}{% endif %}"
            ),
            set(),
        ),
        # In a macro, where nothing of the template's may be `source`.
        (
            (
                f"{{% macro m() %}}{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}"
                "{% endmacro %}{{ m() }}"
            ),
            set(),
        ),
        # Where `source` may be `a`, or anything but `b`.
        (f"{{% if source == 'a' %}}{READ_IN_B}{{% endif %}}", READ),
        (f"{{% if source in ['a', 'b'] %}}{READ_IN_B}{{% endif %}}", READ),
        (f"{{% if source != 'b' %}}{READ_IN_B}{{% endif %}}", READ),
        (f"{{% if not source == 'b' %}}{READ_IN_B}{{% endif %}}", READ),
        (f"{{% if source == 'b' %}}{{% else %}}{READ_IN_B}{{% endif %}}", READ),
        (f"{{% if source == 'b' or x %}}{READ_IN_B}{{% endif %}}", READ),
        ("{{ source == 'b' or state_attr('light.a', 'b') }}", READ),
        (f"{{% if source == 'b' %}}{{% endif %}}{READ_IN_B}", READ),
        (
            (
                "{% set v = state_attr('light.a', 'b') %}"
                "{% if source == 'b' %}{{ v }}{% endif %}"
            ),
            READ,
        ),
        # Not the variable the configuration gives: nobody can tell.
        (f"{{% if other == 'b' %}}{READ_IN_B}{{% endif %}}", READ),
        (
            f"{{% set source = 'b' %}}{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}",
            READ,
        ),
        (
            (
                f"{{% for source in x %}}{{% if source == 'b' %}}{READ_IN_B}"
                "{% endif %}{% endfor %}"
            ),
            READ,
        ),
        (
            (
                f"{{% set s = source | lower %}}{{% if s == 'b' %}}{READ_IN_B}"
                "{% endif %}"
            ),
            READ,
        ),
        # A macro sees the names where it is called, set after it too.
        (
            (
                f"{{% macro m() %}}{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}"
                "{% endmacro %}{% set source = 'b' %}{{ m() }}"
            ),
            READ,
        ),
        (
            (
                f"{{% set s = source %}}{{% macro m() %}}{{% if s == 'b' %}}"
                f"{READ_IN_B}{{% endif %}}{{% endmacro %}}{{% set s = 'b' %}}"
                "{{ m() }}"
            ),
            READ,
        ),
        # And so does a call block body, where the macro calls `caller`.
        (
            (
                "{% set ns = namespace(f=none) %}"
                "{% macro m() %}{% set ns.f = caller %}{% endmacro %}"
                f"{{% call m() %}}{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}"
                "{% endcall %}{% set source = 'b' %}{{ ns.f() }}"
            ),
            READ,
        ),
        # A state object given in a branch, read in a macro that runs where
        # it is given again outside of it.
        (
            (
                "{% if source == 'b' %}{% set lamp = states.light.a %}{% endif %}"
                "{% macro m() %}{{ lamp.attributes.b }}{% endmacro %}"
                "{% set lamp = states.light.a %}{{ m() }}"
            ),
            READ,
        ),
        # Raw text is a template for whoever renders it later, with their
        # own variables.
        (
            f"{{% raw %}}{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}{{% endraw %}}",
            READ,
        ),
        # Held to a number: what the text renders as is not told here.
        (f"{{% if source == 1 %}}{READ_IN_B}{{% endif %}}", READ),
    ],
)
def test_a_branch_a_fixed_variable_rules_out_names_no_attribute(
    template: str, expected: set[tuple[str, str | ProbedAttribute]]
) -> None:
    """An attribute read only where a variable is what it never is, is never read."""
    assert attribute_pairs_in_template(template, fixed=FIXED) == expected


def test_a_branch_is_ruled_out_only_by_what_a_variable_holds() -> None:
    """Without the values of the variables, every branch may run."""
    template = f"{{% if source == 'b' %}}{READ_IN_B}{{% endif %}}"

    assert attribute_pairs_in_template(template) == READ


def test_an_attribute_one_template_reads_outright_is_no_probe_in_another() -> None:
    """Read outright by one template of a configuration, it has to be there."""
    config = {
        "conditions": [{"value_template": "{{ state_attr('light.a', 'b') is none }}"}],
        "actions": [{"data": {"level": "{{ state_attr('light.a', 'b') }}"}}],
    }

    assert attribute_pairs_in_configuration(config) == READ


def test_names_the_configuration_gives_its_own_meaning_make_no_pair() -> None:
    """Names in `shadowed` are not Home Assistant's: no lookup, so no pair.

    Neither hides a filter or a test, which are Jinja's own registries.
    """
    template = (
        "{{ is_state('light.a', 'on') }}{{ states('light.a') == 'on' }}"
        "{{ state_attr('light.a', 'b') }}{{ states.light.a.attributes.c }}"
        "{{ 'light.b' is is_state('on') }}{{ 'light.b' | state_attr('d') }}"
    )
    shadowed = frozenset({"is_state", "states", "state_attr"})

    assert state_pairs_in_template(template, shadowed) == {("light.b", "on")}
    assert attribute_pairs_in_template(template, shadowed) == {("light.b", "d")}


def test_a_name_paired_is_filled_in_from_what_the_configuration_gives() -> None:
    """The entity of a pair can be a name, left to whoever renders the template."""
    reading = read_template(
        "{{ is_state(lamp, 'on') }}{{ states(lamp) != 'off' }}{{ state_attr(lamp, 'b') }}"
    )
    given = {"lamp": ["light.a"]}

    assert all(pair.named for pair in (*reading.states, *reading.attributes))
    assert state_pairs_in_reading(reading) == frozenset()
    assert state_pairs_in_reading(reading, given=given) == {
        ("light.a", "on"),
        ("light.a", _not_one_of("off")),
    }
    assert attribute_pairs_in_reading(reading) == frozenset()
    assert attribute_pairs_in_reading(reading, given=given) == {("light.a", "b")}


@pytest.mark.parametrize(
    ("template", "spans"),
    [
        ("{{ is_state('light.a', 'on') }}", [("'light.a'", "'on'")]),
        (
            "{{ states('light.a') in ['on', 'off'] }}",
            [("'light.a'", "'on'"), ("'light.a'", "'off'")],
        ),
        ("{{ 'on' == states('light.a') }}", [("'light.a'", "'on'")]),
        (
            "{% set lamp = 'light.a' %}{{ lamp | state_attr('b') }}",
            [("'light.a'", "'b'")],
        ),
        ("{{ states.light.a.attributes['b'] }}", [(None, "'b'")]),
        # Spelled out as names, or built from pieces: no one literal.
        ("{{ states.light.a.attributes.b }}", [(None, None)]),
        ("{{ states('light.a') == 'o' ~ 'n' }}", [("'light.a'", None)]),
    ],
)
def test_both_halves_of_a_pair_point_at_their_literals(
    template: str, spans: list[tuple[str | None, str | None]]
) -> None:
    """The entity and the other half each keep the span of their literal."""
    reading = read_template(template)

    def written(span: Span | None) -> str | None:
        return None if span is None else template[span.start : span.end]

    assert [
        (written(pair.entity.span), written(pair.span))
        for pair in (*reading.attributes, *reading.states)
    ] == spans


def test_a_pair_says_how_the_state_was_held() -> None:
    """A pair keeps the state as written, whether it is held not to be it, and the list."""
    (first, second) = read_template(
        "{{ states('light.a') not in ['On', 'off'] }}"
    ).states

    assert (first.entity.value, first.value, first.negative, first.listed) == (
        "light.a",
        "On",
        True,
        ("On", "off"),
    )
    assert (second.value, second.negative) == ("off", True)
    assert not first.named
    assert first.entity.how is How.LOOKED_UP


def test_reading_the_pairs_of_a_long_or_chain_stays_linear() -> None:
    """Reading the pairs of 2000 lookups joined by `or` stays linear.

    Counted in steps, not timed: every entity a pair is made with is
    followed from `_reference`. Twice the lookups, about twice the steps.
    """

    def steps(count: int) -> int:
        template = (
            "{{ "
            + " or ".join(
                f"is_state('light.room_{index}', 'on') or "
                f"states.light.room_{index}.attributes.b"
                for index in range(count)
            )
            + " }}"
        )
        taken = 0
        reference = template_reading._Reader._reference  # noqa: SLF001

        def counted(reader: object, *args: object) -> None:
            nonlocal taken
            taken += 1
            reference(reader, *args)  # type: ignore[arg-type]

        with patch.object(template_reading._Reader, "_reference", counted):  # noqa: SLF001
            reading = read_template(template)

        assert len(reading.states) == len(reading.attributes) == count
        return taken

    assert steps(2000) <= 2.1 * steps(1000)


@pytest.mark.parametrize(
    "template",
    [
        "{{ states('light.a') in [%s] }}",
        "{{ states('light.a') not in [%s] }}",
        "{{ is_state('light.a', [%s]) }}",
    ],
)
def test_a_long_list_of_states_is_named_once(template: str) -> None:
    """The states of one list are named once, however many pairs it makes.

    Named again for every pair, a list of a thousand states is gone through
    a thousand times, outside of what the reader counts as its work.
    """
    states = ", ".join(f"'state_{index}'" for index in range(1000))
    reading = read_template(template % states)

    with patch.object(
        template_reading, "compared_states", wraps=template_reading.compared_states
    ) as named:
        pairs = state_pairs_in_reading(reading)

    assert len(pairs) == 1000  # noqa: PLR2004 - one for each state listed
    assert named.call_count == 1


def test_a_name_checked_many_times_is_followed_once() -> None:
    """A name paired a thousand times does not take the budget of the read.

    Each check has a literal of its own, at a place of its own. The name is
    the same every time, and so is what it leads to: followed again for
    every pair, 32 names deep, the read was given up on, and the entity
    reader lost its answer with it.
    """
    names = "{% set lamp_0 = 'light.a' %}" + "".join(
        f"{{% set lamp_{index} = lamp_{index - 1} %}}" for index in range(1, 32)
    )
    reading = read_template(names + "{{ is_state(lamp_31, 'on') }}" * 1000)

    assert reading.unread is None
    assert entity_ids_in_reading(reading) == {"light.a"}
    assert state_pairs_in_reading(reading) == {("light.a", "on")}
    assert len(reading.states) == 1000  # noqa: PLR2004 - one for each literal


_not_on = ComparedState("on", negative=True, listed=frozenset({"on"}))


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("{{ (not is_state('light.a', 'on')) == true }}", {("light.a", _not_on)}),
        ("{{ (not is_state('light.a', 'on')) == false }}", {("light.a", "on")}),
        ("{{ (not is_state('light.a', 'on')) != true }}", {("light.a", "on")}),
        ("{{ (not is_state('light.a', 'on')) != false }}", {("light.a", _not_on)}),
        ("{{ true == (not is_state('light.a', 'on')) }}", {("light.a", _not_on)}),
        ("{{ false != (not is_state('light.a', 'on')) }}", {("light.a", _not_on)}),
        (
            "{{ not ((not is_state('light.a', 'on')) == true) }}",
            {("light.a", "on")},
        ),
        ("{{ (not states('light.a') == 'on') == true }}", {("light.a", _not_on)}),
        ("{{ (not is_state('light.a', 'on')) is true }}", {("light.a", _not_on)}),
        ("{{ is_state('light.a', 'on') == false }}", {("light.a", _not_on)}),
        ("{{ is_state('light.a', 'on') != true }}", {("light.a", _not_on)}),
        ("{{ is_state('light.a', 'on') is false }}", {("light.a", _not_on)}),
        ("{{ is_state('light.a', 'on') is not true }}", {("light.a", _not_on)}),
        ("{{ is_state('light.a', 'on') == true }}", {("light.a", "on")}),
        ("{{ false == is_state('light.a', 'on') }}", {("light.a", _not_on)}),
        ("{{ (states('light.a') == 'on') == false }}", {("light.a", _not_on)}),
        ("{{ (states('light.a') == 'on') is false }}", {("light.a", _not_on)}),
        ("{{ not (is_state('light.a', 'on') == false) }}", {("light.a", "on")}),
        ("{{ 'light.a' is is_state('on') == false }}", {("light.a", _not_on)}),
        ("{{ (not is_state('light.a', 'on')) is false }}", {("light.a", "on")}),
        ("{{ (not is_state('light.a', 'on')) is eq true }}", {("light.a", _not_on)}),
        ("{{ (not is_state('light.a', 'on')) is ne true }}", {("light.a", "on")}),
        (
            "{{ (not is_state('light.a', 'on')) is not false }}",
            {("light.a", _not_on)},
        ),
    ],
)
def test_a_not_held_to_a_boolean_counts_its_turns(
    template: str, expected: set[tuple[str, str | ComparedState]]
) -> None:
    """Held to `false` a check is turned around, a `not` in front or not; to `true` it is not."""
    assert state_pairs_in_template(template) == expected


@pytest.mark.parametrize(
    ("arguments", "paired"),
    [
        ("'off'", True),
        ("'off', false", True),
        ("'off', boolean=false", True),
        ("default_value='off'", True),
        ("'off', true", False),
        ("'off', false, true", False),
        ("'off', nope=false", False),
        ("'off', default_value='off'", False),
    ],
)
def test_a_default_jinja_refuses_is_no_state(arguments: str, *, paired: bool) -> None:
    """A `default` called the way Jinja takes it leaves the state; any other way, no pair."""
    template = f"{{{{ states('light.a') | default({arguments}) == 'on' }}}}"

    assert state_pairs_in_template(template) == (
        {("light.a", "on")} if paired else set()
    )


def test_what_a_name_is_the_state_of_does_not_depend_on_who_asks_first() -> None:
    """A state given a name reads the same in a macro, compared before it or not.

    In a macro a lookup may be the template's own, so there it is no pair.
    A comparison at the top, read first, must not hand its answer to the
    macro.
    """
    macro = (
        "{% macro check() %}{{ lamp == 'on' }}{% endmacro %}"
        "{% set states = mine %}{{ check() }}"
    )
    cold = "{% set lamp = states('light.a') %}" + macro
    warm = "{% set lamp = states('light.a') %}{{ lamp == 'off' }}" + macro

    assert state_pairs_in_template(cold) == set()
    assert state_pairs_in_template(warm) == {("light.a", "off")}


def test_given_values_that_go_through_once_serve_every_pair() -> None:
    """Every pair of a name gets the values given to it, an iterator too."""
    reading = read_template(
        "{{ is_state(lamp, ['on', 'off']) and state_attr(lamp, 'a') == state_attr(lamp, 'b') }}",
        frozenset({"lamp"}),
    )

    states = state_pairs_in_reading(reading, given={"lamp": iter(["light.a"])})
    attributes = attribute_pairs_in_reading(reading, given={"lamp": iter(["light.a"])})

    assert {state.state for _entity, state in states} == {"on", "off"}  # type: ignore[union-attr]
    assert attributes == {("light.a", "a"), ("light.a", "b")}


def test_what_a_name_is_in_a_macro_does_not_depend_on_who_asks_first() -> None:
    """An entity paired in a macro reads the same, paired at the top before it or not.

    In a macro a name the template gives a value anywhere is not left to
    whoever renders it. The same name paired at the top, read first, must
    not hand what it found to the macro.
    """
    macro = (
        "{% macro check() %}{{ is_state(lamp, 'on') }}{% endmacro %}"
        "{{ check() }}{% set lamp = other %}"
    )
    given = {"lamp": ["light.a"]}

    cold = read_template(macro, frozenset({"lamp"}))
    warm = read_template("{{ is_state(lamp, 'off') }}" + macro, frozenset({"lamp"}))

    assert state_pairs_in_reading(cold, given=given) == set()
    assert state_pairs_in_reading(warm, given=given) == {("light.a", "off")}


# A device ID the way Home Assistant hands them out, and a second one.
_DEVICE = "0123456789abcdef0123456789abcdef"
_OTHER_DEVICE = "fedcba9876543210fedcba9876543210"


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Called, as a filter, and as a test: only the forms Home Assistant
        # offers (`DeviceExtension`, extensions/devices.py).
        (f"{{{{ device_attr('{_DEVICE}', 'name') }}}}", {_DEVICE}),
        (f"{{{{ '{_DEVICE}' | device_attr('name') }}}}", {_DEVICE}),
        (f"{{{{ '{_DEVICE}' is device_attr('name') }}}}", set()),
        (f"{{{{ is_device_attr('{_DEVICE}', 'name', 'x') }}}}", {_DEVICE}),
        (f"{{{{ '{_DEVICE}' is is_device_attr('name', 'x') }}}}", {_DEVICE}),
        (f"{{{{ '{_DEVICE}' | is_device_attr('name', 'x') }}}}", set()),
        (f"{{{{ device_name('{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ '{_DEVICE}' | device_entities }}}}", {_DEVICE}),
        # Each by the name of its own parameter.
        (
            f"{{{{ device_attr(device_or_entity_id='{_DEVICE}', attr_name='name') }}}}",
            {_DEVICE},
        ),
        (f"{{{{ device_name(lookup_value='{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ device_entities(_device_id='{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ device_entities(device_id='{_DEVICE}') }}}}", set()),
        # Where a device ID is all a lookup takes, anything is one: so is
        # what `device_attr` is handed without a dot. Where it takes
        # something else too, only what is shaped like one.
        ("{{ device_entities('my-device') }}", {"my-device"}),
        ("{{ device_attr('my-device', 'name') }}", {"my-device"}),
        ("{{ device_name('my-device') }}", set()),
        ("{{ device_name('light.kitchen') }}", set()),
        ("{{ device_attr('light.kitchen', 'name') }}", set()),
        (f"{{{{ device_id('{_DEVICE}') }}}}", set()),
        # The lookups of an area, a floor or a label that fall back to a
        # device. Those that list members take no device at all.
        (f"{{{{ area_name('{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ area_id('{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ floor_name('{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ labels('{_DEVICE}') }}}}", {_DEVICE}),
        (f"{{{{ area_entities('{_DEVICE}') }}}}", set()),
        # Lists and loops: each item where the lookup runs on each.
        (
            (
                f"{{% for device in ['{_DEVICE}', '{_OTHER_DEVICE}'] %}}"
                "{{ device_attr(device, 'name') }}{% endfor %}"
            ),
            {_DEVICE, _OTHER_DEVICE},
        ),
        (
            f"{{{{ ['{_DEVICE}', '{_OTHER_DEVICE}'] | map('device_entities') | list }}}}",
            {_DEVICE, _OTHER_DEVICE},
        ),
        (f"{{{{ device_attr(['{_DEVICE}'], 'name') }}}}", set()),
        # A `set`, and a macro argument.
        (f"{{% set device = '{_DEVICE}' %}}{{{{ device_name(device) }}}}", {_DEVICE}),
        (
            (
                "{% macro maker(device) %}{{ device_attr(device, 'manufacturer') }}"
                f"{{% endmacro %}}{{{{ maker('{_DEVICE}') }}}}"
            ),
            {_DEVICE},
        ),
        # A branch a constant test never takes looks nothing up.
        (
            f"{{% if false %}}{{{{ device_attr('{_DEVICE}', 'name') }}}}{{% endif %}}",
            set(),
        ),
        (f"{{{{ device_name('{_DEVICE}') if 0 else none }}}}", set()),
        # The template's own, and somebody's methods. A name of the
        # template's hides no filter.
        (
            (
                "{% macro device_attr(a, b) %}{% endmacro %}"
                f"{{{{ device_attr('{_DEVICE}', 'name') }}}}"
                f"{{{{ '{_OTHER_DEVICE}' | device_attr('name') }}}}"
            ),
            {_OTHER_DEVICE},
        ),
        (f"{{{{ helper.device_attr('{_DEVICE}', 'name') }}}}", set()),
    ],
)
def test_a_device_is_read_the_way_home_assistant_runs_it(
    template: str, expected: set[str]
) -> None:
    """A device ID looked up, in every form Home Assistant takes it."""
    assert device_ids_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "kind", "expected"),
    [
        # Called, as a filter, and by the name of the parameter. None is a
        # test (`AreaExtension`, `FloorExtension`, `LabelExtension`).
        ("{{ area_entities('kitchen') }}", "areas", {"kitchen"}),
        ("{{ 'kitchen' | area_devices }}", "areas", {"kitchen"}),
        ("{{ area_entities(area_id_or_name='kitchen') }}", "areas", {"kitchen"}),
        ("{{ area_entities(area_id='kitchen') }}", "areas", set()),
        ("{{ 'kitchen' is area_entities }}", "areas", set()),
        ("{{ floor_areas('upstairs') }}", "floors", {"upstairs"}),
        ("{{ 'upstairs' | floor_entities }}", "floors", {"upstairs"}),
        ("{{ floor_areas(floor_id_or_name='upstairs') }}", "floors", {"upstairs"}),
        ("{{ label_entities('outdoor') }}", "labels", {"outdoor"}),
        ("{{ 'outdoor' | label_areas }}", "labels", {"outdoor"}),
        ("{{ label_devices(label_id_or_name='outdoor') }}", "labels", {"outdoor"}),
        # By name too: `area_id` and `label_id` take a name, `area_name`,
        # `label_name` and `label_description` an ID.
        ("{{ area_id('Kitchen') }}", "areas", {"Kitchen"}),
        ("{{ 'kitchen' | area_name }}", "areas", {"kitchen"}),
        ("{{ label_id('Outdoor') }}", "labels", {"Outdoor"}),
        ("{{ label_name('outdoor') }}", "labels", {"outdoor"}),
        ("{{ 'outdoor' | label_description }}", "labels", {"outdoor"}),
        # An entity or a device ID handed to a lookup that takes one is that,
        # and not this registry's. One that does not take it has it as written.
        ("{{ area_id('light.kitchen') }}", "areas", set()),
        (f"{{{{ area_name('{_DEVICE}') }}}}", "areas", set()),
        ("{{ area_entities('light.kitchen') }}", "areas", {"light.kitchen"}),
        # What `labels` is handed can only be an area once an entity or a
        # device ID is told apart by its shape. `floor_id` and `floor_name`
        # take an area's name too, which looks no different from a floor's:
        # read apart from `floor_areas`, to be resolved against both.
        ("{{ labels('kitchen') }}", "areas", {"kitchen"}),
        ("{{ labels('light.kitchen') }}", "areas", set()),
        (f"{{{{ labels('{_DEVICE}') }}}}", "areas", set()),
        ("{{ floor_id('Upstairs') }}", "floors", set()),
        ("{{ floor_id('Upstairs') }}", "floors_or_areas", {"Upstairs"}),
        ("{{ floor_name('upstairs') }}", "floors_or_areas", {"upstairs"}),
        ("{{ floor_name('light.kitchen') }}", "floors_or_areas", set()),
        (f"{{{{ floor_id('{_DEVICE}') }}}}", "floors_or_areas", set()),
        ("{{ floor_areas('upstairs') }}", "floors_or_areas", set()),
        # Each registry reads its own lookups only.
        ("{{ area_entities('kitchen') }}", "floors", set()),
        ("{{ label_entities('outdoor') }}", "areas", set()),
        # Lists and loops: each item where the lookup runs on each.
        (
            "{{ ['kitchen', 'hallway'] | map('area_entities') | sum(start=[]) }}",
            "areas",
            {"kitchen", "hallway"},
        ),
        (
            (
                "{% for floor in ['upstairs', 'downstairs'] %}{{ floor_areas(floor) }}"
                "{% endfor %}"
            ),
            "floors",
            {"upstairs", "downstairs"},
        ),
        ("{{ label_entities(['outdoor']) }}", "labels", set()),
        # A `set`, and a macro argument.
        (
            "{% set label = 'outdoor' %}{{ label_entities(label) }}",
            "labels",
            {"outdoor"},
        ),
        (
            (
                "{% macro lit(area) %}{{ area_entities(area) }}{% endmacro %}"
                "{{ lit('kitchen') }}"
            ),
            "areas",
            {"kitchen"},
        ),
        # A branch a constant test never takes looks nothing up.
        (
            "{% if false %}{{ label_entities('outdoor') }}{% endif %}",
            "labels",
            set(),
        ),
        (
            (
                "{% for area in [] %}{{ area_entities(area) }}"
                "{% else %}{{ area_entities('hallway') }}{% endfor %}"
            ),
            "areas",
            {"hallway"},
        ),
        # The template's own, and somebody's methods. A name of the
        # template's hides no filter.
        (
            (
                "{% set area_entities = mine %}{{ area_entities('kitchen') }}"
                "{{ 'hallway' | area_entities }}"
            ),
            "areas",
            {"hallway"},
        ),
        ("{{ helper.label_entities('outdoor') }}", "labels", set()),
    ],
)
def test_a_registry_lookup_is_read_the_way_home_assistant_runs_it(
    template: str, kind: str, expected: set[str]
) -> None:
    """What an area, floor or label lookup is handed, in every form Home Assistant takes it."""
    assert registry_lookups_in_template(template, kind) == expected


_AREA_LOOKUP = "area name, area alias, entity ID, device ID"


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Every kind a value may be, in the order Home Assistant tries them.
        ("{{ labels('kitchen') }}", {("kitchen", "entity ID, device ID, area ID")}),
        ("{{ area_id('Kitchen') }}", {("Kitchen", _AREA_LOOKUP)}),
        (
            "{{ 'Upstairs' | floor_id }}",
            {("Upstairs", f"floor name, floor alias, {_AREA_LOOKUP}")},
        ),
        ("{{ label_description('outdoor') }}", {("outdoor", "label ID")}),
        (
            "{{ device_name(lookup_value='light.kitchen') }}",
            {("light.kitchen", "device ID, entity ID")},
        ),
        # `device_attr` by the dot: what `device_id` takes, or a device ID.
        (
            "{{ device_attr('light.kitchen', 'name') }}",
            {("light.kitchen", "entity ID, device name")},
        ),
        (
            f"{{{{ '{_DEVICE}' is is_device_attr('name', 'x') }}}}",
            {(_DEVICE, "device ID")},
        ),
        # `labels()` with nothing lists every label.
        ("{{ labels() }}", set()),
        # Not a lookup the ruling covers.
        (f"{{{{ device_entities('{_DEVICE}') }}}}", set()),
        ("{{ states('light.kitchen') }}", set()),
        ("{{ integration_entities('hue') }}", set()),
        # Run on each item, and a branch a constant test never takes.
        (
            "{{ ['light.a', 'light.b'] | map('area_name') | list }}",
            {
                ("light.a", "area ID, entity ID, device ID"),
                ("light.b", "area ID, entity ID, device ID"),
            },
        ),
        ("{% if false %}{{ labels('kitchen') }}{% endif %}", set()),
        # The template's own, and somebody's methods.
        ("{% macro labels(x) %}{% endmacro %}{{ labels('kitchen') }}", set()),
        ("{{ helper.area_id('Kitchen') }}", set()),
    ],
)
def test_a_lookup_is_named_with_every_kind_it_may_be(
    template: str, expected: set[tuple[str, str]]
) -> None:
    """What a registry lookup is handed, with what Home Assistant tries it as."""
    assert lookups_in_template(template) == expected


_ENTRY = "01JABCDEFGHJKMNPQRSTVWXYZ0"


@pytest.mark.parametrize(
    ("template", "config_entry_ids", "integrations"),
    [
        # Called, as a filter, and by the names of the parameters
        # (`ConfigEntryExtension`, extensions/config_entries.py).
        (f"{{{{ config_entry_attr('{_ENTRY}', 'title') }}}}", {_ENTRY}, set()),
        (f"{{{{ '{_ENTRY}' | config_entry_attr('state') }}}}", {_ENTRY}, set()),
        (
            f"{{{{ config_entry_attr(config_entry_id='{_ENTRY}', attr_name='title') }}}}",
            {_ENTRY},
            set(),
        ),
        (
            f"{{{{ config_entry_attr(entry_id='{_ENTRY}', attr_name='title') }}}}",
            set(),
            set(),
        ),
        ("{{ integration_entities('hue') }}", set(), {"hue"}),
        ("{{ 'Hue bridge' | integration_entities }}", set(), {"Hue bridge"}),
        ("{{ integration_entities(entry_name='hue') }}", set(), {"hue"}),
        ("{{ 'hue' is integration_entities }}", set(), set()),
        # `config_entry_id` takes an entity ID, not a config entry.
        ("{{ config_entry_id('light.kitchen') }}", set(), set()),
        # Loops, a constant-false branch, and names of the template's own.
        (
            (
                "{% for domain in ['hue', 'zha'] %}{{ integration_entities(domain) }}"
                "{% endfor %}"
            ),
            set(),
            {"hue", "zha"},
        ),
        (
            f"{{% if false %}}{{{{ config_entry_attr('{_ENTRY}', 'title') }}}}{{% endif %}}",
            set(),
            set(),
        ),
        (
            "{% set integration_entities = mine %}{{ integration_entities('hue') }}",
            set(),
            set(),
        ),
        ("{{ helper.integration_entities('hue') }}", set(), set()),
    ],
)
def test_config_entries_and_integrations_are_read_the_way_home_assistant_runs_them(
    template: str, config_entry_ids: set[str], integrations: set[str]
) -> None:
    """A config entry, or an integration's entities, looked up in every form."""
    assert config_entry_ids_in_template(template) == config_entry_ids
    assert integrations_in_template(template) == integrations


def test_a_registry_lookup_by_a_name_is_filled_in_from_what_the_configuration_gives() -> (
    None
):
    """A name the configuration gives a value is followed into every registry reader.

    The part the template uses, like `entity_ids_in_reading` takes it: an
    item of a list, a member of a mapping. Text is no list.
    """
    reading = read_template(
        "{{ device_attr(device, 'name') }}{{ area_entities(rooms[0]) }}"
        "{{ floor_areas(floor) }}{{ label_entities(tags.outdoor) }}"
        "{{ labels(tag) }}{{ config_entry_attr(entry, 'title') }}"
        "{{ integration_entities(domain | first) }}"
    )
    given = {
        "device": [_DEVICE, "light.kitchen"],
        "rooms": [["kitchen", "hallway"]],
        "floor": ["upstairs", "{{ 'templated' }}"],
        "tags": [{"outdoor": "garden"}],
        "tag": ["kitchen"],
        "entry": [_ENTRY],
        "domain": ["hue"],
    }

    assert device_ids_in_reading(reading) == frozenset()
    assert device_ids_in_reading(reading, given=given) == {_DEVICE}
    assert registry_lookups_in_reading(reading, "areas", given=given) == {"kitchen"}
    assert registry_lookups_in_reading(reading, "floors", given=given) == {"upstairs"}
    assert registry_lookups_in_reading(reading, "labels", given=given) == {"garden"}
    assert lookups_in_reading(reading, given=given) >= {
        ("kitchen", "entity ID, device ID, area ID"),
        (_DEVICE, "device ID"),
    }
    assert config_entry_ids_in_reading(reading, given=given) == {_ENTRY}
    # `first` of text is a character, which no lookup finds.
    assert integrations_in_reading(reading, given=given) == frozenset()


def test_names_the_configuration_gives_its_own_meaning_look_up_no_registry() -> None:
    """Names in `shadowed` are not Home Assistant's lookups; filters stay Jinja's."""
    template = (
        f"{{{{ device_attr('{_DEVICE}', 'name') }}}}{{{{ area_entities('kitchen') }}}}"
        "{{ label_id('Outdoor') }}{{ labels('kitchen') }}"
        f"{{{{ config_entry_attr('{_ENTRY}', 'title') }}}}"
        "{{ integration_entities('hue') }}"
        f"{{{{ '{_OTHER_DEVICE}' | device_attr('name') }}}}{{{{ 'hallway' | area_entities }}}}"
    )
    shadowed = frozenset(
        {"area_entities", "config_entry_attr", "device_attr", "integration_entities"}
        | {"label_id", "labels"}
    )

    assert device_ids_in_template(template, shadowed) == {_OTHER_DEVICE}
    assert registry_lookups_in_template(template, "areas", shadowed) == {"hallway"}
    assert registry_lookups_in_template(template, "labels", shadowed) == frozenset()
    assert lookups_in_template(template, shadowed) == {
        (_OTHER_DEVICE, "device ID"),
        ("hallway", "area ID, area name, area alias"),
    }
    assert config_entry_ids_in_template(template, shadowed) == frozenset()
    assert integrations_in_template(template, shadowed) == frozenset()


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # Each operator, either way around, chained, and as a test.
        ("{{ trigger.id == 'motion' }}", {"motion"}),
        ("{{ trigger['id'] == 'motion' }}", {"motion"}),
        ("{{ 'motion' == trigger.id }}", {"motion"}),
        ("{{ trigger.id != 'motion' }}", {"motion"}),
        ("{{ 'motion' != trigger['id'] }}", {"motion"}),
        ("{{ trigger.id in ['motion', 'door'] }}", {"motion", "door"}),
        ("{{ trigger.id in ('motion', 'door') }}", {"motion", "door"}),
        ("{{ trigger.id not in ['motion', 'door'] }}", {"motion", "door"}),
        ("{{ trigger.id in {'motion': 1, 'door': 2} }}", {"motion", "door"}),
        ("{{ 'motion' == trigger.id == 'door' }}", {"motion", "door"}),
        ("{{ trigger.id == 'motion' or trigger.id == 'door' }}", {"motion", "door"}),
        ("{{ not trigger.id == 'motion' }}", {"motion"}),
        ("{{ trigger.id is eq 'motion' }}", {"motion"}),
        ("{{ trigger.id is equalto 'motion' }}", {"motion"}),
        ("{{ trigger.id is ne 'motion' }}", {"motion"}),
        ("{{ 'motion' is eq trigger.id }}", {"motion"}),
        ("{{ trigger.id is in ['motion', 'door'] }}", {"motion", "door"}),
        (
            "{% if trigger.id == 'motion' %}a{% elif trigger.id == 'door' %}b{% endif %}",
            {"motion", "door"},
        ),
        ("{{ 'a' if trigger.id == 'motion' else 'b' }}", {"motion"}),
        # `in` a text, or a text `in` the ID, looks for a piece of it.
        ("{{ trigger.id in 'motion_door' }}", set()),
        ("{{ trigger.id in ('motion') }}", set()),
        ("{{ 'motion' in trigger.id }}", set()),
        ("{{ ['motion'] == trigger.id }}", set()),
        # What is held against it, followed: a `set`, a ternary, a default.
        ("{% set wanted = 'motion' %}{{ trigger.id == wanted }}", {"motion"}),
        (
            "{% set ids = ['motion', 'door'] %}{{ trigger.id in ids }}",
            {"motion", "door"},
        ),
        ("{{ trigger.id == ('motion' if a else 'door') }}", {"motion", "door"}),
        ("{{ trigger.id == 'mo' ~ 'tion' }}", {"motion"}),
        ("{{ trigger.id == 'door_' ~ side }}", set()),
        # The ID, followed through names given it.
        ("{% set id = trigger.id %}{{ id == 'motion' }}", {"motion"}),
        (
            "{% set id = trigger['id'] %}{% set again = id %}{{ again == 'motion' }}",
            {"motion"},
        ),
        ("{% set t = trigger %}{{ t.id == 'motion' }}", {"motion"}),
        (
            "{% if a %}{% set id = trigger.id %}{% endif %}{{ id == 'motion' }}",
            {"motion"},
        ),
        ("{% for id in [trigger.id] %}{{ id == 'motion' }}{% endfor %}", set()),
        # A filter makes something else of it, on either side.
        ("{{ trigger.id | lower == 'motion' }}", set()),
        ("{{ trigger.id | string == 'motion' }}", set()),
        ("{{ trigger.id | default('x') == 'motion' }}", set()),
        ("{% set id = trigger.id | lower %}{{ id == 'motion' }}", set()),
        ("{{ trigger.id == 'Motion' | lower }}", set()),
        ("{{ trigger.id ~ '' == 'motion' }}", set()),
        # A branch that never runs compares nothing.
        ("{% if false %}{{ trigger.id == 'motion' }}{% endif %}", set()),
        ("{{ (trigger.id == 'motion') if false else 'x' }}", set()),
        (
            "{% if true %}{% elif trigger.id == 'door' %}{% endif %}{{ trigger.id == 'motion' }}",
            {"motion"},
        ),
        # Not the trigger the run is handed, nor its ID.
        ("{{ wait.trigger.id == 'motion' }}", set()),
        ("{{ trigger.idx == 'motion' }}", set()),
        ("{{ trigger.to_state.id == 'motion' }}", set()),
        ("{{ trigger.id.startswith('motion') }}", set()),
        ("{{ thing.trigger.id == 'motion' }}", set()),
        ("{% set trigger = {'id': 'x'} %}{{ trigger.id == 'motion' }}", set()),
        ("{{ trigger.id == 'motion' }}{% set trigger = {} %}", {"motion"}),
        (
            "{% for trigger in triggers %}{{ trigger.id == 'motion' }}{% endfor %}",
            set(),
        ),
        ("{% macro m(trigger) %}{{ trigger.id == 'motion' }}{% endmacro %}", set()),
        (
            "{% if a %}{% set trigger = {} %}{% endif %}{{ trigger.id == 'motion' }}",
            {"motion"},
        ),
    ],
)
def test_a_trigger_id_is_read_the_way_home_assistant_runs_it(
    template: str, expected: set[str]
) -> None:
    """The literals `trigger.id` is held against, in every form."""
    assert trigger_ids_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        # The user behind a context Home Assistant fills in.
        ("{{ trigger.to_state.context.user_id == 'u' }}", {"u"}),
        ("{{ trigger.from_state.context.user_id == 'u' }}", {"u"}),
        ("{{ trigger.event.context.user_id == 'u' }}", {"u"}),
        ("{{ trigger.zone.context.user_id == 'u' }}", {"u"}),
        ("{{ trigger['to_state']['context']['user_id'] == 'u' }}", {"u"}),
        ("{{ wait.trigger.to_state.context.user_id == 'u' }}", {"u"}),
        ("{{ context.user_id == 'u' }}", {"u"}),
        ("{{ this.context.user_id == 'u' }}", {"u"}),
        ("{{ states.light.kitchen.context.user_id == 'u' }}", {"u"}),
        ("{{ states['light.kitchen'].context.user_id == 'u' }}", {"u"}),
        ("{{ states[lamp].context.user_id == 'u' }}", {"u"}),
        # The user of a person, every way its attribute is read.
        ("{{ state_attr('person.alice', 'user_id') == 'u' }}", {"u"}),
        ("{{ state_attr('Person.Alice', 'user_id') == 'u' }}", {"u"}),
        ("{{ state_attr(entity_id='person.alice', name='user_id') == 'u' }}", {"u"}),
        ("{{ 'person.alice' | state_attr('user_id') == 'u' }}", {"u"}),
        ("{{ is_state_attr('person.alice', 'user_id', 'u') }}", {"u"}),
        ("{{ not is_state_attr('person.alice', 'user_id', 'u') }}", {"u"}),
        ("{{ 'person.alice' is is_state_attr('user_id', 'u') }}", {"u"}),
        ("{{ states.person.alice.attributes.user_id == 'u' }}", {"u"}),
        ("{{ states.person.alice.attributes['user_id'] == 'u' }}", {"u"}),
        ("{{ states.person.alice.attributes.get('user_id') == 'u' }}", {"u"}),
        ("{{ states['person.alice'].attributes.user_id == 'u' }}", {"u"}),
        ("{% set p = 'person.alice' %}{{ state_attr(p, 'user_id') == 'u' }}", {"u"}),
        ("{% set p = states.person.alice %}{{ p.attributes.user_id == 'u' }}", {"u"}),
        # The attribute's name joined from literals, the way the pairs read it.
        ("{{ is_state_attr('person.alice', 'user_' ~ 'id', 'u') }}", {"u"}),
        ("{{ state_attr('person.alice', 'user_' ~ 'id') == 'u' }}", {"u"}),
        ("{{ states.person.alice.attributes['user_' ~ 'id'] == 'u' }}", {"u"}),
        ("{{ states.person.alice.attributes.get('user_' + 'id') == 'u' }}", {"u"}),
        # Tested on each item of a list, kept or turned down.
        (
            "{{ ['person.alice'] | select('is_state_attr', 'user_id', 'u') | list }}",
            {"u"},
        ),
        (
            "{{ ['person.alice'] | reject('is_state_attr', 'user_id', 'u') | list }}",
            {"u"},
        ),
        (
            (
                "{% set people = ['person.alice', 'person.bob'] %}"
                "{{ people | select('is_state_attr', 'user_id', 'u') | list }}"
            ),
            {"u"},
        ),
        (
            (
                "{% set people = ['person.alice'] %}"
                "{{ people | reject('is_state_attr', 'user_id', 'u') | list }}"
            ),
            {"u"},
        ),
        (
            "{{ ['light.kitchen'] | select('is_state_attr', 'user_id', 'u') | list }}",
            set(),
        ),
        (
            "{{ 'person.alice' | select('is_state_attr', 'user_id', 'u') | list }}",
            set(),
        ),
        (
            "{{ ['person.alice'] | select('is_state_attr', 'name', 'u') | list }}",
            set(),
        ),
        (
            "{% for p in ['person.alice', 'person.bob'] %}{{ is_state_attr(p, 'user_id', 'u') }}{% endfor %}",
            {"u"},
        ),
        # Each operator, either way around, chained, as a test, and lists.
        ("{{ 'u' == context.user_id }}", {"u"}),
        ("{{ context.user_id != 'u' }}", {"u"}),
        ("{{ context.user_id in ['u', 'v'] }}", {"u", "v"}),
        ("{{ context.user_id not in ('u', 'v') }}", {"u", "v"}),
        ("{{ 'u' == context.user_id == 'v' }}", {"u", "v"}),
        ("{{ context.user_id is eq 'u' }}", {"u"}),
        ("{{ 'u' in context.user_id }}", set()),
        ("{{ context.user_id in 'uv' }}", set()),
        # Followed through names, on both sides.
        ("{% set user = context.user_id %}{{ user == 'u' }}", {"u"}),
        ("{% set c = trigger.to_state.context %}{{ c.user_id == 'u' }}", {"u"}),
        ("{% set u = state_attr('person.a', 'user_id') %}{{ u == 'u' }}", {"u"}),
        ("{% set users = ['u', 'v'] %}{{ context.user_id in users }}", {"u", "v"}),
        # A filter makes something else of it.
        ("{{ context.user_id | lower == 'u' }}", set()),
        ("{{ context.user_id | string == 'u' }}", set()),
        ("{{ state_attr('person.alice', 'user_id') | string == 'u' }}", set()),
        # A branch that never runs compares nothing.
        ("{% if false %}{{ context.user_id == 'u' }}{% endif %}", set()),
        # Not a context Home Assistant fills in, nor a person.
        ("{{ trigger.event.data.user_id == 'u' }}", set()),
        ("{{ trigger.to_state.attributes.user_id == 'u' }}", set()),
        ("{{ trigger.context.user_id == 'u' }}", set()),
        ("{{ trigger.user_id == 'u' }}", set()),
        ("{{ thing.context.user_id == 'u' }}", set()),
        ("{{ states.light.context.user_id == 'u' }}", set()),
        ("{{ state_attr('light.kitchen', 'user_id') == 'u' }}", set()),
        ("{{ state_attr(someone, 'user_id') == 'u' }}", set()),
        ("{{ is_state_attr('light.kitchen', 'user_id', 'u') }}", set()),
        ("{{ is_state_attr('person.alice', 'name', 'u') }}", set()),
        ("{{ state_attr('person.alice', 'name') == 'u' }}", set()),
        ("{{ states.person.alice.attributes.items() == 'u' }}", set()),
        # Names of the template's own, and a method on somebody's object.
        ("{% set context = {} %}{{ context.user_id == 'u' }}", set()),
        ("{% set states = {} %}{{ states.light.a.context.user_id == 'u' }}", set()),
        (
            "{% set state_attr = mine %}{{ state_attr('person.a', 'user_id') == 'u' }}",
            set(),
        ),
        (
            "{% set is_state_attr = mine %}{{ is_state_attr('person.a', 'user_id', 'u') }}",
            set(),
        ),
        ("{{ helper.state_attr('person.a', 'user_id') == 'u' }}", set()),
        ("{{ helper.is_state_attr('person.a', 'user_id', 'u') }}", set()),
    ],
)
def test_a_user_id_is_read_the_way_home_assistant_runs_it(
    template: str, expected: set[str]
) -> None:
    """The literals the ID of a user is held against, in every form."""
    assert user_ids_in_template(template) == expected


def test_names_the_configuration_gives_its_own_meaning_hold_no_user_id() -> None:
    """Names in `shadowed` are not Home Assistant's; a test stays Jinja's own."""
    template = (
        "{{ context.user_id == 'a' }}{{ this.context.user_id == 'b' }}"
        "{{ trigger.to_state.context.user_id == 'c' }}"
        "{{ states.light.x.context.user_id == 'd' }}"
        "{{ state_attr('person.x', 'user_id') == 'e' }}"
        "{{ is_state_attr('person.x', 'user_id', 'f') }}"
        "{{ 'person.x' is is_state_attr('user_id', 'g') }}"
        "{{ 'person.x' | state_attr('user_id') == 'h' }}"
    )
    shadowed = frozenset({"context", "is_state_attr", "state_attr", "states"})

    assert user_ids_in_template(template) == set("abcdefgh")
    assert user_ids_in_template(template, shadowed) == {"b", "c", "g", "h"}
    assert user_ids_in_template(template, shadowed | {"this", "trigger"}) == {"g", "h"}


def test_a_trigger_the_configuration_gives_a_value_is_still_the_runs() -> None:
    """An automation's variables never go over its trigger; the template's own do."""
    shadowed = frozenset({"trigger"})

    assert trigger_ids_in_template("{{ trigger.id == 'a' }}", shadowed) == {"a"}
    assert (
        trigger_ids_in_template(
            "{% set trigger = x %}{{ trigger.id == 'a' }}", shadowed
        )
        == frozenset()
    )


def test_what_an_id_is_held_against_is_filled_in_from_what_the_configuration_gives() -> (
    None
):
    """A name held against an ID is left to whoever renders the template.

    The part the template uses, like `entity_ids_in_reading` takes it: `in`
    a list holds the ID against each item. Text is no list.
    """
    reading = read_template(
        "{{ trigger.id == wanted }}{{ trigger.id in doors }}"
        "{{ context.user_id == owner.id }}{{ is_state_attr('person.a', 'user_id', guest) }}"
    )
    given = {
        "wanted": ["motion", "{{ 'templated' }}", 1],
        "doors": [["front", "back"], "side"],
        "owner": [{"id": "u"}],
        "guest": ["v"],
    }

    assert trigger_ids_in_reading(reading) == frozenset()
    assert trigger_ids_in_reading(reading, given=given) == {"motion", "front", "back"}
    assert user_ids_in_reading(reading) == frozenset()
    assert user_ids_in_reading(reading, given=given) == {"u", "v"}
    # The IDs are no entity, and no lookup.
    assert entity_ids_in_reading(reading, given=given) == {"person.a"}
    assert lookups_in_reading(reading, given=given) == frozenset()


@pytest.mark.parametrize(
    "template",
    [
        "{{ state_attr(who, 'user_id') == 'u' }}",
        "{{ 'u' == who | state_attr('user_id') }}",
        "{{ is_state_attr(who, 'user_id', 'u') }}",
        "{{ who is is_state_attr('user_id', 'u') }}",
        "{{ state_attr(who.person, 'user_id') in ['u'] }}",
        "{{ who.people | select('is_state_attr', 'user_id', 'u') | list }}",
    ],
)
def test_a_person_the_configuration_gives_holds_its_user_against_the_literal(
    template: str,
) -> None:
    """A person left to whoever renders the template: its user counts where it is given one.

    Only where a value given for that name is a person, the part the
    template uses of it, the way the attribute pairs fill it in.
    """
    reading = read_template(template)
    person = {
        "who": [
            "person.alice",
            {"person": "person.alice"},
            {"people": ["person.alice"]},
        ]
    }

    assert user_ids_in_reading(reading) == frozenset()
    assert user_ids_in_reading(reading, given=person) == {"u"}
    assert user_ids_in_reading(reading, given={"who": ["light.kitchen"]}) == frozenset()
    assert user_ids_in_reading(reading, given={"someone": ["person.alice"]}) == (
        frozenset()
    )
    assert trigger_ids_in_reading(reading, given=person) == frozenset()


def test_a_person_the_template_names_needs_nothing_given() -> None:
    """A literal person makes its user's comparison count, whatever is given for the other.

    And the literal it is held against may be a name too: both are filled in.
    """
    reading = read_template(
        "{{ state_attr(who, 'user_id') == expected }}"
        "{{ state_attr(who, 'user_id') == 'u' or state_attr('person.bob', 'user_id') == 'u' }}"
    )

    assert user_ids_in_reading(reading) == {"u"}
    assert user_ids_in_reading(reading, given={"expected": ["e"]}) == {"u"}
    assert user_ids_in_reading(
        reading, given={"who": ["person.alice"], "expected": ["e"]}
    ) == {"u", "e"}


def test_an_id_held_against_a_literal_points_at_it() -> None:
    """Each literal an ID is held against keeps its span, and says what it is held against."""
    template = "{{ trigger.id == 'motion' }}{{ context.user_id in ['u'] }}"
    reading = read_template(template)

    found = {
        (finding.value, finding.kinds, finding.how, finding.lookup): finding.span
        for finding in reading.findings
    }
    assert set(found) == {
        ("motion", (Kind.TRIGGER_ID,), How.COMPARED, "trigger.id"),
        ("u", (Kind.USER_ID,), How.COMPARED, "user_id"),
    }
    for (value, *_rest), span in found.items():
        assert span is not None
        assert template[span.start : span.end] == f"'{value}'"


@pytest.mark.parametrize(
    "comparison",
    [
        "trigger.id == 'id_{index}'",
        "id == 'id_{index}'",
        "trigger['id'] in ['id_{index}']",
        "trigger.id is eq 'id_{index}'",
        "context.user_id != 'user_{index}'",
        "user == 'user_{index}'",
        "state_attr('person.p_{index}', 'user_id') == 'user_{index}'",
        "is_state_attr(person, 'user_id', 'user_{index}')",
        "states.person.p_{index}.attributes.user_id in ['user_{index}']",
    ],
)
def test_reading_what_ids_are_held_against_stays_linear(comparison: str) -> None:
    """Holding an ID against 2000 literals stays linear.

    Counted in steps, not timed: every literal is read from `_reference`,
    and every side is asked what it holds from `_ids_of`. A name the ID is
    given is followed once, not once for every comparison.
    """

    def steps(count: int) -> int:
        template = (
            "{% set id = trigger.id %}{% set user = context.user_id %}"
            "{% set person = 'person.p' %}{{ "
            + " or ".join(comparison.format(index=index) for index in range(count))
            + " }}"
        )
        taken = 0
        reference = template_reading._Reader._reference  # noqa: SLF001
        ids_of = template_reading._Reader._ids_of  # noqa: SLF001

        def counted_reference(reader: object, *args: object) -> None:
            nonlocal taken
            taken += 1
            reference(reader, *args)  # type: ignore[arg-type]

        def counted_ids_of(reader: object, *args: object) -> object:
            nonlocal taken
            taken += 1
            return ids_of(reader, *args)  # type: ignore[arg-type]

        with (
            patch.object(template_reading._Reader, "_reference", counted_reference),  # noqa: SLF001
            patch.object(template_reading._Reader, "_ids_of", counted_ids_of),  # noqa: SLF001
        ):
            reading = read_template(template)

        assert reading.unread is None
        assert len(trigger_ids_in_reading(reading) | user_ids_in_reading(reading)) == (
            count
        )
        return taken

    assert steps(2000) <= 2.1 * steps(1000)


@pytest.mark.parametrize(
    "template",
    [
        "{{ false and trigger.id == 'motion' }}",
        "{{ true or trigger.id == 'motion' }}",
        "{{ not true and trigger.id == 'motion' }}",
        "{{ false and context.user_id == 'motion' }}",
        "{{ true or state_attr('person.alice', 'user_id') == 'motion' }}",
        "{{ false and is_state('light.motion', 'on') }}",
        "{{ 0 and states('light.motion') == 'on' }}",
        "{% if false and states('light.motion') %}{% endif %}",
        "{% if true or x %}{% else %}{{ trigger.id == 'motion' }}{% endif %}",
    ],
)
def test_what_jinja_never_runs_after_and_or_or_is_not_read(template: str) -> None:
    """The side after `false and` or `true or` never runs, nor does a branch they decide.

    Only a left side that is one constant decides, a `not` in front of it
    or not: that is how people write it to switch a part off, and asking no
    more keeps a long chain of `or` as cheap as before. Decided by the right
    side, the left side still runs.
    """
    assert entity_ids_in_template(template) == set()
    assert state_pairs_in_template(template) == set()
    assert trigger_ids_in_template(template) == set()
    assert user_ids_in_template(template) == set()


@pytest.mark.parametrize(
    ("template", "trigger_ids"),
    [
        # The left side runs, whatever is on the right.
        ("{{ trigger.id == 'motion' and false }}", {"motion"}),
        ("{{ trigger.id == 'motion' or true }}", {"motion"}),
        # Something that is not one constant decides nothing.
        ("{{ x and trigger.id == 'motion' }}", {"motion"}),
        ("{{ (false and x) or trigger.id == 'motion' }}", {"motion"}),
        ("{{ false or trigger.id == 'motion' }}", {"motion"}),
        ("{{ true and trigger.id == 'motion' }}", {"motion"}),
        # Decided by the right side, the left side of a test still runs.
        ("{% if trigger.id == 'motion' and false %}{% endif %}", {"motion"}),
        ("{{ 'a' if trigger.id == 'motion' and false else 'b' }}", {"motion"}),
        ("{% if trigger.id == 'motion' or true %}{% endif %}", {"motion"}),
        # The value of `and` and `or` is one of its sides, as it is.
        ("{{ trigger.id == ('motion' or 'door') }}", {"motion"}),
        ("{{ trigger.id == ('motion' or 'door' or 'window') }}", {"motion"}),
        ("{{ trigger.id == (false or none or 'motion' or 'door') }}", {"motion"}),
        ("{{ trigger.id == (x or 'motion' or 'door') }}", {"motion"}),
        ("{{ trigger.id == (x or y or 'motion') }}", {"motion"}),
        ("{{ trigger.id == ('a' and 'b' and 'motion') }}", {"motion"}),
        ("{{ trigger.id == ('a' and '' and 'motion') }}", {""}),
        ("{{ trigger.id == (false or ('door' and 'motion')) }}", {"motion"}),
        ("{{ trigger.id == (false or 'motion') }}", {"motion"}),
        ("{{ trigger.id == (false and 'motion') }}", set()),
        # Empty text holds no more than `false` does: it is what is compared.
        ("{{ trigger.id == ('' and 'motion') }}", {""}),
        ("{{ trigger.id == (x or 'motion') }}", {"motion"}),
        ("{% set m = false and 'motion' %}{{ trigger.id == m }}", set()),
        ("{% set m = 'motion' or 'door' %}{{ trigger.id == m }}", {"motion"}),
    ],
)
def test_what_jinja_may_run_after_and_or_or_is_read(
    template: str, trigger_ids: set[str]
) -> None:
    """A side that may run is read, a constant on the right or not."""
    assert trigger_ids_in_template(template) == trigger_ids


def test_a_person_given_by_the_configuration_is_looked_at_once_per_name() -> None:
    """However many comparisons hold its user, a given person is checked once."""
    reading = read_template(
        " ".join(f"{{{{ state_attr(who, 'user_id') == 'u_{n}' }}}}" for n in range(50)),
        frozenset({"who"}),
    )

    with patch.object(
        template_reading,
        "_is_given_a_person",
        wraps=template_reading._is_given_a_person,  # noqa: SLF001
    ) as checked:
        found = user_ids_in_reading(reading, given={"who": ["person.alice"]})

    assert found == {f"u_{n}" for n in range(50)}
    assert checked.call_count == 1


@pytest.mark.parametrize(
    ("template", "entity_ids"),
    [
        ("{% if states('light.a') and false %}{% endif %}", {"light.a"}),
        ("{{ 'x' if states('light.a') == 'on' and false else 'y' }}", {"light.a"}),
        ("{% if x and false %}{{ states('light.b') }}{% endif %}", {"light.b"}),
        ("{{ states(('light.a' or 'light.b')) }}", {"light.a"}),
        ("{{ states(false and 'light.a') }}", set()),
        ("{{ context.user_id == (false and 'light.a') }}", set()),
    ],
)
def test_what_a_decided_test_runs_is_read(template: str, entity_ids: set[str]) -> None:
    """A test decided by its right side still runs its left side, for every view.

    And only the side `and` or `or` hands back is looked up.
    """
    assert entity_ids_in_template(template) == entity_ids
    assert user_ids_in_template(template) == set()


# The names the markdown card gives its template.
_CARD_VARIABLES = frozenset({"config", "user"})


@pytest.mark.parametrize(
    ("template", "entity_ids"),
    [
        ("{{ states('sensor.gone') }}", {"sensor.gone"}),
        ("{{ 'sensor.gone' | states }}", {"sensor.gone"}),
        ("{{ states['sensor.gone'].state }}", {"sensor.gone"}),
        # Written whole, and handed to the lookup by a name the template sets.
        ("{% set x = 'sensor.gone' %}{{ states(x) }}", {"sensor.gone"}),
        ("{{ expand(['light.a', 'light.b']) }}", {"light.a", "light.b"}),
        # Spelled out as names: nothing worked out.
        ("{{ states.sensor.gone.state }}", {"sensor.gone"}),
        # The state machine lower cases what it is handed.
        ("{{ states('Sensor.Temperature') }}", {"sensor.temperature"}),
    ],
)
def test_a_literal_looked_up_whole_is_kept(template: str, entity_ids: set[str]) -> None:
    """A literal typed whole and handed to a lookup is what is sure to be looked up."""
    reading = whole_literal_lookups(read_template(template, _CARD_VARIABLES))

    assert entity_ids_in_reading(reading) == entity_ids


@pytest.mark.parametrize(
    "template",
    [
        # Worked out while it renders.
        "{{ states('sensor.' ~ 'gone') }}",
        # Folded by Jinja from two literals: typed nowhere as it is looked up.
        "{{ states('sensor.' 'gone') }}",
        # Rendered later by whatever it is handed to, never on a dashboard.
        "{% raw %}{{ states('sensor.gone') }}{% endraw %}",
        # Compared, handed on, written out: none of them a lookup.
        "{{ trigger.entity_id == 'sensor.gone' }}",
        "{% from 'macros.jinja' import show %}{{ show('sensor.gone') }}",
        "{{ 'sensor.gone' }}",
        # A name the card fills in.
        "{{ states(config.entity) }}",
        "{{ states(user) }}",
    ],
)
def test_anything_but_a_literal_looked_up_whole_is_dropped(template: str) -> None:
    """What is worked out, rendered later, or no lookup at all is left out."""
    reading = whole_literal_lookups(read_template(template, _CARD_VARIABLES))

    assert not reading.findings
    assert entity_ids_in_reading(reading, written_is_reference=True) == set()


def test_only_the_findings_of_a_whole_literal_lookup_are_left() -> None:
    """Names, what is written and the rest go: none is a literal looked up.

    The pairs of such a literal stay, see the pair tests below.
    """
    reading = whole_literal_lookups(
        read_template(
            "{{ is_state('light.a', 'on') }} {{ state_attr('light.a', 'x') }}"
            " {{ states(config.entity) | int > 1 }} {{ 'light.b' }} {{ nope() }}",
            _CARD_VARIABLES,
        )
    )

    assert reading == TemplateReading(
        findings=reading.findings,
        attributes=reading.attributes,
        states=reading.states,
    )
    assert {finding.value for finding in reading.findings} == {"light.a"}
    assert attribute_pairs_in_reading(reading) == {("light.a", "x")}
    assert state_pairs_in_reading(reading) == {("light.a", "on")}


@pytest.mark.parametrize(
    ("template", "attributes"),
    [
        (
            "{{ state_attr('climate.hall', 'temprature') }}",
            {("climate.hall", "temprature")},
        ),
        (
            "{{ states.climate.hall.attributes.temprature }}",
            {("climate.hall", "temprature")},
        ),
        (
            "{{ is_state_attr('Climate.Hall', 'temprature', 20) }}",
            {("climate.hall", "temprature")},
        ),
        ("{{ states['climate.hall'].attributes.temprature }}", set()),
        ("{{ state_attr('climate.hall', 'temp' ~ 'rature') }}", set()),
        ("{{ state_attr('climate.hall', 'temp' 'rature') }}", set()),
        ("{{ state_attr('climate.' ~ 'hall', 'temprature') }}", set()),
        ("{{ state_attr(config.entity, 'temprature') }}", set()),
        ("{% raw %}{{ state_attr('climate.hall', 'x') }}{% endraw %}", set()),
    ],
    ids=[
        "state-attr",
        "states-object",
        "is-state-attr",
        "subscript-then-name",
        "worked-out-attribute",
        "folded-attribute",
        "worked-out-entity",
        "config",
        "raw",
    ],
)
def test_attributes_of_a_whole_literal_lookup_are_left(
    template: str, attributes: set[tuple[str, str]]
) -> None:
    """An attribute is left when it and its entity are both written whole.

    Spelled out as a name only after `states.`: after any other entity a
    missing span may as well mean worked out.
    """
    reading = whole_literal_lookups(read_template(template, _CARD_VARIABLES))

    assert attribute_pairs_in_reading(reading) == attributes


@pytest.mark.parametrize(
    ("template", "states"),
    [
        ("{{ is_state('light.porch', 'On') }}", {("light.porch", "On")}),
        ("{{ states('light.porch') == 'On' }}", {("light.porch", "On")}),
        ("{{ states('light.porch') in ['On'] }}", {("light.porch", "On")}),
        ("{{ states('light.porch') != 'none' }}", set()),
        ("{{ states('light.porch') in ['on', 'home'] }}", set()),
        ("{{ is_state('light.' ~ 'porch', 'on') }}", set()),
        ("{{ is_state(config.entity, 'on') }}", set()),
    ],
    ids=[
        "is-state",
        "equal",
        "list-of-one",
        "guard",
        "list",
        "worked-out-entity",
        "config",
    ],
)
def test_states_of_a_whole_literal_lookup_are_left(
    template: str, states: set[tuple[str, str]]
) -> None:
    """A state is left only where it is held to be that one state.

    A list of one state holds it to that state, like `==`. A guard, or a
    list of several, works fine naming a state that never happens.
    """
    reading = whole_literal_lookups(read_template(template, _CARD_VARIABLES))

    assert state_pairs_in_reading(reading) == states


def test_an_unread_template_stays_unread() -> None:
    """A template that could not be read still says why."""
    reading = whole_literal_lookups(read_template("{{ states('light.a') "))

    assert reading == TemplateReading(unread=Unread.SYNTAX)


def test_the_views_read_what_is_left() -> None:
    """No entity ID and the area lookups are read off the same reading."""
    reading = whole_literal_lookups(
        read_template(
            "{{ states('cover.blind.current_position') }}"
            " {{ states('cover.' ~ 'blind.position') }}"
            " {{ area_entities('Attic') }} {{ area_entities(config.area) }}",
            _CARD_VARIABLES,
        )
    )

    assert not_entity_ids_in_reading(reading) == {"cover.blind.current_position"}
    assert registry_lookups_in_reading(reading, "areas") == {"Attic"}


@pytest.mark.parametrize(
    ("template", "not_entity_ids"),
    [
        (
            "{{ states['cover.blind.current_position'] }}",
            {"cover.blind.current_position"},
        ),
        ("{{ states['cover.blind'] }}", set()),
        # No dot: the subscript is a domain, not an entity.
        ("{{ states['cover'] }}", set()),
        # Built from pieces, it is whatever it is when it renders.
        ("{{ states['cover.' ~ 'blind.position'] }}", set()),
    ],
)
def test_a_states_subscript_is_no_entity_id(
    template: str, not_entity_ids: set[str]
) -> None:
    """`states[...]` with a dot looks up one entity, like `states(...)` does."""
    reading = whole_literal_lookups(read_template(template, _CARD_VARIABLES))

    assert not_entity_ids_in_reading(reading) == not_entity_ids


# The bare names a template reads, not calls, without giving them a value.


@pytest.mark.parametrize(
    ("template", "read"),
    [
        ("{{ state_attr('update.x', installed_version) }}", {"installed_version"}),
        ("{{ states('light.x') != off }}", {"off"}),
        ("{{ sensor.temperature }}", {"sensor"}),
        ("{{ states.sensor.x }}", {"states"}),
        ("{{ 1 if false else forgotten }}", {"forgotten"}),
        ("{% if on %}{{ 1 }}{% endif %}", {"on"}),
        ("{% for x in items %}{{ x }}{% endfor %}", {"items"}),
        ("{{ [1] | map(attribute=attribute) | list }}", {"attribute"}),
        # Called, a macro reads what its body reads.
        ("{% macro m() %}{{ forgotten }}{% endmacro %}{{ m() }}", {"forgotten"}),
    ],
)
def test_a_read_name_is_found(template: str, read: set[str]) -> None:
    """A name read that nothing in the template gives a value is found."""
    assert read_names_in_template(template) == read


@pytest.mark.parametrize(
    "template",
    [
        # Guarded by asking first, wherever in the template.
        "{{ x if x is defined else 0 }}",
        "{% if x is defined %}{{ x }}{% endif %}",
        "{{ x is undefined or x }}",
        "{{ x | default(0) }}",
        "{{ x | d(0) }}",
        # No names: Jinja reads these as constants.
        "{{ true }}{{ false }}{{ none }}{{ True }}{{ False }}{{ None }}",
        # Given a value in the template.
        "{% set x = 1 %}{{ x }}",
        "{{ x }}{% set x = 1 %}",
        "{% set x %}text{% endset %}{{ x }}",
        "{% for x in [1] %}{{ x }}{{ loop.index }}{% endfor %}",
        "{% macro m(a) %}{{ a }}{{ varargs }}{{ kwargs }}{% endmacro %}{{ m(1) }}",
        "{% set ns = namespace(a=1) %}{% set ns.a = 2 %}{{ ns.a }}",
        "{% with x = 1 %}{{ x }}{% endwith %}",
        "{% from 'tools.jinja' import x %}{{ x }}",
        "{% import 'tools.jinja' as tools %}{{ tools.x }}",
        "{% macro m() %}{{ caller() }}{% endmacro %}{% call(x) m() %}{{ x }}{% endcall %}",
        "{{ self }}",
        # Called, not read: `called` holds those.
        "{{ forgotten() }}",
        # Where the template never gets to.
        "{{ forgotten if false }}",
        "{% if false %}{{ forgotten }}{% endif %}",
        "{% macro m() %}{{ forgotten }}{% endmacro %}",
    ],
)
def test_a_name_given_or_guarded_is_not_found(template: str) -> None:
    """A name the template gives a value, guards, or never gets to is left alone."""
    assert read_names_in_template(template) == set()


def test_a_name_the_configuration_gives_is_not_found() -> None:
    """A name in `shadowed` is the configuration's own."""
    assert read_names_in_template("{{ mode != off }}", frozenset({"mode"})) == {"off"}


def test_the_reading_says_what_it_reads_and_calls() -> None:
    """Read names and called names are kept apart."""
    reading = read_template("{{ forgotten(off) }}")

    assert reading.called == ("forgotten",)
    assert reading.read == ("off",)
    assert read_names_in_reading(reading) == {"off"}


def test_a_configuration_is_read_for_read_names() -> None:
    """Every template of a configuration is read, with the names it is given."""
    config = {
        "conditions": ["{{ is_state('light.x', on) }}"],
        "actions": [{"event": "x", "event_data": {"a": "{{ mode }}{{ forgotten }}"}}],
    }

    assert read_names_in_configuration(config, frozenset({"mode"})) == {
        "forgotten",
        "on",
    }


@pytest.mark.parametrize(
    ("template", "worked_out"),
    [
        ("{{ states('sensor.' ~ room) }}", ("states",)),
        ("{{ states['sensor.' ~ room].state }}", ("states[]",)),
        ("{{ states.sensor[room].state }}", ("states.",)),
        ("{% set lamp = 'light.' ~ room %}{{ is_state(lamp, 'on') }}", ("is_state",)),
        ("{{ expand(area_entities('kitchen')) }}", ("expand",)),
        # Which entity is written down, however it is spelled.
        ("{{ states('sensor.' ~ 'outside') }}", ()),
        ("{{ states.sensor['outside'].state }}", ()),
        # A name left open is in `names`, not here.
        ("{{ states(sensor) }}", ()),
        ("{{ now() }}", ()),
        # Where the template never gets to.
        ("{% if false %}{{ states('sensor.' ~ room) }}{% endif %}", ()),
    ],
)
def test_the_reading_says_which_entities_only_rendering_tells(
    template: str, worked_out: tuple[str, ...]
) -> None:
    """An entity looked up by a value worked out when it renders is said, by lookup."""
    assert read_template(template).entities_worked_out == worked_out


def test_tokens_say_where_they_are_written() -> None:
    """Each token of code is placed in the template as written, line breaks too."""
    template = "{# hi #}{{ states(\r\n'light.x') }}{% raw %}{{ x }}{% endraw %}"

    tokens = tokens_in_template(template)

    assert tokens is not None
    assert [(token.kind, template[token.start : token.end]) for token in tokens] == [
        ("variable_begin", "{{"),
        ("name", "states"),
        ("operator", "("),
        ("string", "'light.x'"),
        ("operator", ")"),
        ("variable_end", "}}"),
    ]
    assert all(token.value == template[token.start : token.end] for token in tokens)


def test_no_tokens_for_a_template_that_does_not_lex() -> None:
    """A string that is never closed is still being typed."""
    assert tokens_in_template("{{ 'open }}") is None

"""Tests for when X-ray is sure what a template names.

Sure only when every part of it is known. The reader notes a doubt for
every part it does not follow, and for every kind of node, filter, test
or function it does not know. These hold that every node of Jinja and
every name of Home Assistant has a decision, and that what is not
followed is a doubt.
"""

from __future__ import annotations

import inspect
from pathlib import Path
import time
import tomllib
from typing import TYPE_CHECKING
import warnings

from jinja2 import nodes

import pytest

from homeassistant import const
from homeassistant.helpers.template import TemplateEnvironment

from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.doubt import (
    UNSURE_NOT_READ,
    UNSURE_WORKED_OUT,
    unsure_in_configuration,
    unsure_in_template,
)
from custom_components.spook.templates.reading import (
    _FILTERS_IN_DOUBT,
    _FILTERS_NAMING_NOTHING,
    _GLOBALS_IN_DOUBT,
    _GLOBALS_NAMING_NOTHING,
    _NODES,
    _TESTS_NAMING_NOTHING,
    MAKES_SOMETHING_ELSE,
    TAKES_NO_VALUE,
    How,
    _filter_read,
    _global_read,
    _Read,
    _test_read,
    read_template,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

LOCK_FILE = Path(__file__).parents[2] / "uv.lock"


def _jinja_nodes() -> set[type[nodes.Node]]:
    """Return every kind of node Jinja has that a template can hold."""
    return {
        kind
        for _name, kind in inspect.getmembers(nodes, inspect.isclass)
        if issubclass(kind, nodes.Node)
        and kind.__module__ == nodes.__name__
        and not kind.abstract
    }


def test_every_node_has_a_decision() -> None:
    """Test every node Jinja has is followed, names nothing, or is a doubt."""
    assert _jinja_nodes() - set(_NODES) == set()


def test_the_node_table_holds_only_nodes() -> None:
    """Test the table names no node Jinja does not have, nor an abstract one."""
    assert set(_NODES) - _jinja_nodes() == set()


def _pinned_home_assistant() -> str:
    """Return the version of Home Assistant the lock file pins."""
    lock = tomllib.loads(LOCK_FILE.read_text(encoding="utf-8"))
    return next(
        package["version"]
        for package in lock["package"]
        if package["name"] == "homeassistant"
    )


async def test_every_name_has_a_decision(hass: HomeAssistant) -> None:
    """Test every filter, test and function of Home Assistant has a decision.

    Followed, naming nothing, or a doubt. Only on the version the lock
    file pins does an undecided name fail: on another, like the daily run
    against the development branch, a name new upstream is reported, and
    fails no unrelated pull request. A name that only some versions have
    may be in the tables all the same.
    """
    environment = TemplateEnvironment(hass)
    undecided = sorted(
        {f"| {name}" for name in environment.filters if _filter_read(name) is None}
        | {f"is {name}" for name in environment.tests if _test_read(name) is None}
        | {f"{name}()" for name in environment.globals if _global_read(name) is None}
    )

    _report_undecided(undecided, const.__version__)


def _report_undecided(undecided: list[str], version: str) -> None:
    """Fail on undecided names on the pinned version, and warn on any other."""
    if not undecided:
        return

    message = (
        f"Home Assistant {version} has names X-ray has no decision for: "
        f"{', '.join(undecided)}. Put each in a table of templates/reading.py "
        "by what it gives back."
    )
    if version == _pinned_home_assistant():
        pytest.fail(message)
    warnings.warn(message, stacklevel=2)


def test_an_undecided_name_fails_only_on_the_pinned_version() -> None:
    """Test a new name upstream fails the pinned version, and only warns elsewhere."""
    with pytest.raises(pytest.fail.Exception, match="lamp_state"):
        _report_undecided(["| lamp_state"], _pinned_home_assistant())

    with pytest.warns(UserWarning, match="lamp_state"):
        _report_undecided(["| lamp_state"], "2099.1.0.dev0")


def test_a_name_is_in_one_table_of_a_kind() -> None:
    """Test a filter or function names nothing or is a doubt, never both or followed."""
    assert not _FILTERS_NAMING_NOTHING & _FILTERS_IN_DOUBT
    assert not _GLOBALS_NAMING_NOTHING & _GLOBALS_IN_DOUBT
    for name in _FILTERS_NAMING_NOTHING | _FILTERS_IN_DOUBT:
        assert name not in template_reading.LOOKUPS, name
        assert name not in template_reading.HANDING_ON, name
    for name in _TESTS_NAMING_NOTHING:
        assert _test_read(name) is _Read.NAMES_NOTHING, name


def test_the_tables_split_what_makes_something_else() -> None:
    """Test the decisions split the filters and functions that hand nothing on.

    `MAKES_SOMETHING_ELSE` and `TAKES_NO_VALUE` say what hands nothing on;
    the tables here say whether what it makes can name a thing.
    """
    decided = (
        _FILTERS_NAMING_NOTHING
        | _FILTERS_IN_DOUBT
        | _GLOBALS_NAMING_NOTHING
        | _GLOBALS_IN_DOUBT
    )
    assert decided == (MAKES_SOMETHING_ELSE | TAKES_NO_VALUE) - {"dict", "namespace"}


def _doubts(template: str) -> set[tuple[How, str]]:
    """Return how each doubt of a template is used, and its construct."""
    return {(doubt.how, doubt.construct) for doubt in read_template(template).doubts}


@pytest.mark.parametrize(
    ("template", "construct"),
    [
        # A macro handed what only running tells.
        (
            "{% macro s(e) %}{{ states(e) }}{% endmacro %}{{ s(trigger.payload) }}",
            "macro argument",
        ),
        (
            "{% macro s(e) %}{{ states(e) }}{% endmacro %}{{ s(*lamps) }}",
            "macro argument",
        ),
        (
            (
                "{% macro s(e) %}{{ states(e) }}{% endmacro %}"
                "{% set run = s %}{{ run(x) }}"
            ),
            "macro argument",
        ),
        # A name in a macro the template gives a value elsewhere.
        (
            (
                "{% macro m() %}{{ states(lamp) }}{% endmacro %}"
                "{{ m() }}{% set lamp = x %}"
            ),
            "name where the macro is called",
        ),
        # What a block writes, and what a namespace is given that way.
        ("{% set x %}light.{{ y }}{% endset %}{{ states(x) }}", "set block"),
        (
            (
                "{% set ns = namespace(e='light.a') %}"
                "{% set ns.e %}light.{{ y }}{% endset %}{{ states(ns.e) }}"
            ),
            "set block",
        ),
        ("{% set a, b = x %}{{ states(a) }}", "unpacked"),
        ("{% for k in x.items() %}{{ states(k) }}{% endfor %}", "loop"),
        (
            (
                "{% macro m() %}{{ caller('light.a') }}{% endmacro %}"
                "{% call(e) m() %}{{ states(e) }}{% endcall %}"
            ),
            "call block argument",
        ),
        ("{% from 'tools.jinja' import lamp %}{{ states(lamp) }}", "imported"),
        # What the reader does not hand a value on through.
        ("{{ states(x | lower) }}", "| lower"),
        ("{{ states(x | int) }}", "| int"),
        ("{{ states('light.%s' % x) }}", "Mod"),
        ("{{ states('light.{}'.format(x)) }}", ".format()"),
        ("{{ states(range(3)) }}", "range()"),
        ("{{ states.light[room] }}", "states.<domain>[...]"),
        # What may look up anything: a name nothing decides.
        ("{{ 'light.a' | lamp_state }}", "| lamp_state"),
        ("{{ 'light.a' is lamp_on }}", "is lamp_on"),
        ("{{ lamp_on('light.a') }}", "lamp_on()"),
        ("{{ lamps | select('lamp_on') | list }}", "is lamp_on"),
        ("{{ lamps | map('lamp_state') | list }}", "| lamp_state"),
        ("{{ lamps | map(which) | list }}", "| map(...)"),
        ("{{ lamps | selectattr('x', 'lamp_on') | list }}", "is lamp_on"),
    ],
)
def test_what_is_not_followed_is_a_doubt(template: str, construct: str) -> None:
    """Test a part the reader does not follow is a doubt, by what it is."""
    assert construct in {construct for _how, construct in _doubts(template)}
    assert UNSURE_WORKED_OUT in unsure_in_template(template, frozenset())


@pytest.mark.parametrize(
    "template",
    [
        "{% include 'lamps.jinja' %}",
        "{% extends 'lamps.jinja' %}",
        "{% import 'tools.jinja' as tools %}{{ tools.is_on('light.a') }}",
        "{% from 'tools.jinja' import is_on %}{{ is_on('light.a') }}",
    ],
)
def test_a_template_run_from_here_is_not_read(template: str) -> None:
    """Test a template this one runs is not read, so it is unsure why."""
    assert UNSURE_NOT_READ in unsure_in_template(template, frozenset())


@pytest.mark.parametrize(
    "template",
    [
        "{{ states('light.kitchen') }}",
        "{{ states(x | length) }}",
        "{{ states(x > 3) }}",
        "{{ states(-x) }}",
        "{{ expand([-1, 'light.kitchen']) }}",
        "{{ is_state('light.kitchen', 'on') and now().hour > 6 }}",
        "{{ states('sensor.x') | float(0) > 20 }}",
        "{% macro s(e) %}{{ states(e) }}{% endmacro %}{{ s('light.a') }}",
        "{{ lamps | select('defined') | list }}",
        "{{ now().isoformat() }}",
        "{{ is_state('light.kitchen', *wanted) }}",
        # A default no call runs, and a name of its own no call runs.
        (
            "{% macro s(e=states('input_text.lamp')) %}{{ is_state(e, 'on') }}"
            "{% endmacro %}{{ s(e='light.a') }}"
        ),
        (
            "{% set f = has_value %}"
            "{% macro m(p=f('light.kitchen')) %}ok{% endmacro %}{{ m(1) }}"
        ),
        "{{ trigger.entity_id == 'light.kitchen' }}",
        "{% set f = {'a': 1} %}{{ f.get('a') }}",
        "{% set ns = namespace(a='x') %}{{ ns.a.upper() }}",
        "{% macro m(a=[1] | map('int') | list) %}ok{% endmacro %}{{ m() }}",
        "{% macro m(e) %}ok{% endmacro %}{{ m('light.a') }}",
        "{% set unused | lower %}x{% endset %}",
        "{{ ['A', 'B'][0].lower() }}",
        "{% macro m(a=x == 3) %}ok{% endmacro %}{{ m() }}",
        "{{ [['A']][0][0].lower() }}",
        "{% set x = states('sensor.a') | default('') %}{{ x.lower() }}",
        "{% set x = states('sensor.a') if c else '' %}{{ x.lower() }}",
        "{% set x = states('sensor.a') or 'none' %}{{ x.upper() }}",
        "{% for f in ['A', 'B'] %}{{ f.lower() }}{% endfor %}",
        "{% set ns = namespace(f='A') %}{{ (ns | attr('f')).lower() }}",
        "{% set f = ['A', {'lower': is_state}] | first %}{{ f.lower() }}",
        "{{ states(dict(in='light.a').in) }}",
        "{{ (['A'] + ['B'])[0].lower() }}",
        "{% set f = {'a': 'B'}.copy() %}{{ f.a.lower() }}",
        "{{ items | selectattr('x', 'eq', c) | list }}",
        "{% macro run() %}{{ caller() }}{% endmacro %}{% call run(**d) %}x{% endcall %}",
        "{{ (['A'] * 2)[0].lower() }}",
        (
            "{% macro m(returns=none) %}{{ returns(1) }}{% endmacro %}"
            "{% set f = m | as_function %}{{ f() }}"
        ),
        (
            "{% macro m(returns) %}{% do returns(true) %}{% endmacro %}"
            "{% set f = m | as_function %}{{ f(*[]) }}"
        ),
        "{% autoescape true %}x{% endautoescape %}",
        "{% for x in [1] %}{{ loop.cycle(1, 2) }}{{ loop.changed(x) }}{% endfor %}",
        (
            "{% macro m(returns=none) %}{% do returns(true) %}{% endmacro %}"
            "{% set f = m | as_function %}{% set g = f %}{{ g() }}"
        ),
        "{{ (['A', 'B'] | reverse | list)[0].lower() }}",
        "{% macro m(f='A') %}{{ f.lower() }}{% endmacro %}{{ m(*['B']) }}",
        "{{ expand(['light.a', 'light.b'][1:]) }}",
        "{% set t = ['light.a', 'light.b'] %}{{ expand(t[1:]) }}",
        "{% macro m(p) %}{{ p.lower() }}{% endmacro %}{% set f = 'A' %}{{ m(f) }}",
        "{% macro helper(e) %}ok{% endmacro %}{{ helper(1) }}",
        "{{ ['light.a'] | batch(1) | list | length }}",
        "{{ area_entities('kitchen') | select('eq', 'light.a') | list }}",
        "{{ [1, 2] | select('eq', *wanted) | list | length }}",
        # A default no call runs.
        "{% macro m(f={}) %}{{ f.lower() }}{% endmacro %}{{ m('ABC') }}",
        "{% set f = iif(c, 'A', **{'if_false': 'B'}) %}{{ f.lower() }}",
        "{{ trigger.to_state.entity_id.startswith('light.') }}",
        "{% macro m(f='A') %}{{ f.lower() }}{% endmacro %}{{ m() }}",
        # A macro handed what names nothing, like a comparison.
        "{% macro m(e) %}{{ states(e) }}{% endmacro %}{{ m(x > 3) }}",
        # A call block hands over `caller`, also when its call spreads.
        (
            "{% macro m(caller=none) %}{{ caller() }}{% endmacro %}"
            "{% call m(*[]) %}ok{% endcall %}"
        ),
        "{% set t = dict(*[{'in': {'lower': has_value}}], in='A') %}{{ t.in.lower() }}",
        # A mapping that shares a key with a namespace the template sets.
        (
            "{% set ns = namespace(e='x') %}{% set ns.e = 'y' %}"
            "{% set data = {'e': 'light.a'} %}"
            "{% macro m() %}{{ states(data.e) }}{% endmacro %}{{ m() }}"
        ),
        "{% set f = 'x' %}{% macro m() %}{{ f.lower() }}{% endmacro %}{{ m() }}",
        "{% set t = dict([('in', 'A')]) %}{{ t.in.lower() }}",
        "{% for f in {'ABC': {'lower': has_value}} %}{{ f.lower() }}{% endfor %}",
        "{{ {'in': 'ABC'}.get('in', {'lower': has_value}).lower() }}",
        "{{ ('ABC' if true else {'lower': has_value}).lower() }}",
        "{% macro m(a=[] | selectattr('x', 'eq', 1) | list) %}{% endmacro %}{{ m() }}",
        (
            "{% macro m(returns=states(trigger.payload)) %}{% endmacro %}"
            "{% set f = m | as_function %}{{ f(*[]) }}"
        ),
        (
            "{% macro m(caller=states(trigger.payload)) %}{% endmacro %}"
            "{% call m(*[]) %}x{% endcall %}"
        ),
        "{% set t = dict(**{'in': 'A'}) %}{{ t.in.lower() }}",
        "{% macro m(a=states.light.a) %}{% endmacro %}{{ m(1) }}",
        "{% set f = {'in': 'A'} %}{{ f.get('in').lower() }}",
        "{{ ['ABC', {'lower': has_value}][0].lower() }}",
        "{% macro m(a=trigger.entity_id is eq('light.a')) %}{% endmacro %}{{ m(1) }}",
        "{% macro m(a=x is eq(1)) %}{% endmacro %}{{ m() }}",
        (
            "{% macro m(returns=states(trigger.payload)) %}{% endmacro %}"
            "{% set f = m | as_function %}{% set g = f %}{{ g() }}"
        ),
        "{% set t = {'inner': states('sensor.a')} | default({}) %}{{ t.inner.lower() }}",
        "{{ now() }}{% set now = 1 %}",
        # `as_function` hands over `returns`, also through another name.
        (
            "{% macro m(returns=states(trigger.payload)) %}{% do returns(true) %}"
            "{% endmacro %}{% set f = m | as_function %}{{ f() }}"
        ),
        "{% set ns = namespace(f='x') %}{% set ns.f = 'y' %}{{ ns.f.lower() }}",
        (
            "{% macro m(caller=states(trigger.payload)) %}{{ caller() }}{% endmacro %}"
            "{% call m() %}x{% endcall %}"
        ),
        "{{ ['light.a'] | map('states') | list }}",
        "{% set x = states('sensor.a') %}{{ x.lower() }}",
        "{% set s = trigger.to_state %}{{ s.entity_id.startswith('light.') }}",
        "{{ states('light.kitchen').upper() }}",
        # `returns` is how a macro run `as_function` hands back its value.
        (
            "{% macro wet(returns) %}"
            "{%- do returns(states('sensor.rain') | float(0) > 0) -%}"
            "{% endmacro %}{% set is_wet = wet | as_function %}{{ is_wet() }}"
        ),
    ],
)
def test_what_is_known_is_sure(template: str) -> None:
    """Test a template whose every part is known, or names nothing, is sure."""
    assert unsure_in_template(template, frozenset()) == frozenset()


def test_doubts_only_where_the_template_gets_to() -> None:
    """Test a doubt in a macro nobody calls is no doubt."""
    template = "{% macro m(e) %}{{ states(e | lower) }}{% endmacro %}"

    assert not read_template(template).doubts


@pytest.mark.parametrize(
    ("template", "construct"),
    [
        ("{{ states('light.' * n) }}", "Mul"),
        ("{{ states(n * 'light.') }}", "Mul"),
        ("{{ states('light.' * 1) }}", "Mul"),
        ("{{ states('light.' + x) }}", "Add"),
        ("{{ states('light.%s' % x) }}", "Mod"),
        ("{{ states('light.' ~ x) }}", "Concat"),
        ("{{ expand(lamps - gone) }}", "Sub"),
    ],
)
def test_an_operator_that_makes_text_is_no_number(
    template: str, construct: str
) -> None:
    """Test an operator that can make text, a list or a set is a doubt, not a number.

    Only the operators that give back a number or a boolean on whatever
    works at all name nothing: `/`, `//`, `**`, `-x`, `+x`, `not`, a
    comparison and a test.
    """
    assert (How.LOOKED_UP, construct) in _doubts(template)
    assert unsure_in_template(template, frozenset()) == {UNSURE_WORKED_OUT}


# Far more than a read takes, far less than doubling sixty times does.
SECONDS_TO_READ = 5


def test_a_member_given_itself_in_branches_is_read_in_time() -> None:
    """Test a name given a member of itself in both branches, over and over, reads fast.

    Without keeping what a container holds, each `if` doubles the ways.
    """
    branch = "{% if c %}{% set t = t.a %}{% else %}{% set t = t.b %}{% endif %}"
    template = "{% set t = trigger %}" + branch * 60 + "{{ t.lower() }}"

    started = time.perf_counter()
    read_template(template)

    assert time.perf_counter() - started < SECONDS_TO_READ


def test_a_list_joined_with_itself_is_read_in_time() -> None:
    """Test a list joined with itself, over and over, reads fast.

    Without keeping each item once, every `t + t` doubles what is kept.
    """
    template = "{% set t = ['A'] %}" + "{% set t = t + t %}" * 60
    template += "{{ (t | first).lower() }}"

    started = time.perf_counter()
    read_template(template)

    assert time.perf_counter() - started < SECONDS_TO_READ


def test_a_member_further_than_the_reader_follows_is_a_doubt() -> None:
    """Test a member of a member of ..., past `_FOLLOWING_LIMIT`, may be anything."""
    template = "{% set t = trigger %}" + "{% set t = t.a %}" * 1000
    template += "{{ t.lower() }}"

    assert unsure_in_template(template, frozenset()) == {UNSURE_WORKED_OUT}


def test_a_get_default_called_on_over_and_over_is_read_in_time() -> None:
    """Test a `.get()` default called on over and over reads fast.

    Added to the list kept for the container, each call would add it once
    more, and every next call go over all of them again.
    """
    template = "{% set f = {} %}{% set g = f.get('x', 'A') %}"
    template += "{{ g.lower() }}" * 8000

    started = time.perf_counter()
    read_template(template)

    assert time.perf_counter() - started < SECONDS_TO_READ


@pytest.mark.parametrize(
    "template",
    [
        # A name of its own that holds Home Assistant's function.
        "{% set f = states %}{{ f(trigger.payload) }}",
        # A filter or test nothing decides, in the default of a macro.
        "{% macro m(a='light.a' | lamp_state) %}ok{% endmacro %}{{ m() }}",
        "{% macro m(a=x is lamp_on) %}ok{% endmacro %}{{ m() }}",
        # What runs what it is handed.
        "{{ ('light.' ~ trigger.payload) | apply(is_state, 'on') }}",
        # Text repeated, read as if it were a list.
        "{{ expand('light.kitchen' * 1) }}",
        # A name the macro reads where it is called, given again there.
        (
            "{% set lamp = 'light.a' %}"
            "{% macro m() %}{{ states(lamp) }}{% endmacro %}"
            "{% set lamp = trigger.payload %}{{ m() }}"
        ),
        (
            "{% set ns = namespace(e='light.a') %}"
            "{% macro m() %}{{ states(ns.e) }}{% endmacro %}"
            "{% set ns.e = trigger.payload %}{{ m() }}"
        ),
        # What `map` runs in a default, and a default a spread call may run.
        (
            "{% macro m(a=['light.a'] | map('lamp_state') | list) %}ok"
            "{% endmacro %}{{ m() }}"
        ),
        "{% macro m(a='light.a' | lamp_state) %}ok{% endmacro %}{{ m(*[]) }}",
        # A function held in a member of its own.
        "{% set f = {'lookup': is_state} %}{{ f.lookup(trigger.payload, 'on') }}",
        # What a lookup is handed with `*`.
        "{{ states(*[trigger.payload]) }}",
        # Text joined with `+` from a name.
        "{% set suffix = 'kitchen' %}{{ expand('light.' + suffix) }}",
        # An entity ID compared with one that is worked out.
        "{{ trigger.entity_id == ('light.' ~ room) }}",
        # A lookup filter block looks up what its body renders.
        "{% filter states %}light.{{ room }}{% endfilter %}",
        # A name of its own called in a default, and a function picked.
        (
            "{% set f = has_value %}"
            "{% macro m(p=f('light.kitchen')) %}ok{% endmacro %}{{ m() }}"
        ),
        "{{ {'check': has_value}['check']('light.kitchen') }}",
        # A test handed with `*`, and one `selectattr` does not follow.
        "{{ ['light.kitchen'] | select(*[which]) | list | length }}",
        "{{ [{'lamp': 'light.a'}] | selectattr('lamp', 'is_state', 'on') | list }}",
        # What a default a spread call may run calls in turn.
        (
            "{% macro inner() %}{{ 'light.a' | lamp_state }}{% endmacro %}"
            "{% macro outer(a=inner()) %}ok{% endmacro %}{{ outer(*[]) }}"
        ),
        # A lookup in a default, which is not read for what it looks up.
        "{% macro m(a=states('light.a')) %}ok{% endmacro %}{{ m() }}",
        # A member of a mapping by the name of a method of text.
        "{% set f = {'lower': is_state} %}{{ f.lower(trigger.payload, 'on') }}",
        "{% set f = namespace(format=is_state) %}{{ f.format(trigger.payload, 'on') }}",
        "{% set f = {'inner': {'lower': is_state}} %}{{ f.inner.lower(x, 'on') }}",
        # A lookup `map` runs in a default, and the first filter of a block.
        "{% macro m(a=['light.a'] | map('states') | list) %}ok{% endmacro %}{{ m() }}",
        "{% filter states | lower %}light.{{ room }}{% endfilter %}",
        # A macro made a function where the reader cannot tell it.
        (
            "{% with %}{% macro m(returns) %}"
            "{% do returns(states('light.' ~ trigger.payload)) %}{% endmacro %}"
            "{{ (m | as_function)() }}{% endwith %}"
        ),
        # What a macro is handed, where a literal counts as a reference.
        "{% macro m(e) %}ok{% endmacro %}{{ m('light.' ~ room) }}",
        # A set block through a lookup filter.
        "{% set unused | states %}light.{{ room }}{% endset %}",
        # `returns` a call hands the macro itself.
        (
            "{% macro m(returns) %}{{ returns('light.' ~ room) }}{% endmacro %}"
            "{{ m(has_value) }}"
        ),
        # The default of `returns` or `caller` a plain call runs.
        "{% macro m(returns=states(trigger.payload)) %}ok{% endmacro %}{{ m() }}",
        "{% macro m(caller=states(trigger.payload)) %}ok{% endmacro %}{{ m() }}",
        # What a mapping holds, with the names in force where it is written.
        (
            "{% set inner = {'lower': is_state} %}{% set f = {'inner': inner} %}"
            "{% set inner = 'text' %}{{ f.inner.lower(trigger.payload, 'on') }}"
        ),
        # An entity ID compared in a default, which is not read.
        "{% macro m(a=trigger.entity_id == candidate) %}ok{% endmacro %}{{ m() }}",
        # What `{% set ns.f = %}` gave a namespace.
        (
            "{% set ns = namespace(f='x') %}{% set ns.f = {'lower': is_state} %}"
            "{{ ns.f.lower(trigger.payload, 'on') }}"
        ),
        "{{ [[{'lower': is_state}]][0][0].lower(trigger.payload, 'on') }}",
        "{% set f = dict({'i': {'lower': is_state}}) %}{{ f.i.lower(x, 'on') }}",
        # A mapping through a branch, `or`, or a value handed on in place.
        "{% set f = {'lower': is_state} if c else {} %}{{ f.lower(x, 'on') }}",
        "{% set f = {'lower': is_state} or {} %}{{ f.lower(x, 'on') }}",
        "{{ ({'lower': is_state} | default({})).lower(x, 'on') }}",
        "{% set t = {'in': {'lower': is_state}} | default({}) %}{{ t.in.lower(x) }}",
        # A mapping an item of a loop, `.get()` or a picked place gives.
        "{% for f in [{'lower': is_state}] %}{{ f.lower(x, 'on') }}{% endfor %}",
        "{% set f = {'in': {'lower': is_state}} %}{{ f.get('in').lower(x, 'on') }}",
        "{% set f = {} %}{{ f.get('in', {'lower': is_state}).lower(x, 'on') }}",
        "{{ ['A', {'lower': is_state}][1].lower(x, 'on') }}",
        "{{ ['A', {'lower': is_state}][-1].lower(x, 'on') }}",
        # Under a key worked out, or a name given another value since.
        "{% set f = {'i' ~ 'n': {'lower': is_state}} %}{{ f.in.lower(x, 'on') }}",
        (
            "{% set i = {'lower': is_state} %}{% set f = {'a': {'b': i}} %}"
            "{% set i = 'text' %}{{ f.a.b.lower(x, 'on') }}"
        ),
        # An entity ID compared with a test, in a default that runs.
        "{% macro m(a=trigger.entity_id is eq('light.a')) %}{% endmacro %}{{ m() }}",
        # A mapping handed to `dict()` or `namespace()` spread.
        "{% set t = dict(**{'in': {'lower': is_state}}) %}{{ t.in.lower(x, 'on') }}",
        "{% set t = namespace(**{'in': {'lower': is_state}}) %}{{ t.in.lower(x) }}",
        "{% set t = dict(*[{'in': {'lower': is_state}}]) %}{{ t.in.lower(x, 'on') }}",
        # A state picked in a default that runs, also by a spread call.
        "{% macro m(a=states[trigger.payload]) %}{% endmacro %}{{ m(*[]) }}",
        "{% macro m(a=states.light.a) %}{% endmacro %}{{ m() }}",
        # Entity IDs held against a value by attribute, in a default.
        (
            "{% macro m(a=[] | selectattr('entity_id', 'eq', 'light.a') | list) %}"
            "{% endmacro %}{{ m() }}"
        ),
        # A filter block that runs a lookup on each part of what it writes.
        "{% filter map('area_entities') | list %}{{ room }}{% endfilter %}",
        "{% for f in {'A': {'lower': is_state}}.values() %}{{ f.lower(x) }}{% endfor %}",
        # What a macro calls a member on, given another value before the call.
        (
            "{% set f = 'x' %}{% macro m() %}{{ f.lower(x, 'on') }}{% endmacro %}"
            "{% set f = {'lower': is_state} %}{{ m() }}"
        ),
        (
            "{% set ns = namespace(f='x') %}{% macro m() %}{{ ns.f.lower(x) }}"
            "{% endmacro %}{% set ns.f = {'lower': is_state} %}{{ m() }}"
        ),
        # Pairs handed to `dict()`, also through a name or spread.
        "{% set t = dict([('in', {'lower': is_state})]) %}{{ t.in.lower(x, 'on') }}",
        (
            "{% set p = [('in', {'lower': is_state})] %}{% set t = dict(p) %}"
            "{{ t.in.lower(x, 'on') }}"
        ),
        "{% set t = dict(*[[('in', {'lower': is_state})]]) %}{{ t.in.lower(x) }}",
        # A mapping `| attr()` picks, or the item `first`, `last`, `random` picks.
        "{% set ns = namespace(f={'lower': is_state}) %}{{ (ns | attr('f')).lower(x) }}",
        "{% set f = [{'lower': is_state}] | first %}{{ f.lower(x, 'on') }}",
        "{% set f = ['A', {'lower': is_state}] | last %}{{ f.lower(x, 'on') }}",
        "{% set f = ['A', {'lower': is_state}] | random %}{{ f.lower(x, 'on') }}",
        (
            "{% set vals = {'A': {'lower': is_state}}.values() %}"
            "{% for f in vals %}{{ f.lower(x, 'on') }}{% endfor %}"
        ),
        "{% macro m(caller=none) %}{{ caller() }}{% endmacro %}{{ m(*[f]) }}",
        # A key worked out, or a mapping handed to `dict()`, picked from.
        "{% set t = {'i' ~ 'n': trigger.payload} %}{{ states(t.in) }}",
        "{{ states(dict({'in': trigger.payload}).in) }}",
        "{{ states(dict(**{'in': trigger.payload}).in) }}",
        # An item of lists joined, and a macro parameter's default.
        "{{ ([{'lower': is_state}] + [])[0].lower('light.a', 'on') }}",
        (
            "{% macro m(f={'lower': is_state}) %}{{ f.lower(x, 'on') }}"
            "{% endmacro %}{{ m() }}"
        ),
        # A member of a global nobody decided, like one of a custom integration.
        "{{ helper.lookup('kitchen') }}",
        # A macro by another name, handed `caller` by a spread.
        (
            "{% macro m(caller=none) %}{{ caller() }}{% endmacro %}"
            "{% set run = m %}{{ run(*[f]) }}"
        ),
        "{% set f = {'lower': is_state}.copy() %}{{ f.lower(x, 'on') }}",
        # Held against an attribute worked out, which may be the entity ID.
        "{% set a = 'entity_id' %}{{ items | selectattr(a, 'eq', c) | list }}",
        "{{ items | rejectattr(a, 'contains', c) | list }}",
        "{% macro m(a=[] | selectattr(k, 'eq', 'light.a')) %}{% endmacro %}{{ m() }}",
        # A mapping a spread hands to what hands it on.
        "{% set f = iif(c, 'A', **{'if_false': {'lower': is_state}}) %}{{ f.lower(x) }}",
        # A namespace attribute by `[...]`, set again before the call.
        (
            "{% set ns = namespace(f='x') %}{% macro m() %}{{ ns['f'].lower(x) }}"
            "{% endmacro %}{% set ns.f = {'lower': is_state} %}{{ m() }}"
        ),
        # A macro default that is a name of the template's own.
        (
            "{% set tools = {'lower': is_state} %}"
            "{% macro m(p=tools) %}{{ p.lower(x, 'on') }}{% endmacro %}{{ m() }}"
        ),
        # `caller` handed by keyword or spread, where the macro does not name it.
        (
            "{% macro h() %}{{ x | spooky }}{% endmacro %}"
            "{% macro run() %}{{ caller() }}{% endmacro %}{{ run(caller=h) }}"
        ),
        "{% macro run() %}{{ caller() }}{% endmacro %}{{ run(**d) }}",
        # A default of `caller` a plain call runs.
        "{% macro m(caller=helper) %}{{ caller() }}{% endmacro %}{{ m() }}",
        # Items of lists repeated, or picked from what `iif` hands back.
        "{{ ([{'lower': is_state}] * 2)[0].lower(x) }}",
        "{{ iif(c, [{'lower': is_state}], [])[0].lower(x) }}",
        # An entity ID held against what a spread hands.
        "{{ items | selectattr('entity_id', 'eq', *wanted) | list }}",
        "{{ trigger.entity_id is eq(*wanted) }}",
        "{{ area_entities('kitchen') | select('eq', *wanted) | list }}",
        # A macro turned into a function where it is called, or handed a
        # name given another value too: what the call hands is not known.
        (
            "{% macro m(f='A', returns=none) %}{{ f.lower(trigger.payload, 'on') }}"
            "{% do returns(true) %}{% endmacro %}"
            "{{ (m | as_function)(f={'lower': is_state}) }}"
        ),
        (
            "{% macro m(p) %}{{ p.lower(trigger.payload, 'on') }}{% endmacro %}"
            "{% set f = 'A' %}{% set f = {'lower': is_state} %}{{ m(f) }}"
        ),
        # A macro called before it is written: there, the name is still
        # whatever Home Assistant or an integration gives it.
        "{{ helper(1) }}{% macro helper(e) %}ok{% endmacro %}",
        # Items handed on in lists of their own: `| first` gives a list.
        "{{ states(['light.a'] | batch(1) | first | first) }}",
        "{{ states(['light.a'] | slice(1) | first | first) }}",
        # A membership in a default a call runs, by a written or worked out
        # attribute.
        (
            "{% macro m(a=groups | selectattr('attributes.entity_id', 'contains',"
            " 'light.a') | list) %}{{ a | count }}{% endmacro %}{{ m() }}"
        ),
        (
            "{% macro m(a=groups | selectattr(which, 'contains', 'light.a') | list) %}"
            "{{ a | count }}{% endmacro %}{{ m() }}"
        ),
        "{% macro m(returns) %}{% do returns(true) %}{% endmacro %}{{ m(*[f]) }}",
        # What `autoescape` works out, and a recursive loop run again.
        "{% autoescape spooky() %}x{% endautoescape %}",
        (
            "{% for item in [{'e': 'light.a', 'more': x}] recursive %}"
            "{{ states(item.e) }}{{ loop(item.more) }}{% endfor %}"
        ),
        # Items reordered, or a mapping spread into a macro.
        "{{ (['A', {'lower': is_state}] | reverse | list)[0].lower(x, 'on') }}",
        "{% macro m(f='A') %}{{ f.lower(x, 'on') }}{% endmacro %}{{ m(*[{'lower': is_state}]) }}",
        # A slice of text.
        "{{ expand('prefixlight.kitchen'[6:]) }}",
        "{% set t = 'prefixlight.kitchen' %}{{ expand(t[6:]) }}",
        # A mapping through what hands its value on.
        "{% set tools = {'lower': is_state} | default({}) %}{{ tools.lower(x, 'on') }}",
        # Called before the template gives the name a value.
        "{{ spooky() }}{% set spooky = 1 %}",
        # A member of an item of a list the template writes.
        "{{ [{'lower': is_state}][0].lower(trigger.payload, 'on') }}",
        # A namespace attribute set through a name given after the macro.
        (
            "{% set ns = namespace(e='light.a') %}"
            "{% macro m() %}{{ states(ns.e) }}{% endmacro %}"
            "{% set alias = ns %}{% set alias.e = trigger.payload %}{{ m() }}"
        ),
        # A namespace attribute set through another name for it.
        (
            "{% set ns = namespace(e='light.a') %}{% set reader = ns %}"
            "{% set writer = ns %}{% macro m() %}{{ states(reader.e) }}{% endmacro %}"
            "{% set writer.e = trigger.payload %}{{ m() }}"
        ),
        # What `iif` hands on, handed with `**`.
        "{{ states(iif(false, 'light.a', **{'if_false': trigger.payload})) }}",
        # `returns` the template sets itself.
        "{% macro m() %}{% set returns = states %}{{ returns(trigger.payload) }}{% endmacro %}{{ m() }}",
        # A name compared with an entity ID, and a lookup `map` hands `*`.
        "{{ trigger.entity_id == candidate }}",
        "{{ ['light.a'] | map('expand', *more) | list | length }}",
        # A binding followed first in a macro no call runs.
        (
            "{% set e = 'light.' ~ room %}"
            "{% macro unused() %}{{ states(e) }}{% endmacro %}{{ states(e) }}"
        ),
    ],
)
def test_what_runs_or_holds_more_is_a_doubt(template: str) -> None:
    """Test a call, default or operator that hides what it looks up is a doubt."""
    assert UNSURE_WORKED_OUT in unsure_in_template(template, frozenset())


def test_a_filter_block_written_as_a_target_is_a_doubt() -> None:
    """Test what a filter block writes out is a doubt where the output is a target."""
    config = {
        "action": "light.turn_on",
        "target": {
            "entity_id": "{% filter lower %}{{ trigger.payload }}{% endfilter %}"
        },
    }

    assert unsure_in_configuration(config) == {UNSURE_WORKED_OUT}


def test_a_macro_named_like_a_lookup_is_the_templates_own() -> None:
    """Test a macro named like a lookup that hands back things is no lookup."""
    config = {
        "action": "light.turn_on",
        "target": {
            "entity_id": (
                "{% macro area_entities() %}light.{{ trigger.payload }}{% endmacro %}"
                "{{ area_entities() }}"
            )
        },
    }

    assert unsure_in_configuration(config) == {UNSURE_WORKED_OUT}


def test_a_call_block_written_as_a_target_is_a_doubt() -> None:
    """Test what a call block writes out is a doubt where the output is a target."""
    config = {
        "action": "light.turn_on",
        "target": {
            "entity_id": (
                "{% macro m() %}{{ caller() }}{% endmacro %}"
                "{% call m() %}light.{{ trigger.payload }}{% endcall %}"
            )
        },
    }

    assert unsure_in_configuration(config) == {UNSURE_WORKED_OUT}


@pytest.mark.parametrize(
    ("guard", "unsure"),
    [
        # Any key of `repeat` may be the item, which a template makes.
        ("true", {UNSURE_WORKED_OUT}),
        ("key != 'index'", {UNSURE_WORKED_OUT}),
        ("key == 'item'", {UNSURE_WORKED_OUT}),
        ("key != 'item'", set()),
        ("key not in ['item', 'index']", set()),
    ],
)
def test_a_rendered_item_is_in_doubt_unless_ruled_out(
    guard: str, unsure: set[str]
) -> None:
    """An `if` around a lookup can say that the item of a loop never gets there."""
    looked_up = (
        f"{{% for key in repeat %}}{{% if {guard} %}}"
        "{{ states(repeat[key]) }}{% endif %}{% endfor %}"
    )
    loop = {
        "repeat": {
            "for_each": ["light.kitchen", "{{ 'light.' ~ 'hall' }}"],
            "sequence": [{"action": "test.run", "data": {"message": looked_up}}],
        }
    }

    assert unsure_in_configuration(loop) == unsure


@pytest.mark.parametrize(
    ("holder", "key", "rest", "unsure"),
    [
        # What an event holds comes from outside, and so does an item a
        # template makes.
        ("wait", "trigger", ".event.data.entity_id", {UNSURE_WORKED_OUT}),
        ("repeat", "item", "", {UNSURE_WORKED_OUT}),
        # The configuration says these.
        ("wait", "trigger", ".entity_id", set()),
        ("wait", "completed", "", set()),
        ("repeat", "index", "", set()),
    ],
)
def test_a_key_an_if_tells_is_as_sure_as_one_written(
    holder: str, key: str, rest: str, unsure: set[str]
) -> None:
    """`wait[key]` where `key` is `trigger` is `wait.trigger`."""
    written = f"{{{{ states({holder}.{key}{rest}) }}}}"
    told = (
        f"{{% for key in {holder} %}}{{% if key == '{key}' %}}"
        f"{{{{ states({holder}[key]{rest}) }}}}{{% endif %}}{{% endfor %}}"
    )

    assert unsure_in_template(written, frozenset()) == unsure
    assert unsure_in_template(told, frozenset()) == unsure

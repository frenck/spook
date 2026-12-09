"""Spook - Your homie. Templates that can never pass, read from their text alone.

A template condition passes only when it renders `true`, and a template
trigger only fires on something that reads as true. A template that was
written so that it can never render that loads fine, never passes, and Home
Assistant says nothing. Quotes inside a `>-` block, a missing `{{`, YAML pasted
into the template field, a YAML comment inside Jinja, a condition that renders
`on`: all of them end up as text that is always there in the output.

Everything here reads the template's own text and Jinja's parse of it, never
a state, a variable or anything else only a run knows. When the output
depends on any of that, the template is not judged. A wrong answer reports a
working automation as broken; a missed one only stays hidden a while longer.
"""

from __future__ import annotations

from enum import StrEnum
from functools import lru_cache
from itertools import product
from typing import TYPE_CHECKING, Any
import unicodedata

from jinja2 import Environment, TemplateSyntaxError, nodes

from homeassistant.helpers.template import (
    Template,
    is_template_string,
    result_as_boolean,
)

from ..base.configuration_cache import CACHE_SIZE
from ..references.extraction import (
    is_switched_off,
    without_disabled_steps,
    without_never_rendered,
)

# Both delimiters, like the state readers ask for before they skip a value as
# a template. What they skip, this reports, and the other way around.
from .reading import (
    is_template_string as is_written_as_template,
    values_compared_as_text,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


class TemplateRole(StrEnum):
    """What Home Assistant does with a template, which decides what passes."""

    # `helpers/condition.py` `async_template`: the render, lowercased, has to
    # be exactly `true`. Nothing else passes, not `on`, not `1`.
    CONDITION = "condition"

    # `components/template/trigger.py`: the render goes through
    # `result_as_boolean`, which also takes `on`, `yes`, `1` and the like.
    # It only fires once it has seen a render that does not read as true, so
    # a template that only ever reads as true never fires either.
    TRIGGER = "trigger"

    # `helpers/script.py` `_async_step_wait_template`: first checked like a
    # condition, then watched by `async_track_template`, which takes what a
    # trigger takes, when its render changes into that. The first render it
    # sees counts as a change, and so does one after a render error.
    WAIT = "wait"


# Only ever used to parse, with the tags Home Assistant adds to Jinja's own.
# Like the parsers in the other readers: its other extensions only add
# functions, filters and tests, which a parse never looks up.
_JINJA_PARSER = Environment(
    autoescape=True, extensions=["jinja2.ext.do", "jinja2.ext.loopcontrols"]
)

# Every text a piece of the output can be, or `None` when that is only known
# while running. A piece that could be anything at all is `None` too.
type _Piece = frozenset[str] | None

# Branches multiply. Past this many outputs the template is read piece by
# piece instead of as a whole.
_MOST_OUTPUTS = 256

# Constants Jinja prints the way Python's `str` does.
_PRINTED_AS_STR = (str, bool, int, float)

# Statements that print nothing themselves: `{% set %}`, `{% do %}`, a macro
# being defined, and imports.
_SILENT_STATEMENTS = (
    nodes.Assign,
    nodes.AssignBlock,
    nodes.ExprStmt,
    nodes.FromImport,
    nodes.Import,
    nodes.Macro,
)

# What a render that reads as true can start with, once Home Assistant has
# stripped it, lowercased. `true`, `yes`, `on` and `enable` as text, `True`
# as Python, and a number other than zero: a digit, a sign or a dot. Python
# also skips a comment, a line continuation and brackets around `True`, as
# `literal_eval` does. Digits are any Unicode digit, like core's regex.
_TRUTHY_STARTS = frozenset("tyoe+-.(#\\")

# The only characters, lowercased, a condition's output can hold besides
# whitespace.
_LETTERS_OF_TRUE = frozenset("true")

# What a template made of constants alone holds: text, constants, and a
# choice between them on a constant test. It renders the same every time.
_CONSTANT_PARTS = (
    nodes.CondExpr,
    nodes.Const,
    nodes.If,
    nodes.Output,
    nodes.Template,
    nodes.TemplateData,
)


def _combined(pieces: list[_Piece]) -> frozenset[str] | None:
    """Return every text the pieces can make together, or `None`."""
    outputs: frozenset[str] = frozenset({""})
    for piece in pieces:
        if piece is None:
            return None
        outputs = frozenset(before + after for before, after in product(outputs, piece))
        if len(outputs) > _MOST_OUTPUTS:
            return None
    return outputs


def _expression(node: nodes.Node) -> _Piece:
    """Return what an expression can print, when that is in the text."""
    if isinstance(node, nodes.TemplateData):
        return frozenset({node.data})

    if isinstance(node, nodes.Const) and (
        node.value is None or isinstance(node.value, _PRINTED_AS_STR)
    ):
        return frozenset({str(node.value)})

    if isinstance(node, nodes.CondExpr):
        # Without an `else`, the other way prints an undefined value, and Home
        # Assistant prints that as nothing.
        otherwise = frozenset({""}) if node.expr2 is None else _expression(node.expr2)
        if isinstance(node.test, nodes.Const):
            # A test written as a constant always goes the same way.
            return _expression(node.expr1) if node.test.value else otherwise
        if (chosen := _expression(node.expr1)) is None or otherwise is None:
            return None
        return chosen | otherwise

    return None


def _branches(node: nodes.If) -> _Piece:
    """Return what an `if` can print, whichever branch it takes.

    Which branch runs is mostly only known while running, so each one
    counts. A test written as a constant is the exception: when false its
    branch never runs, when true the ones after it never do. Without an
    `else`, printing nothing is one of them.
    """
    tests = [node.test, *(branch.test for branch in node.elif_)]
    bodies = [node.body, *(branch.body for branch in node.elif_)]

    reachable: list[list[nodes.Node]] = []
    for test, body in zip(tests, bodies, strict=True):
        if not isinstance(test, nodes.Const):
            reachable.append(body)
        elif test.value:
            reachable.append(body)
            break
    else:
        reachable.append(node.else_)

    outputs: set[str] = set()
    for body in reachable:
        if (pieces := _pieces(body)) is None or (printed := _combined(pieces)) is None:
            return None
        outputs |= printed
    return frozenset(outputs)


def _pieces(body: list[nodes.Node]) -> list[_Piece] | None:
    """Return the output of a body, in order, one piece per printed part.

    `None` when the template takes another one's place with `{% extends %}`,
    as then this text is not what prints.
    """
    pieces: list[_Piece] = []
    for node in body:
        if isinstance(node, nodes.Extends):
            return None
        if isinstance(node, nodes.Output):
            pieces.extend(_expression(child) for child in node.nodes)
        elif isinstance(node, nodes.If):
            pieces.append(_branches(node))
        elif not isinstance(node, _SILENT_STATEMENTS):
            # A loop, an include, a call block and the like: what they print
            # depends on what they run over.
            pieces.append(None)
    return pieces


@lru_cache(maxsize=CACHE_SIZE)
def _output_pieces(template_str: str) -> tuple[_Piece, ...] | None:
    """Return the pieces a template's output is made of, in order.

    `None` for a template Jinja cannot read. Home Assistant refuses to load
    that, and says so itself. Pure in its argument, so cached.
    """
    try:
        parsed = _JINJA_PARSER.parse(template_str)
    except TemplateSyntaxError:
        return None

    if (pieces := _pieces(parsed.body)) is None:
        return None
    return tuple(pieces)


@lru_cache(maxsize=CACHE_SIZE)
def _is_constant(template_str: str) -> bool:
    """Return whether a template is made of constants alone.

    Nothing in it is tracked, so it is never rendered again, and it cannot
    fail to render. A filter, a function or a variable could do either.
    Pure in its argument, so cached.
    """
    try:
        parsed = _JINJA_PARSER.parse(template_str)
    except TemplateSyntaxError:
        return False
    return all(
        isinstance(node, _CONSTANT_PARTS) for node in parsed.find_all(nodes.Node)
    )


def _passes(hass: HomeAssistant, role: TemplateRole, output: str) -> bool | None:
    """Return whether Home Assistant takes this output as passing.

    Asked of Home Assistant itself, by rendering the output as a template
    without any Jinja: that goes through the same stripping and parsing as a
    real render. `None` for an output that holds Jinja of its own, which
    would be rendered again rather than taken as it is.
    """
    if is_template_string(output):
        return None

    rendered = Template(output, hass)
    if role is TemplateRole.CONDITION:
        return rendered.async_render(parse_result=False).lower() == "true"
    return result_as_boolean(rendered.async_render())


def _spoils_true(text: str) -> bool:
    """Return whether output holding this text can never be `true`.

    The whole output, stripped and lowercased, has to be exactly `true`, so
    any other character that is not whitespace rules it out, wherever it is.
    """
    return any(
        not character.isspace() and character.lower() not in _LETTERS_OF_TRUE
        for character in text
    )


def _could_start_truthy(character: str) -> bool:
    """Return whether a render reading as true can start with this character.

    Python reads some characters as others, a fullwidth T as a plain one, so those are
    looked at as Python sees them as well.
    """
    return any(
        candidate.lower() in _TRUTHY_STARTS or candidate.isdecimal()
        for candidate in (character, unicodedata.normalize("NFKC", character)[:1])
    )


def _starts_untruthy(pieces: tuple[_Piece, ...]) -> bool:
    """Return whether the output always starts with what never reads as true.

    The first piece that prints anything decides the first character. Only
    when every text it can be prints something: one that can be empty hands
    that over to whatever comes after it.
    """
    for piece in pieces:
        if piece is None:
            return False

        stripped = {text.lstrip() for text in piece}
        if stripped == {""}:
            continue
        if "" in stripped:
            return False
        return not any(_could_start_truthy(text[0]) for text in stripped)
    return False


def _wait_never_ends(
    hass: HomeAssistant, template_str: str, outputs: frozenset[str]
) -> bool:
    """Return whether a wait with these outputs can never end, but on timeout.

    The check up front takes only `true`. The watch after it fires on the
    first render it sees that reads as true, and later on one that reads as
    true after one that did not, or after a render error. So a wait whose
    outputs all read as true, like `on` or `yes`, ends as soon as it renders
    again: only one that never does, made of constants alone, never ends.
    """
    if any(
        _passes(hass, TemplateRole.CONDITION, output) is not False for output in outputs
    ):
        return False

    readings = {_passes(hass, TemplateRole.TRIGGER, output) for output in outputs}
    if readings == {False}:
        return True
    return readings == {True} and _is_constant(template_str)


def _no_output_passes(
    hass: HomeAssistant, role: TemplateRole, template_str: str, outputs: frozenset[str]
) -> bool:
    """Return whether none of every output a template can give passes."""
    if role is TemplateRole.WAIT:
        return _wait_never_ends(hass, template_str, outputs)

    readings = {_passes(hass, role, output) for output in outputs}
    if role is TemplateRole.TRIGGER:
        # Only a render that does not read as true arms a trigger, a render
        # error never does. So one that always reads as true never fires.
        return readings in ({True}, {False})
    return readings == {False}


def never_passes(hass: HomeAssistant, role: TemplateRole, template_str: str) -> bool:
    """Return whether a template can never render what its role needs.

    Read as a whole when every text it can print is in the template itself,
    whichever branch it takes. Otherwise piece by piece: a condition with a
    piece that always holds something besides `true`, or a trigger or wait
    whose output always starts with what nothing true starts with.
    """
    # Home Assistant's own test for whether there is any Jinja in it. Without
    # it, the text is what renders, and for a wait it is never watched.
    if not is_template_string(template_str):
        static_role = TemplateRole.CONDITION if role is TemplateRole.WAIT else role
        return _passes(hass, static_role, template_str) is False

    if (pieces := _output_pieces(template_str)) is None:
        return False

    if (outputs := _combined(list(pieces))) is not None:
        return _no_output_passes(hass, role, template_str, outputs)

    if role is TemplateRole.CONDITION:
        return any(
            piece is not None and piece and all(_spoils_true(text) for text in piece)
            for piece in pieces
        )
    return _starts_untruthy(pieces)


@lru_cache(maxsize=CACHE_SIZE)
def _says_false(template_str: str) -> bool:
    """Return whether a template is the word false and nothing else.

    `{{ false }}`, or `false` without any Jinja around it. Nobody ends up
    with that by a slip of the quotes or a missing brace: it says "never" in
    so many words. Pure in its argument, so cached.
    """
    # Home Assistant strips what a template renders, so whitespace around it,
    # like the indent and line end a YAML block leaves, says nothing more.
    template_str = template_str.strip()

    if not is_template_string(template_str):
        return template_str.lower() == "false"

    try:
        body = _JINJA_PARSER.parse(template_str).body
    except TemplateSyntaxError:
        return False

    if len(body) != 1 or not isinstance(output := body[0], nodes.Output):
        return False

    return (
        len(output.nodes) == 1
        and isinstance(printed := output.nodes[0], nodes.Const)
        and printed.value is False
    )


def _condition_template(condition: Any) -> str | None:
    """Return the template of a template condition, written out or as shorthand."""
    if isinstance(condition, str):
        return condition if is_template_string(condition) else None

    if not isinstance(condition, dict):
        return None

    kind = condition.get("condition")
    if kind == "template":
        return _template_text(condition.get("value_template"))
    if isinstance(kind, str) and is_template_string(kind):
        return kind
    return None


def _as_list(value: Any) -> list[Any]:
    """Return a value Home Assistant takes as one or a list, as a list."""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _template_text(value: Any) -> str | None:
    """Return a configured template as Home Assistant reads it.

    `cv.template` takes any value but a list or a mapping, as its text:
    `value_template: true` in YAML is the template `True`. Text is handed
    back as it is, not as a copy: a caller that knows where it read that
    very text, like the code editor, finds it back that way.
    """
    if value is None or isinstance(value, (dict, list)):
        return None
    if isinstance(value, str):
        return value
    return str(value)


def _templates_compared_as_text(config: Any) -> list[tuple[str, str]]:
    """Return the templates a trigger or condition compares as text, by their key.

    Home Assistant never renders these, so nothing ever is that text. With
    a `not_` in front, nothing is ever left out.
    """
    return [
        (key, value)
        for key, value in values_compared_as_text(config)
        if isinstance(value, str) and is_written_as_template(value)
    ]


# The shorthand of a condition that holds other conditions.
_LOGICAL_KEYS = frozenset({"and", "or", "not"})

# What an automation has, and a step, trigger or condition does not have
# like this: a step names its action, a trigger its kind, a condition its
# kind, as text. An automation holds the steps, triggers and conditions.
_AUTOMATION_KEYS = frozenset({"triggers", "conditions", "actions"})
_OLD_AUTOMATION_KEYS = frozenset({"trigger", "condition", "action"})


def _is_automation(config: Any) -> bool:
    """Return whether a configuration is an automation, rather than a part of one."""
    if not isinstance(config, dict):
        return False
    # A condition that holds others, `condition: and` with `conditions`,
    # names its kind as text. An automation holds no such thing.
    if isinstance(config.get("condition"), str) and not (
        {"triggers", "actions", "trigger", "action"} & config.keys()
    ):
        return False
    if _AUTOMATION_KEYS & config.keys():
        return True
    return any(
        isinstance(config.get(key), (dict, list)) for key in _OLD_AUTOMATION_KEYS
    )


class _Collector:
    """Walks an automation or a script for the templates that have to pass."""

    def __init__(self) -> None:
        """Start with nothing found."""
        self.found: list[tuple[TemplateRole, str]] = []
        # Templates where Home Assistant takes text, so they never render,
        # by their key.
        self.compared_as_text: list[tuple[str, str]] = []

    def _add(self, role: TemplateRole, value: Any) -> None:
        if (text := _template_text(value)) is not None:
            self.found.append((role, text))

    def triggers(self, triggers: Any) -> None:
        """Collect template triggers, also from a group of triggers."""
        for trigger in _as_list(triggers):
            if not isinstance(trigger, dict):
                continue
            if "triggers" in trigger and len(trigger) == 1:
                self.triggers(trigger["triggers"])
                continue
            if trigger.get("trigger", trigger.get("platform")) == "template":
                self._add(TemplateRole.TRIGGER, trigger.get("value_template"))
            self.compared_as_text.extend(_templates_compared_as_text(trigger))

    def conditions(self, conditions: Any, *, ends_a_loop: bool = False) -> None:
        """Collect template conditions, written out or as shorthand.

        With `ends_a_loop`, these are what a `repeat` runs `until`. One that
        says false in so many words is left out: that is how a loop is told
        to go on until something inside it stops the run, and it does just
        that. Any other template that can never pass still makes a loop
        nobody meant to be endless. #2011.
        """
        for condition in _as_list(conditions):
            if (
                ends_a_loop
                and (template_str := _condition_template(condition)) is not None
                and _says_false(template_str)
            ):
                continue

            if isinstance(condition, str):
                # Home Assistant takes a template on its own as a template
                # condition. Anything else here does not load at all.
                if is_template_string(condition):
                    self._add(TemplateRole.CONDITION, condition)
            elif isinstance(condition, dict):
                self.condition(condition)

    def condition(self, config: dict[str, Any], *, as_step: bool = False) -> None:
        """Collect from one condition, and the ones nested in it."""
        kind = config.get("condition")
        if kind == "template":
            self._add(TemplateRole.CONDITION, config.get("value_template"))
        elif isinstance(kind, list):
            self.conditions(kind)
        elif as_step and isinstance(kind, str) and is_template_string(kind):
            # The shorthand for a condition step: `condition: "{{ ... }}"`.
            self._add(TemplateRole.CONDITION, kind)

        self.compared_as_text.extend(_templates_compared_as_text(config))

        for key in ("conditions", *_LOGICAL_KEYS):
            if key in config:
                self.conditions(config[key])

    def automation(self, config: dict[str, Any]) -> None:
        """Collect from the triggers, conditions and actions of an automation."""
        # Both the current keys and the old ones; Home Assistant takes either.
        self.triggers(config.get("triggers", config.get("trigger")))
        self.conditions(config.get("conditions", config.get("condition")))
        self.actions(config.get("actions", config.get("action")))

    def part(self, config: Any) -> None:
        """Collect from a part of an automation or script, written on its own.

        A step, a trigger or a condition, the way an editor holds one. A
        template on its own in a list is a template condition: in a list
        of steps it would not load.
        """
        if isinstance(config, str):
            self.conditions(config)
        elif not isinstance(config, dict) or is_switched_off(config):
            return
        elif isinstance(config.get("trigger", config.get("platform")), str) or (
            "triggers" in config and len(config) == 1
        ):
            # A trigger, or a group of them, on its own.
            self.triggers(config)
        elif "condition" not in config and _LOGICAL_KEYS & config.keys():
            # The shorthand of a condition: `and:`, `or:` or `not:` alone.
            self.condition(config)
        else:
            self.step(config)

    def actions(self, actions: Any) -> None:
        """Collect from every step, however deeply nested."""
        for step in _as_list(actions):
            if isinstance(step, dict):
                self.step(step)

    def step(self, step: dict[str, Any]) -> None:
        """Collect from one step and the steps it holds."""
        if "wait_template" in step:
            self._add(TemplateRole.WAIT, step["wait_template"])
        if "wait_for_trigger" in step:
            self.triggers(step["wait_for_trigger"])
        if "condition" in step:
            self.condition(step, as_step=True)

        if "if" in step:
            self.conditions(step["if"])
            self.actions(step.get("then"))
            self.actions(step.get("else"))

        if "choose" in step:
            for option in _as_list(step["choose"]):
                if isinstance(option, dict):
                    self.conditions(option.get("conditions"))
                    self.actions(option.get("sequence"))
            self.actions(step.get("default"))

        if isinstance(repeat := step.get("repeat"), dict):
            self.conditions(repeat.get("while"))
            self.conditions(repeat.get("until"), ends_a_loop=True)
            self.actions(repeat.get("sequence"))

        # A branch of `parallel` is a step, or a `sequence` of them, which is
        # a step of its own too.
        self.actions(step.get("parallel"))
        self.actions(step.get("sequence"))


def _one_line(template_str: str) -> str:
    """Return a template on one line, the way the issue shows it."""
    return " ".join(template_str.split())


def never_true_templates(hass: HomeAssistant, domain: str, config: Any) -> set[str]:
    """Return the templates in an automation or script that can never pass.

    The triggers, conditions and actions of an automation, or the `sequence`
    of a script, read as written. Disabled ones are left out: they never
    render. Each template is returned on one line.

    Also a template where a state trigger or condition takes the state it
    waits for, as text. That one is never rendered at all, so it never
    matches. It is returned with its key in front, like `to: {{ ... }}`, as
    the template alone does not say where it is.
    """
    if not isinstance(config, dict):
        return set()

    running = without_never_rendered(without_disabled_steps(config))

    collector = _Collector()
    if domain == "script":
        collector.actions(running.get("sequence"))
    else:
        collector.automation(running)

    never_passing = {
        _one_line(template_str)
        for role, template_str in collector.found
        if never_passes(hass, role, template_str)
    }
    return never_passing | {
        _one_line(f"{key}: {value}") for key, value in collector.compared_as_text
    }


def templates_that_have_to_pass(config: Any) -> list[tuple[TemplateRole, str]]:
    """Return the templates in a configuration that have to pass, with their role.

    An automation, a script, or a part of one the way an editor holds it:
    a list of steps, one step, a trigger or a condition. Read the way
    `never_true_templates` reads them, disabled ones and what never renders
    left out, as is a `repeat` told to go on `until` false. Each template
    is the very text the configuration holds.
    """
    return _collected(config).found


def templates_compared_as_text(config: Any) -> list[tuple[str, str]]:
    """Return the templates in a configuration that are compared as text, by key.

    Like `to: "{{ ... }}"` of a state trigger: Home Assistant never renders
    it. Read the way `templates_that_have_to_pass` reads a configuration,
    and each is the very text the configuration holds.
    """
    return _collected(config).compared_as_text


def _collected(config: Any) -> _Collector:
    """Return what an automation, a script or a part of one has to pass."""
    running = without_never_rendered(without_disabled_steps(config))

    collector = _Collector()
    if _is_automation(running):
        collector.automation(running)
    elif isinstance(running, list):
        for part in running:
            collector.part(part)
    else:
        collector.part(running)
    return collector

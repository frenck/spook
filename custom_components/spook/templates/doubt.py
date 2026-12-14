"""Spook - Your homie. What reading a template cannot tell about what it names.

The doubt X-ray has about what uses what: a template that works out what it
names only when it runs, one that goes through many entities at once, one
that could not be read. Read from the same readings as everything else
(`templates/reading.py`), and from nothing else: the repairs read what a
template names, never this, so changing what counts as sure here changes
no repair.

This imports `templates/reading.py`, never the other way round, and nothing
there reads what only doubt needs. A test holds both.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Any

from .reading import (
    _ITEM,
    _KINDS_OF_THINGS,
    _REPEAT,
    _RUNS_UNREAD,
    _STATES,
    _STATES_SUBSCRIPT,
    Doubt,
    Finding,
    How,
    TemplateReading,
    _collect_values,
    _found_in,
    _Key,
    _read_one_by_one,
    _remembered_reading,
    _rendered_item,
    is_template_string,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from .reading import _Step


# Why part of what a configuration names cannot be told from reading it. For
# whoever says what uses what: an answer that leaves these out claims more
# than was read.
#
# A template that could not be read at all.
UNSURE_NOT_READ = "template_not_read"
# A template that works out what it names only when it runs: an entity ID
# built from parts, a name handed in from outside, a target it writes out.
UNSURE_WORKED_OUT = "worked_out_when_it_runs"
# A template that goes through many entities at once, like every light, or
# every entity of an integration. Which of them it uses, only running tells.
UNSURE_GOES_THROUGH_MANY = "goes_through_many"

# The names Home Assistant hands every template of an automation or script
# itself. What they hold comes from what the configuration names elsewhere,
# like the items `repeat` goes through, so they hide nothing. Not so for
# `trigger`, and `wait.trigger`: see `_TRIGGER_NAMES`.
_HANDED_BY_HOME_ASSISTANT = frozenset({"this", "repeat", "wait"})

# What of a trigger holds what the trigger names in the configuration: the
# entity of a state, numeric state, template or zone trigger, its states
# and the zone, see `_named_by_the_configuration`. The rest, like the data
# of an event, the body of a webhook or an MQTT payload, comes from outside
# and can name any entity.
_TRIGGER_STATES = frozenset({"from_state", "to_state", "zone"})

# The lookups that hand back the entities of something no reader turns into
# entities: every entity of an integration.
_LOOKUPS_OF_MANY = frozenset({"integration_entities"})


def _named_by_the_configuration(finding: Finding) -> bool:
    """Return whether a name Home Assistant hands the template holds what the configuration names.

    Of a trigger only its entity, and the states and the zone it hands on
    as they are, or their entity ID: what a state holds, its attributes
    too, can name any entity.
    """
    path = finding.path
    # The key alone: one an `if` says is the same as one written there.
    first = path[0].key if path and isinstance(path[0], _Key) else None

    # The items of a repeat are given to its loop when the configuration
    # lists them. Left here, they are what its `for_each` renders to.
    if finding.value == _REPEAT:
        return first != _ITEM
    if finding.value == "wait" and first == "trigger":
        path = path[1:]
    elif finding.value != "trigger":
        return finding.value in _HANDED_BY_HOME_ASSISTANT

    keys = tuple(step.key if isinstance(step, _Key) else step for step in path)
    match keys:
        case ("entity_id",):
            return True
        case (holder,) | (holder, "entity_id"):
            return holder in _TRIGGER_STATES
    return False


def _unsure_in_reading(
    reading: TemplateReading,
    written_is_reference: bool,  # noqa: FBT001 - the shape every view has
    given: Mapping[str, Iterable[Any]],
    *,
    defined: _Defined,
) -> set[str]:
    """Return why what one template names cannot be told from reading it.

    `defined` are the templates the configuration gives each variable, for
    one that holds nothing reading can tell: see `_worked_out_variable`.

    Sure only when every part is known: the reader notes a doubt for every
    part it does not follow (`TemplateReading.doubts`), and for every
    filter, test, function or kind of node it does not know. What it
    follows by its tables, and what gives back only a number, a boolean or
    a time, is known. So "used nowhere" is "found nowhere, and nothing is
    left in the templates and configuration X-ray reads that could name
    it". What lives outside of those, like Node-RED, it does not read at
    all. A template this one runs, like an `include`
    or an imported macro, is not read: that is `UNSURE_NOT_READ`.
    """
    if reading.unread is not None:
        return {UNSURE_NOT_READ}

    unsure: set[str] = set()
    for doubt in reading.doubts:
        if doubt.construct in _RUNS_UNREAD:
            unsure.add(UNSURE_NOT_READ)
        elif _hides_a_thing(doubt, written_is_reference=written_is_reference):
            unsure.add(UNSURE_WORKED_OUT)

    for finding in reading.names:
        if (
            why := _unsure_of_name(finding, written_is_reference, given, defined)
        ) is not None:
            unsure.add(why)

    # `states.light | ...` and `states | ...` go through the state machine.
    # Also when what the lookup is handed is a name: `integration_entities(source)`.
    if reading.states_gone_through or any(
        finding.lookup in _LOOKUPS_OF_MANY
        for finding in (*reading.findings, *reading.names)
    ):
        unsure.add(UNSURE_GOES_THROUGH_MANY)

    return unsure


def _hides_a_thing(doubt: Doubt, *, written_is_reference: bool) -> bool:
    """Return whether a doubt hides a thing.

    Looked up as one, compared with one or handed on (a literal there
    is one), or written out where the output is one.
    """
    if _KINDS_OF_THINGS.isdisjoint(doubt.kinds):
        return False
    return doubt.how is not How.WRITTEN or written_is_reference


@dataclass(frozen=True, slots=True)
class _Defined:
    """The templates each variable is given, which are asked about, and the answers."""

    templates: Mapping[str, list[Any]]
    asked: frozenset[str]
    #: Whether a variable is worked out when it runs, by its name and what
    #: the templates are given. Without it, variables that each pick
    #: between the two before them are read again on every path, twice as
    #: often for each one more.
    worked_out: dict[tuple[str, int], bool]


def _unsure_of_name(
    finding: Finding,
    written_is_reference: bool,  # noqa: FBT001 - as the view has it
    given: Mapping[str, Iterable[Any]],
    defined: _Defined,
) -> str | None:
    """Return why a name left open hides what a template names, if it does.

    Only where it is used as a thing: looked up, compared or handed on
    as one, or written out where the output is one.
    """
    looked_up = finding.how is not How.WRITTEN and not _KINDS_OF_THINGS.isdisjoint(
        finding.kinds
    )
    written = finding.how is How.WRITTEN and written_is_reference
    if finding.in_raw or not (looked_up or written):
        return None

    if _rendered_item(finding, given):
        return UNSURE_WORKED_OUT
    if finding.value in given:
        return _unsure_of_variable(finding, given, defined)
    if _named_by_the_configuration(finding):
        return None
    if written and finding.value == _STATES:
        return _unsure_on_states(finding.path)
    return UNSURE_WORKED_OUT


def _unsure_of_variable(
    finding: Finding, given: Mapping[str, Iterable[Any]], defined: _Defined
) -> str | None:
    """Return why a variable a template names hides what it names, if it does."""
    if _worked_out_variable(finding.value, given, defined):
        return UNSURE_WORKED_OUT

    # `states[domain]`, given `light`, is the whole domain.
    if finding.lookup == _STATES_SUBSCRIPT.lookup and any(
        isinstance(value, str) and "." not in value for value in given[finding.value]
    ):
        return UNSURE_GOES_THROUGH_MANY
    return None


def _unsure_on_states(path: tuple[_Step, ...]) -> str | None:
    """Return why `states` written out as a target hides what it names, if it does.

    `states.light.kitchen.entity_id` and `states['light.kitchen']` name one
    entity. So does `states[which]`: what `which` picks is asked on its
    own. The state or an attribute of one is a value, which can name any.
    The rest is a whole domain, or every entity there is.
    """
    keys = [step.key if isinstance(step, _Key) else None for step in path]
    first = keys[0] if keys else ""
    if first is None or (isinstance(first, str) and "." in first):
        after_the_entity = keys[1:]
    elif len(keys) >= 2 and isinstance(first, str) and isinstance(keys[1], str):  # noqa: PLR2004
        # A domain, then an object ID.
        after_the_entity = keys[2:]
    else:
        return UNSURE_GOES_THROUGH_MANY

    return None if after_the_entity in ([], ["entity_id"]) else UNSURE_WORKED_OUT


def _worked_out_variable(
    name: str, given: Mapping[str, Iterable[Any]], defined: _Defined
) -> bool:
    """Return whether what a variable holds is worked out only when it runs.

    When one of the templates it is given is unsure itself, read as what
    it writes out: `lamp: "{{ trigger.event.data.entity_id }}"` is, `{{ lit }}`
    of a variable given a literal is not. Also when another block gives it
    a literal, or one branch of the template does: the other may win.
    """
    if name in defined.asked:
        return False
    if (known := defined.worked_out.get((name, id(given)))) is not None:
        return known

    known = defined.worked_out[name, id(given)] = any(
        _unsure_in_reading(
            _remembered_reading(template, frozenset()),
            True,  # noqa: FBT003 - what it writes out is what the variable holds
            given,
            defined=replace(defined, asked=defined.asked | {name}),
        )
        for template in defined.templates.get(name, ())
    )
    return known


def unsure_in_template(template: str, shadowed: frozenset[str]) -> frozenset[str]:
    """Return why part of what one template names cannot be told from reading it.

    For a template whose output is no reference, like a markdown card's:
    see `_unsure_in_reading`. `shadowed` are the names whoever renders it
    gives it.
    """
    return frozenset(
        _unsure_in_reading(
            _remembered_reading(template, shadowed),
            False,  # noqa: FBT003 - its output is text
            {},
            defined=_Defined({}, frozenset(), {}),
        )
    )


def _templates_held(held: Any) -> list[str]:
    """Return the templates a variable is given, also inside a list or mapping.

    `lamps: ["light.kitchen", "{{ states('input_text.lamp') }}"]` holds what
    the helper says too.
    """
    if isinstance(held, str):
        return [held] if is_template_string(held) else []
    if isinstance(held, dict):
        return [
            each for item in (*held, *held.values()) for each in _templates_held(item)
        ]
    if isinstance(held, (list, tuple)):
        return [each for item in held for each in _templates_held(item)]
    return []


def unsure_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return why part of what a configuration names cannot be told from reading it.

    One of the `UNSURE_` reasons for each kind of template that hides what
    it names, see `_unsure_in_reading`. Empty when every template says what
    it names. Read with the same walk and the same readings as the entities
    a configuration names, and remembered with them.
    """
    if not config:
        return frozenset()

    found_in = _found_in(config)
    key = (_unsure_in_reading, (), shadowed)
    if (known := found_in.get(key)) is None:
        defined: defaultdict[str, list[Any]] = defaultdict(list)
        _collect_values(config, defined, _templates_held)
        view = partial(_unsure_in_reading, defined=_Defined(defined, frozenset(), {}))
        found: set[str] = set()
        for _ in _read_one_by_one(
            config, shadowed, view, found, targets_are_references=True
        ):
            pass
        known = found_in[key] = frozenset(found)
    return known

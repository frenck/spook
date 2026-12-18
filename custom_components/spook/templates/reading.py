"""Spook - Your homie. Templates read by Jinja's own syntax tree.

This reads a template the way Home Assistant does: Jinja parses it, with
Home Assistant's own environment, and each string literal is judged by where
it sits in the tree. A literal handed to a lookup is a reference; one only
written out in a message is not. Nothing has to be vetoed afterwards, the
way the patterns over the source this replaced had to, because nothing is
taken that the tree does not hand over.

Every literal found keeps where it sits in the template as the configuration
holds it, so a later fix can rewrite that one literal and leave every other
character alone.

What a template is read for is in one record, `TemplateReading`. The entity
answer is one view of it, the attribute and state pairs two more, what the
template hands the registries' lookups (devices, areas, floors, labels,
config entries, integrations) the next ones, and what it holds the trigger
ID and the ID of a user against the last two. Every view the plan lists is
there.

The repairs read their templates with this, a whole configuration at a
time: the entity IDs through `async_entity_ids_in_configuration`, and what
is no entity ID, the attribute and state pairs, the devices, areas, floors
and labels, the trigger IDs and the users through the entry points next to
it. Those share one walk of a configuration and one reading of each of its
templates. Config entries, integrations and the lookups with every kind
they may take are read too, and held to the construct matrix, but nothing
reports them yet. And the names a template calls without anything in it
giving them a value, for the repairs to hold against what Home Assistant
offers, and the filters and tests it uses. And the states it uses as a
number as they are, which raises every time it gets there, and the states
it holds equal to a number or a boolean, which never holds.
"""

from __future__ import annotations

import asyncio
import bisect
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from enum import Enum, StrEnum
from functools import cache, lru_cache
import re
import time
from typing import TYPE_CHECKING, Any

from jinja2 import TemplateError, nodes
from jinja2.lexer import TokenStream
from jinja2.parser import Parser

from homeassistant.core import valid_domain, valid_entity_id
from homeassistant.helpers.template import TemplateEnvironment

from ..base.configuration_cache import CACHE_SIZE, per_configuration
from ..const import LOGGER, YIELD_AFTER
from ..references.entity_filtering import (
    KEYS_NAMING_A_FILE,
    NEVER_AN_ENTITY_PREFIXES,
    is_device_id_shaped,
    is_not_an_entity_id,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Iterable, Iterator, Mapping


@dataclass(frozen=True, slots=True)
class Span:
    """Where a literal sits in a template, quotes included.

    In code points of the template as the configuration holds it, not as
    Home Assistant strips it before it compiles. `template[start:end]` is the
    literal as written. Jinja joins literals written side by side into one
    (`'light.' 'kitchen'`); then the span runs from the first quote of the
    first to the last quote of the last, and `folded` says so.
    """

    start: int
    end: int
    folded: bool = False


class Kind(StrEnum):
    """What a value handed to a lookup, or held against an ID, may be."""

    ENTITY_ID = "entity ID"
    DEVICE_ID = "device ID"
    DEVICE_NAME = "device name"
    AREA_ID = "area ID"
    AREA_NAME = "area name"
    AREA_ALIAS = "area alias"
    FLOOR_ID = "floor ID"
    FLOOR_NAME = "floor name"
    FLOOR_ALIAS = "floor alias"
    LABEL_ID = "label ID"
    LABEL_NAME = "label name"
    CONFIG_ENTRY_ID = "config entry ID"
    CONFIG_ENTRY_TITLE = "config entry title"
    INTEGRATION = "integration"
    # Held against `trigger.id`, or against the ID of a user.
    TRIGGER_ID = "trigger ID"
    USER_ID = "user ID"


class How(StrEnum):
    """How a template uses a value it names."""

    # Handed to one of Home Assistant's lookups, or spelled out after
    # `states.`.
    LOOKED_UP = "looked up"
    # Held against something that holds entity IDs: `trigger.entity_id ==`.
    # Or against the trigger ID, or the ID of a user: `trigger.id ==`.
    COMPARED = "compared"
    # Handed to a macro, or to a call of the configuration's own. What that
    # does with it is out of sight, so it counts as a reference.
    HANDED_ON = "handed on"
    # Written out. A reference only where Home Assistant takes the output of
    # the template as one, under `entity_id`.
    WRITTEN = "written"


@dataclass(frozen=True, slots=True)
class Finding:  # pylint: disable=too-many-instance-attributes
    """One value a template names, how it uses it, and where it is written."""

    # The value as written: no case changed, no commas split.
    value: str
    # What it may be, in the order Home Assistant tries them.
    kinds: tuple[Kind, ...]
    how: How
    # The Home Assistant function, filter or test it is handed to, `states.`
    # for the states object, the name it is handed on to, or the ID it is
    # held against.
    lookup: str
    # `None` when there is no one literal to point at: spelled out as names
    # (`states.light.kitchen`), or built from several (`'light.' ~ 'x'`).
    span: Span | None
    # Looked up in the state machine, which tries the entity ID in lower
    # case too (`StateMachine.get`, core.py). The registries do not.
    any_case: bool = False
    # For a name left to whoever renders the template: the part of its value
    # that is used, step by step. `lamps | first` uses the first item of
    # what `lamps` holds, `target.entity_id` one member of it.
    path: tuple[_Step, ...] = ()
    # For a name left to whoever renders the template: whether what is used
    # may be a list, or the whole of a mapping, the way `_Use` says it for a
    # literal. `states(lamps)` finds nothing in a list, `expand(lamps)` its
    # items.
    many: bool = False
    whole: bool = False
    # Held against the user of a person that is a name left to whoever
    # renders the template: that name, as the entity reader leaves it. It
    # holds a user ID only where the name is given a person.
    person: Finding | None = None
    # Found in the text of a `raw` block: a template of its own, rendered
    # later by whatever this one hands it to, an MQTT discovery
    # `value_template` for one. `how` and `lookup` are what that template
    # does with the value, so the views take it like any other.
    in_raw: bool = False


@dataclass(frozen=True, slots=True)
class Pair:  # pylint: disable=too-many-instance-attributes
    """An entity named together with one of its attributes, or one of its states.

    The entity is found the way the entity reader finds it, through names,
    loops and macros: `entity.lookup` is the lookup that made the pair. The
    other half is a literal, as written.
    """

    entity: Finding
    # The entity is a name left to whoever renders the template, and
    # `entity.value` is that name.
    named: bool
    # The attribute, or the state, as written: no case changed.
    value: str
    # `None` when there is no one literal to point at: an attribute spelled
    # out as a name (`.attributes.brightness`), or text built from several.
    span: Span | None
    # A state held to not be this one: `!=`, `not in`, `not is_state(...)`,
    # `reject('is_state', ...)`.
    negative: bool = False
    # Every state the comparison names, this one too, as written. Empty for
    # an attribute.
    listed: tuple[str, ...] = ()
    # An attribute read only to see whether the entity has it, see
    # `ProbedAttribute`. Never set for a state.
    probed: bool = False
    # What the branches around the lookup hold a variable to, see `_Guard`.
    guards: frozenset[_Guard] = frozenset()


class StateLookup(StrEnum):
    """How a template gets the state of an entity, as text, or holds it to a value."""

    # `states('sensor.temperature')`
    CALLED = "called"
    # `'sensor.temperature' | states`
    FILTERED = "filtered"
    # `states.sensor.temperature.state`
    MEMBER = "member"
    # `states['sensor.temperature'].state`
    SUBSCRIPT = "subscript"
    # `is_state('sensor.temperature', 20)`, which holds the state itself.
    IS_STATE = "is_state"
    # `'sensor.temperature' is is_state(20)`, the same as a test.
    IS_STATE_TESTED = "is_state tested"


def _state_in_short(lookup: StateLookup, entity: str, handed: str) -> str:
    """Return the short form of how a template gets the state as text."""
    return {
        StateLookup.CALLED: f"{_STATES}({handed})",
        StateLookup.FILTERED: f"{handed} | {_STATES}",
        StateLookup.MEMBER: f"{_STATES}.{entity}.{_STATE}",
        StateLookup.SUBSCRIPT: f"{_STATES}[{handed}].{_STATE}",
    }[lookup]


@dataclass(frozen=True, slots=True)
class StateAsNumber:
    """A state used as a number, where text never is one.

    A state is always text, or no value at all for an entity that is not
    there. Held against a number with `<`, `<=`, `>` or `>=`, or worked
    out with one by `+`, `-`, `/`, `//` or `**`, it raises, every time.
    Kept in parts, to write a short form of it: not as written.
    """

    lookup: StateLookup
    # The entity ID when written out, otherwise the name it is handed in,
    # or `...` for anything else.
    entity: str
    # Whether `entity` is the entity ID, written out.
    literal: bool
    operator: str
    # The number as Python writes it, `-` in front when written so.
    number: str
    # Written on the left of the operator: `20 < states(...)`.
    number_first: bool = False

    def __str__(self) -> str:
        """Return the short form: `states('sensor.temperature') > 20`."""
        handed = f"'{self.entity}'" if self.literal else self.entity
        state = _state_in_short(self.lookup, self.entity, handed)
        if self.number_first:
            return f"{self.number} {self.operator} {state}"
        return f"{state} {self.operator} {self.number}"


@dataclass(frozen=True, slots=True)
class StateComparedWithNumber:
    """A state held equal to a number or a boolean, which text never is.

    A state is always text, `'5'` and not `5`, and text is never equal to
    a number or to `true` or `false`. So `==` never holds and `!=` always
    does, and so do `in` and `not in` a list of only those. `is_state`
    holds the state with `==` itself, and looks in a list, never in a
    tuple. Nothing raises: the check is just never what it reads like.
    Kept in parts, to write a short form of it: not as written.
    """

    lookup: StateLookup
    # The entity ID when written out, otherwise the name it is handed in,
    # or `...` for anything else.
    entity: str
    # Whether `entity` is the entity ID, written out.
    literal: bool
    # `==`, `!=`, `in` or `not in`. Empty for `is_state`, which holds the
    # state itself.
    operator: str
    # The number, `true` or `false`, or a list of those, in short.
    value: str
    # Written on the left of the operator: `5 == states(...)`.
    value_first: bool = False

    def __str__(self) -> str:
        """Return the short form: `states('sensor.temperature') == 20`."""
        handed = f"'{self.entity}'" if self.literal else self.entity
        if self.lookup is StateLookup.IS_STATE:
            return f"{_IS_STATE}({handed}, {self.value})"
        if self.lookup is StateLookup.IS_STATE_TESTED:
            return f"{handed} is {_IS_STATE}({self.value})"

        state = _state_in_short(self.lookup, self.entity, handed)
        if self.value_first:
            return f"{self.value} {self.operator} {state}"
        return f"{state} {self.operator} {self.value}"


class Unread(StrEnum):
    """Why a template could not be read."""

    # Jinja cannot parse it, so Home Assistant cannot compile it either.
    SYNTAX = "syntax"
    # Nested deeper than Python's stack allows.
    TOO_DEEP = "too deep"
    # Parsed, but a literal could not be placed in the source, or a quoted
    # string in the source was taken by no literal or by two. Something in
    # Jinja moved; the tests say so loudly.
    SPANS = "spans"
    # An extension of Home Assistant's environment rewrites the source
    # before Jinja reads it, so the source is not what is parsed.
    REWRITTEN = "rewritten"
    # Its names go so many ways that following each would take longer than
    # the reader allows one template. Given up on, not read in part.
    TOO_MUCH_WORK = "too much work"


class Output(StrEnum):
    """How what a template writes out makes up the text it renders to."""

    # Each value written out is all of it, whichever way the template goes.
    # Home Assistant strips the whitespace around it.
    WHOLE = "whole"
    # Each is one whole item of comma separated text, as `entity_id` takes.
    ITEMS = "items"
    # Written next to other text or another value: none of them is the
    # output, nor an item of it. `{{ 'light.kitchen' }}_lamp` is not
    # `light.kitchen`.
    JOINED = "joined"


@dataclass(frozen=True, slots=True)
class Doubt:
    """A part of a template whose value reading cannot tell, and how it is used.

    `how` and `kinds` are the use it reaches, as a `Finding` has them.
    `construct` says what the reader does not follow there: a kind of
    node, like `Mod`, a filter, like `| lower`, a test, like `is mine`, or
    a call, like `now()` or `.format()`. Or what a name holds that nobody
    can tell, like a macro argument.
    """

    how: How
    kinds: tuple[Kind, ...]
    construct: str


@dataclass(frozen=True, slots=True)
class TemplateReading:  # pylint: disable=too-many-instance-attributes
    """Everything one template names, read once.

    `findings` are references wherever the template sits. `written` is what
    it writes out, a reference only where its output is taken as one, and
    then only as far as `output` says it is that output.
    `names` are the names it uses the same ways without the template giving
    them a value: those are for whoever renders it to fill in. For those,
    `value` is the name.

    `attributes` pairs an entity with an attribute it reads, `states` with
    a state it holds the state of that entity against.

    `called` are the bare names it calls without giving them a value
    anywhere, and without asking whether they are there: `state(...)`, not
    `x.state(...)`. Whether anything else gives them one, the configuration
    or the environment, is for the caller to ask. `filtered` and `tested`
    are the filters and tests it uses, by name: `| states`, `is is_state`,
    and the ones `map`, `select`, `reject`, `selectattr` and `rejectattr`
    run on each item, where what they hand back is gone through. `read_deep` are the members it reads two steps deep
    of a bare name it gives no value, as written: `states.sensor.x`,
    `states['sensor.x'].state`. Like `called`, only where the template
    gets to. `read` are the bare names it reads, not calls, the same way:
    `{{ sensor.x }}`, `x != off`.

    `entities_worked_out` are the lookups of an entity handed a value only
    rendering tells, like `states('sensor.' ~ room)`: which entity that is,
    the text does not say. Not a name left open, that is in `names`.

    `doubts` are every part whose value reading cannot tell, where that
    value is looked up, written out, compared or handed on, and every
    part that may look up what nobody can tell from here: a filter, test
    or function in none of the tables, or a template it runs that is not
    read here. What does not name anything, like a number, is no doubt.

    `states_gone_through` says whether it goes through `states` itself or a
    domain of it, like `states.light | list`: not only one entity spelled
    out on it, like `states.light.kitchen`.

    `used_as_numbers` are the states it uses as a number as they are, text
    and all: `states('sensor.temperature') > 20`. Like `called`, only where
    the template gets to. `compared_with_numbers` the same for the states
    it holds equal to a number or a boolean: `states('sensor.x') == 5`.

    What it holds the trigger ID or the ID of a user against is in
    `findings` and `names` too, with the kind of ID it is held against.

    The text of a `raw` block that is a template of its own is read too:
    what it looks up, compares or hands on is in `findings`, and its pairs
    with a literal entity in `attributes` and `states`, each with `in_raw`
    set. What it writes, its names, what it holds the trigger ID or a user
    against, and the states it uses as a number or compares with one are
    left out: those belong
    to whoever renders it later, not to whoever renders this one.

    Read or not is in `unread`: a template that could not be read has
    nothing in it, and says why, so it is not mistaken for one that names
    nothing.
    """

    findings: tuple[Finding, ...] = ()
    written: tuple[Finding, ...] = ()
    names: tuple[Finding, ...] = ()
    attributes: tuple[Pair, ...] = ()
    states: tuple[Pair, ...] = ()
    called: tuple[str, ...] = ()
    read: tuple[str, ...] = ()
    filtered: tuple[str, ...] = ()
    tested: tuple[str, ...] = ()
    read_deep: tuple[str, ...] = ()
    entities_worked_out: tuple[str, ...] = ()
    doubts: tuple[Doubt, ...] = ()
    states_gone_through: bool = False
    used_as_numbers: tuple[StateAsNumber, ...] = ()
    compared_with_numbers: tuple[StateComparedWithNumber, ...] = ()
    output: Output = Output.WHOLE
    unread: Unread | None = None


# What Python accepts for a call, and so whether a lookup runs at all.
class Arguments(StrEnum):
    """How a lookup takes its arguments."""

    # Named parameters, bound the way Python binds them.
    NAMED = "named"
    # `expand(*args)`: every argument, lists and groups flattened.
    EVERY = "every"
    # `closest(*args)`: the number of arguments says which one is which.
    CLOSEST = "closest"
    # `distance(*args)`: any argument that is a valid entity ID.
    DISTANCE = "distance"


@dataclass(frozen=True, slots=True)
class Lookup:  # pylint: disable=too-many-instance-attributes
    """One of Home Assistant's template functions that looks something up."""

    # Where it is defined, so the next person can check it.
    source: str
    # What it looks up, per parameter, in the order Home Assistant tries.
    takes: Mapping[str, tuple[Kind, ...]]
    # The parameters in order, and how many of them have no default.
    parameters: tuple[str, ...] = ()
    required: int = 0
    keyword_only: tuple[str, ...] = ()
    arguments: Arguments = Arguments.NAMED
    as_function: bool = True
    as_filter: bool = False
    as_test: bool = False
    # The entity ID goes to the state machine, which tries lower case too.
    any_case: bool = False
    # What it returns holds entity IDs, so a literal compared with it is one.
    gives_entity_ids: bool = False


_ENTITY = (Kind.ENTITY_ID,)
# What `area_id` takes (`resolve_area_id`, helpers/template/helpers.py).
_AREA_LOOKUP = (Kind.AREA_NAME, Kind.AREA_ALIAS, Kind.ENTITY_ID, Kind.DEVICE_ID)
# What `floor_id` takes: a floor by name or alias, then what `area_id` takes.
_FLOOR_LOOKUP = (Kind.FLOOR_NAME, Kind.FLOOR_ALIAS, *_AREA_LOOKUP)
# What the members of an area or a floor are listed by. An entity or device
# ID is tried on the way, and finds no members either way: see the entries.
_AREA_MEMBERS = (Kind.AREA_ID, Kind.AREA_NAME, Kind.AREA_ALIAS)
_FLOOR_MEMBERS = (Kind.FLOOR_ID, Kind.FLOOR_NAME, Kind.FLOOR_ALIAS)
_LABEL_ID_OR_NAME = (Kind.LABEL_ID, Kind.LABEL_NAME)

# Every function, filter and test of Home Assistant's that looks something
# up, read from `homeassistant/helpers/template/` of Home Assistant 2026.11.
# The order of the kinds is the order the function tries them in. A test
# holds this table to the environment of a running Home Assistant: the
# names, the forms and the parameters, and that nothing new is left out.
LOOKUPS: dict[str, Lookup] = {
    # extensions/state.py, `StateExtension`.
    "closest": Lookup(
        "extensions/state.py StateExtension.closest, closest_filter",
        {"entities": _ENTITY},
        arguments=Arguments.CLOSEST,
        as_filter=True,
        any_case=True,
    ),
    "distance": Lookup(
        "extensions/state.py StateExtension.distance",
        {"points": _ENTITY},
        arguments=Arguments.DISTANCE,
    ),
    "expand": Lookup(
        "extensions/state.py StateExtension.expand",
        {"entities": _ENTITY},
        arguments=Arguments.EVERY,
        as_filter=True,
        any_case=True,
        gives_entity_ids=True,
    ),
    "has_value": Lookup(
        "extensions/state.py StateExtension.has_value",
        {"entity_id": _ENTITY},
        ("entity_id",),
        1,
        as_filter=True,
        as_test=True,
        any_case=True,
    ),
    "is_state": Lookup(
        "extensions/state.py StateExtension.is_state",
        {"entity_id": _ENTITY},
        ("entity_id", "state"),
        2,
        as_test=True,
        any_case=True,
    ),
    "is_state_attr": Lookup(
        "extensions/state.py StateExtension.is_state_attr",
        {"entity_id": _ENTITY},
        ("entity_id", "name", "value"),
        3,
        as_test=True,
        any_case=True,
    ),
    "state_attr": Lookup(
        "extensions/state.py StateExtension.state_attr",
        {"entity_id": _ENTITY},
        ("entity_id", "name"),
        2,
        as_filter=True,
        any_case=True,
    ),
    # states.py, the classes `StateExtension` registers.
    "state_attr_translated": Lookup(
        "states.py StateAttrTranslated.__call__",
        {"entity_id": _ENTITY},
        ("entity_id", "attribute"),
        2,
        as_filter=True,
        any_case=True,
    ),
    "state_translated": Lookup(
        "states.py StateTranslated.__call__",
        {"entity_id": _ENTITY},
        ("entity_id",),
        1,
        as_filter=True,
        any_case=True,
    ),
    "states": Lookup(
        "states.py AllStates.__call__",
        {"entity_id": _ENTITY},
        ("entity_id", "rounded", "with_unit"),
        1,
        as_filter=True,
        any_case=True,
    ),
    # extensions/entities.py, `EntityExtension`. `entity_name` falls back to
    # the state machine for an entity the registry does not have.
    "entity_name": Lookup(
        "extensions/entities.py EntityExtension.entity_name",
        {"entity_id": _ENTITY},
        ("entity_id",),
        1,
        keyword_only=("fallback",),
        as_filter=True,
        any_case=True,
    ),
    "is_hidden_entity": Lookup(
        "extensions/entities.py EntityExtension.is_hidden_entity",
        {"entity_id": _ENTITY},
        ("entity_id",),
        1,
        as_test=True,
    ),
    # extensions/devices.py, `DeviceExtension`. `device_attr` takes a value
    # with a dot in it the way `device_id` does, as an entity ID and then as
    # a device name, and one without a dot as a device ID: the first two
    # kinds are for the one, the last for the other.
    "device_attr": Lookup(
        "extensions/devices.py DeviceExtension.device_attr",
        {"device_or_entity_id": (Kind.ENTITY_ID, Kind.DEVICE_NAME, Kind.DEVICE_ID)},
        ("device_or_entity_id", "attr_name"),
        2,
        as_filter=True,
    ),
    "device_entities": Lookup(
        "extensions/devices.py DeviceExtension.device_entities",
        {"_device_id": (Kind.DEVICE_ID,)},
        ("_device_id",),
        1,
        as_filter=True,
        gives_entity_ids=True,
    ),
    "device_id": Lookup(
        "extensions/devices.py DeviceExtension.device_id",
        {"entity_id_or_device_name": (Kind.ENTITY_ID, Kind.DEVICE_NAME)},
        ("entity_id_or_device_name",),
        1,
        as_filter=True,
    ),
    "device_name": Lookup(
        "extensions/devices.py DeviceExtension.device_name",
        {"lookup_value": (Kind.DEVICE_ID, Kind.ENTITY_ID)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "is_device_attr": Lookup(
        "extensions/devices.py DeviceExtension.is_device_attr",
        {"device_or_entity_id": (Kind.ENTITY_ID, Kind.DEVICE_NAME, Kind.DEVICE_ID)},
        ("device_or_entity_id", "attr_name", "attr_value"),
        3,
        as_test=True,
    ),
    # extensions/areas.py, `AreaExtension`. `area_entities` and
    # `area_devices` take the value itself as the area ID whenever
    # `area_name` finds an area for it, and else what `area_id` makes of it.
    # So an entity or device ID in an area is taken as an area ID nobody
    # has, and one in none finds no area either: neither lists anything.
    "area_devices": Lookup(
        "extensions/areas.py AreaExtension.area_devices",
        {"area_id_or_name": _AREA_MEMBERS},
        ("area_id_or_name",),
        1,
        as_filter=True,
    ),
    "area_entities": Lookup(
        "extensions/areas.py AreaExtension.area_entities",
        {"area_id_or_name": _AREA_MEMBERS},
        ("area_id_or_name",),
        1,
        as_filter=True,
        gives_entity_ids=True,
    ),
    "area_id": Lookup(
        "extensions/areas.py AreaExtension.area_id",
        {"lookup_value": _AREA_LOOKUP},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "area_name": Lookup(
        "extensions/areas.py AreaExtension.area_name",
        {"lookup_value": (Kind.AREA_ID, Kind.ENTITY_ID, Kind.DEVICE_ID)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    # extensions/floors.py, `FloorExtension`. `floor_areas` and
    # `floor_entities` go by `_floor_id_or_name`, which is `area_entities`
    # over again: the value itself whenever `floor_name` finds a floor for
    # it, and else what `floor_id` makes of it.
    "floor_areas": Lookup(
        "extensions/floors.py FloorExtension.floor_areas",
        {"floor_id_or_name": _FLOOR_MEMBERS},
        ("floor_id_or_name",),
        1,
        as_filter=True,
    ),
    "floor_entities": Lookup(
        "extensions/floors.py FloorExtension.floor_entities",
        {"floor_id_or_name": _FLOOR_MEMBERS},
        ("floor_id_or_name",),
        1,
        as_filter=True,
        gives_entity_ids=True,
    ),
    "floor_id": Lookup(
        "extensions/floors.py FloorExtension.floor_id",
        {"lookup_value": _FLOOR_LOOKUP},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "floor_name": Lookup(
        "extensions/floors.py FloorExtension.floor_name",
        {"lookup_value": (Kind.FLOOR_ID, *_AREA_LOOKUP)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    # extensions/labels.py, `LabelExtension`. `labels()` with nothing lists
    # every label.
    "label_areas": Lookup(
        "extensions/labels.py LabelExtension.label_areas",
        {"label_id_or_name": _LABEL_ID_OR_NAME},
        ("label_id_or_name",),
        1,
        as_filter=True,
    ),
    "label_description": Lookup(
        "extensions/labels.py LabelExtension.label_description",
        {"lookup_value": (Kind.LABEL_ID,)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "label_devices": Lookup(
        "extensions/labels.py LabelExtension.label_devices",
        {"label_id_or_name": _LABEL_ID_OR_NAME},
        ("label_id_or_name",),
        1,
        as_filter=True,
    ),
    "label_entities": Lookup(
        "extensions/labels.py LabelExtension.label_entities",
        {"label_id_or_name": _LABEL_ID_OR_NAME},
        ("label_id_or_name",),
        1,
        as_filter=True,
        gives_entity_ids=True,
    ),
    "label_id": Lookup(
        "extensions/labels.py LabelExtension.label_id",
        {"lookup_value": (Kind.LABEL_NAME,)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "label_name": Lookup(
        "extensions/labels.py LabelExtension.label_name",
        {"lookup_value": (Kind.LABEL_ID,)},
        ("lookup_value",),
        1,
        as_filter=True,
    ),
    "labels": Lookup(
        "extensions/labels.py LabelExtension.labels",
        {"lookup_value": (Kind.ENTITY_ID, Kind.DEVICE_ID, Kind.AREA_ID)},
        ("lookup_value",),
        0,
        as_filter=True,
    ),
    # extensions/config_entries.py, `ConfigEntryExtension`.
    "config_entry_attr": Lookup(
        "extensions/config_entries.py ConfigEntryExtension.config_entry_attr",
        {"config_entry_id": (Kind.CONFIG_ENTRY_ID,)},
        ("config_entry_id", "attr_name"),
        2,
        as_filter=True,
    ),
    "config_entry_id": Lookup(
        "extensions/config_entries.py ConfigEntryExtension.config_entry_id",
        {"entity_id": _ENTITY},
        ("entity_id",),
        1,
        as_filter=True,
    ),
    "integration_entities": Lookup(
        "extensions/config_entries.py ConfigEntryExtension.integration_entities",
        {"entry_name": (Kind.CONFIG_ENTRY_TITLE, Kind.INTEGRATION)},
        ("entry_name",),
        1,
        as_filter=True,
        gives_entity_ids=True,
    ),
}


class Hands(StrEnum):
    """What a filter or function hands on of what it is handed."""

    # The value itself, as it was handed.
    VALUE = "the value"
    # A list of its items: maybe fewer, maybe in another order. Text goes in
    # as its characters, so a literal handed in comes out as nothing a
    # lookup finds.
    ITEMS = "its items"
    # A list of the values of a mapping.
    VALUES = "the values of a mapping"
    # One of its items.
    FIRST = "its first item"
    LAST = "its last item"
    ANY = "any one of its items"


# Every positional argument, for a function that takes them as `*args`.
_EVERY = "*args"


@dataclass(frozen=True, slots=True)
class HandingOn:
    """One of Jinja's or Home Assistant's filters and functions that hands a value on."""

    hands: Hands
    # Where it is defined, so the next person can check it.
    source: str
    # The parameters in order, the value in front of a filter first, and
    # those it hands on.
    parameters: tuple[str, ...] = ("value",)
    handed: tuple[str, ...] = ("value",)
    # Handed more than one value, it takes them as the items of one list:
    # `min('light.a', 'light.b')`.
    spread: bool = False
    as_filter: bool = True
    as_function: bool = False


_DEFAULT = HandingOn(
    Hands.VALUE,
    "jinja2/filters.py do_default",
    ("value", "default_value", "boolean"),
    ("value", "default_value"),
)
_BOTH_LISTS = ("value", "other")

# Every filter and function that takes a value and hands it on, whole or in
# part, read from Jinja 3.1 and `homeassistant/helpers/template/` of
# Home Assistant 2026.11. A value is followed through these, and through
# nothing else: what any other filter makes of a literal is not the literal
# as written. A test holds this table, `MAKES_SOMETHING_ELSE`,
# `TAKES_NO_VALUE` and `LOOKUPS` to every filter and function of a running
# Home Assistant.
HANDING_ON: dict[str, HandingOn] = {
    # Jinja's own filters.
    "batch": HandingOn(Hands.ITEMS, "jinja2/filters.py do_batch, in lists"),
    "d": _DEFAULT,
    "default": _DEFAULT,
    "first": HandingOn(Hands.FIRST, "jinja2/filters.py do_first"),
    "last": HandingOn(Hands.LAST, "jinja2/filters.py do_last"),
    "list": HandingOn(Hands.ITEMS, "jinja2/filters.py do_list"),
    # As functions, Home Assistant's: one list, or the values one by one.
    "max": HandingOn(
        Hands.ANY,
        "jinja2/filters.py do_max, extensions/math.py min_max_from_filter",
        handed=(_EVERY,),
        spread=True,
        as_function=True,
    ),
    "min": HandingOn(
        Hands.ANY,
        "jinja2/filters.py do_min, extensions/math.py min_max_from_filter",
        handed=(_EVERY,),
        spread=True,
        as_function=True,
    ),
    "reject": HandingOn(Hands.ITEMS, "jinja2/filters.py do_reject"),
    "rejectattr": HandingOn(Hands.ITEMS, "jinja2/filters.py do_rejectattr"),
    "reverse": HandingOn(Hands.ITEMS, "jinja2/filters.py do_reverse"),
    "select": HandingOn(Hands.ITEMS, "jinja2/filters.py do_select"),
    "selectattr": HandingOn(Hands.ITEMS, "jinja2/filters.py do_selectattr"),
    "slice": HandingOn(Hands.ITEMS, "jinja2/filters.py do_slice, in lists"),
    "sort": HandingOn(Hands.ITEMS, "jinja2/filters.py do_sort"),
    "unique": HandingOn(Hands.ITEMS, "jinja2/filters.py do_unique"),
    # Home Assistant's, extensions/functional.py. `combine` makes one
    # mapping of the keys and values of each it is handed.
    "combine": HandingOn(
        Hands.VALUE,
        "extensions/functional.py combine",
        handed=(_EVERY,),
        as_function=True,
    ),
    "iif": HandingOn(
        Hands.VALUE,
        "extensions/functional.py iif",
        ("value", "if_true", "if_false", "if_none"),
        ("if_true", "if_false", "if_none"),
        as_function=True,
    ),
    "is_defined": HandingOn(
        Hands.VALUE, "extensions/functional.py fail_when_undefined"
    ),
    "random": HandingOn(
        Hands.ANY, "extensions/functional.py random, in place of Jinja's"
    ),
    # extensions/collection.py. What `intersect` gives is in both lists;
    # what `difference` gives only in the first.
    "difference": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py difference",
        _BOTH_LISTS,
        as_function=True,
    ),
    "flatten": HandingOn(
        Hands.ITEMS, "extensions/collection.py flatten", as_function=True
    ),
    "intersect": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py intersect",
        _BOTH_LISTS,
        _BOTH_LISTS,
        as_function=True,
    ),
    "set": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py to_set",
        as_filter=False,
        as_function=True,
    ),
    "shuffle": HandingOn(
        Hands.ITEMS, "extensions/collection.py shuffle", as_function=True
    ),
    "symmetric_difference": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py symmetric_difference",
        _BOTH_LISTS,
        _BOTH_LISTS,
        as_function=True,
    ),
    "tuple": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py to_tuple",
        as_filter=False,
        as_function=True,
    ),
    "union": HandingOn(
        Hands.ITEMS,
        "extensions/collection.py union",
        _BOTH_LISTS,
        _BOTH_LISTS,
        as_function=True,
    ),
    # extensions/math.py: one list, or the values one by one.
    "statistical_mode": HandingOn(
        Hands.ANY,
        "extensions/math.py statistical_mode",
        handed=(_EVERY,),
        spread=True,
        as_function=True,
    ),
}

# The filters and functions that take a value and make something else of
# it: text, a number, a yes or no, pairs, a date. What comes out is not the
# literal as written, so nothing is found through them, not even where the
# literal would come out the same. `map` is here too: what it runs, where
# that is a lookup, is read as one all the same.
MAKES_SOMETHING_ELSE = frozenset(
    # Jinja's own filters, jinja2/filters.py.
    {"abs", "attr", "capitalize", "center", "count", "dictsort", "e", "escape"}
    | {"filesizeformat", "float", "forceescape", "format", "groupby", "indent"}
    | {"int", "items", "join", "length", "lower", "map", "pprint", "replace"}
    | {"round", "safe", "string", "striptags", "sum", "title", "tojson", "trim"}
    | {"truncate", "upper", "urlencode", "urlize", "wordcount", "wordwrap"}
    | {"xmlattr"}
    # Home Assistant's, homeassistant/helpers/template/extensions/.
    | {"base64_decode", "base64_encode", "md5", "sha1", "sha256", "sha512"}
    | {"as_datetime", "as_local", "as_timedelta", "as_timestamp", "strptime"}
    | {"relative_time", "time_since", "time_until", "timedelta", "today_at"}
    | {"timedelta_string", "timestamp_custom", "timestamp_local"}
    | {"timestamp_utc", "apply", "as_function", "contains", "merge_response"}
    | {"ord", "typeof", "zip", "issue", "acos", "add", "asin", "atan", "atan2"}
    | {"average", "bitwise_and", "bitwise_or", "bitwise_xor", "clamp", "cos"}
    | {"log", "median", "multiply", "remap", "sin", "sqrt", "tan", "wrap"}
    | {"regex_findall", "regex_findall_index", "regex_match", "regex_replace"}
    | {"regex_search", "from_hex", "from_json", "pack", "to_json", "unpack"}
    | {"ordinal", "slugify", "bool", "is_number", "version"}
)

# The functions that take no value to hand on: they make one of their own,
# or a container whose members are followed by keyword (`namespace`,
# `dict`).
TAKES_NO_VALUE = frozenset(
    {"areas", "cycler", "dict", "floors", "issues", "joiner", "lipsum"}
    | {"namespace", "now", "pi", "range", "tau", "utcnow"}
)

# Methods on a value that hand it on. `.get()` hands on a member, and its
# default. Every other method finds nothing: the string methods make other
# text, `.items()` pairs, and Home Assistant's sandbox refuses the ones that
# change a list or a mapping, like `.pop()`.
METHODS: dict[str, HandingOn] = {
    "keys": HandingOn(Hands.ITEMS, "dict.keys: a mapping's items are its keys"),
    "values": HandingOn(Hands.VALUES, "dict.values"),
}

# What a container made in the template holds by keyword.
_CONTAINER_FUNCTIONS = frozenset({"dict", "namespace"})
_DICT = "dict"
_ATTR = "attr"
_COPY = "copy"
_NAMESPACE = "namespace"
# What may be anything at all, for `_written_holder`.
_ANYTHING = "anything"
# What a container holds further than the reader follows: `_held_under`.
# Told apart by identity: as a list, it holds nothing.
_BEYOND_THE_LIMIT = nodes.List([])
# What makes one mapping of several, the later ones over the earlier.
_COMBINE = "combine"

# The name everything in Home Assistant's state machine hangs off.
_STATES = "states"
# What a macro calls to run the body of the call block it was called from.
_CALLER = "caller"
# Parameters a call block (`caller`) and `as_function` (`returns`) fill
# in themselves, so a default for one never runs from there.
_HANDED_OVER_BY_THE_CALLER = frozenset({_CALLER, "returns"})
# What gives the macros defined in it a scope of their own.
_SCOPES = (nodes.With, nodes.For, nodes.Macro, nodes.CallBlock, nodes.FilterBlock)

# Names Jinja gives a template while it runs, by where they are written:
# `caller` in a macro, `loop` in a recursive loop, `super` in a block. None
# of them is in the environment, and calling them there is fine.
_LOOP = "loop"
# What Jinja's `loop` has to call: they hand back what they are handed, or
# a boolean.
_LOOP_METHODS = frozenset({"changed", "cycle"})
_GIVEN_BY_JINJA = frozenset({_CALLER, _LOOP, "super"})
# And the names Jinja gives that are only read: the template itself, and
# what a macro is handed on top of its parameters. Not told apart by where
# they are written: that may miss a name, never report one that is there.
_READ_FROM_JINJA = frozenset({"kwargs", "self", "varargs"})

# Where a call is read from: the top of the template, the body of a macro by
# its name, the default of one of its parameters, or the body of the call
# blocks that call a macro by its name.
type _Context = tuple[str, ...]
_TOP: _Context = ("top",)
_DEFAULT_CONTEXT = "default"

# Whether a pair of a chain never holds, whatever runs: the left side, the
# operator as Jinja names it, and the right side. Where the chain stops.
type _NeverHolds = Callable[[nodes.Node, str, nodes.Node], bool]

# Home Assistant's filter that makes a macro a function that returns.
_AS_FUNCTION = "as_function"

# Tests that ask whether a name holds anything, or anything to call. A call
# of a name asked about like that is guarded, wherever the question is.
_GUARDING_TESTS = frozenset({"callable", "defined", "undefined"})

# The tests that hold one value against another: Jinja's own, and
# Home Assistant's `contains` (extensions/functional.py).
_EQUALITY_TESTS = frozenset({"==", "eq", "equalto", "!=", "ne"})
_MEMBERSHIP_TESTS = frozenset({"in"})
_COMPARING_TESTS = _EQUALITY_TESTS | _MEMBERSHIP_TESTS
_CONTAINS_TEST = "contains"
_COMPARING_OPERATORS = frozenset({"eq", "ne", "in", "notin"})

# What raises with text on one side and a number on the other, whatever the
# text holds. Jinja hands these to Python as they are: Home Assistant's
# sandbox intercepts none of them (`intercepted_binops` is empty). Not `*`,
# which repeats text a whole number of times, and not `%`, which formats
# it. `==` and `!=` never raise, they just never hold.
_ORDERING_OPERATORS = {"gt": ">", "gteq": ">=", "lt": "<", "lteq": "<="}
_ARITHMETIC_OPERATORS: dict[type[nodes.BinExpr], str] = {
    nodes.Add: "+",
    nodes.Sub: "-",
    nodes.Div: "/",
    nodes.FloorDiv: "//",
    nodes.Pow: "**",
}

# What holds a state equal to a value, or not, as written. Text is never
# equal to a number or a boolean, so `==` and `in` never hold with one, and
# `!=` and `not in` always do. Only `in` and `not in` look in a list.
_HOLDING_OPERATORS = {"eq": "==", "ne": "!=", "in": "in", "notin": "not in"}
_MEMBERSHIP_OPERATORS = frozenset({"in", "notin"})

# Filters that hand back the items in lists of their own, not one by one.
_GROUPING_FILTERS = frozenset({"batch", "slice"})
# `select` and `reject` run a test on each item, `map` a filter.
_SELECTING_FILTERS = frozenset({"reject", "select"})
_MAPPING_FILTER = "map"
_SELECTING_BY_ATTRIBUTE = frozenset({"rejectattr", "selectattr"})

# Filters that hand back a generator: they run nothing until what they hand
# back is gone through. `map('states')` written out as it is runs no
# `states` at all. Jinja's own (jinja2/filters.py).
_LAZY_FILTERS = frozenset(
    {"batch", "map", "reject", "rejectattr", "select", "selectattr", "slice", "unique"}
)
# Filters that go through what they are handed, and so run what a lazy
# filter in front of them holds back. Each held to a limited render of Home
# Assistant by a test. Not `count`, `length` or `last`: those raise on a
# generator before going through it.
_CONSUMING_FILTERS = frozenset(
    {
        "average",
        "first",
        "flatten",
        "join",
        "list",
        "max",
        "median",
        "min",
        "reverse",
        "shuffle",
        "sort",
        "statistical_mode",
        "sum",
        "urlencode",
    }
)
# Functions that go through what they are handed as their only argument,
# the same way. Each held to a limited render of Home Assistant by a test.
# With more than one, `max` and `min` compare their arguments instead.
_CONSUMING_FUNCTIONS = frozenset(
    {
        "average",
        "dict",
        "flatten",
        "max",
        "median",
        "min",
        "namespace",
        "set",
        "shuffle",
        "statistical_mode",
        "tuple",
    }
)

# Where on a state, or on anything else, an entity ID is kept.
_ENTITY_ID = "entity_id"
# The attributes that hold entity IDs: the members of a group
# (`ATTR_ENTITY_ID`, const.py), who is in a zone and what tracks it
# (`ZoneEntityStateAttribute`, components/zone/const.py), what tracks a
# person and which zones it is in (`PersonEntityStateAttribute`,
# components/person/const.py).
_ENTITY_ID_ATTRIBUTES = frozenset(
    {_ENTITY_ID, "device_trackers", "in_zones", "persons"}
)
# Those are lists, so `selectattr('attributes.persons', 'contains', ...)`
# asks whether one is in it. On `entity_id` itself it asks for a piece of
# text.
_MEMBERS = frozenset(f"attributes.{name}" for name in _ENTITY_ID_ATTRIBUTES)
_STATE_ATTR = "state_attr"

# The lookups that read one attribute of the entity they look up, and the
# parameter that names it (`StateExtension.state_attr`, `is_state_attr`,
# extensions/state.py; `StateAttrTranslated.__call__`, states.py).
_ATTRIBUTE_LOOKUPS = {
    "is_state_attr": "name",
    _STATE_ATTR: "name",
    "state_attr_translated": "attribute",
}
# The lookup that holds the state of an entity to one, or to any of a list
# (`StateExtension.is_state`): a tuple never matches, it only looks in a list.
_IS_STATE = "is_state"
_STATE_PARAMETER = "state"
# What a state object keeps its state and its attributes under.
_STATE = "state"
_ATTRIBUTES = "attributes"
# What a name may be found to stand for: the state of an entity as text, or
# its state object.
_STATE_TEXT = "state text"
_STATE_OBJECT = "state object"
# What reading the attributes as a mapping finds before any attribute: Jinja
# tries the method of that name first, so `.attributes.items` is the method,
# called or not. Subscripted, `['items']` is the attribute.
_MAPPING_METHODS = frozenset(name for name in dir(dict) if not name.startswith("_"))
# `default` hands on what it is handed, and `states()` never hands it the
# undefined value it would replace (`AllStates.__call__`, states.py).
_DEFAULTS = frozenset({"d", "default"})
_DEFAULT_PARAMETERS = ("default_value", "boolean")
# The tests that hold one value against another, as the operator they are.
_TESTS_AS_OPERATORS = {
    "==": "eq",
    "eq": "eq",
    "equalto": "eq",
    "!=": "ne",
    "ne": "ne",
    "in": "in",
}
_NEGATIVE_OPERATORS = frozenset({"ne", "notin"})
_BOOLEAN_TESTS = frozenset({"true", "false"})
_EQUALITY_OPERATORS = frozenset({"eq", "ne"})
_REJECT = "reject"

# What a template holds the trigger ID and the ID of a user against. The
# trigger the run is handed, and the user behind a context: Home Assistant
# fills one in for each state, each event and each run.
_TRIGGER = "trigger"
_ID = "id"
_USER_ID = "user_id"
_IS_STATE_ATTR = "is_state_attr"
# What a trigger hands over that is a state or an event, and so has a
# context of its own. The rest of it, like the data of an event or the
# attributes of a state, is whatever its maker put in there.
_CONTEXT_HOLDERS = frozenset({"event", "from_state", "to_state", "zone"})
# A person keeps the ID of the user it belongs to as an attribute, and
# nothing else promises that `user_id` means a user of Home Assistant.
_PERSON = "person"

# A loop over a mapping goes over its keys; these say otherwise.
_KEYS, _VALUES, _ITEMS = "keys", "values", "items"

# What a `do` can add to a list it was handed.
_APPENDING_METHODS = frozenset({"append"})
_EXTENDING_METHODS = frozenset({"extend"})

# What a test made of constants alone may hold, and so can be decided
# without running anything.
_CONSTANT_TEST_PARTS = (
    nodes.And,
    nodes.Compare,
    nodes.Const,
    nodes.Neg,
    nodes.Not,
    nodes.Operand,
    nodes.Or,
    nodes.Pos,
)

# The line breaks Jinja's lexer knows (`Lexer.tokeniter`). It turns each into
# `\n` before it lexes, so its text is not the template's when the template
# has `\r\n` or `\r`.
_LINE_BREAK = re.compile(r"(\r\n|\r|\n)")

# How many names deep a value is followed: `{% set b = a %}` is one. Far
# more than templates use. Each binding is followed once per use already;
# this is the backstop, and past it nothing is found.
_FOLLOWING_LIMIT = 32

# How many times one read may follow a name to what it stands for: so many
# per node of the template, and never fewer than the floor. Real templates
# follow less than one name per node; a template that uses each part of a
# value another way can make every way to it a new one, and those double
# with each `set`. Past the budget the template is given up on.
_FOLLOWS_PER_NODE = 4
_FOLLOWS_AT_LEAST = 1000
# In how many ways the branches a name is read in may say something else
# about the keys it was given with, each a follow of its own. Past that it is
# followed without what they say: ten `if`s in a row would be a thousand ways.
_WAYS_TOLD = 8
# How much of a test is read for what it says about a key, so a chain of a
# thousand `and` is not gone through a thousand times.
_TEST_PARTS_READ = 64
# How much the branches around a place may say before a test that does not
# hold adds nothing more. An `elif` runs where none of the tests before it
# hold: kept for each of a thousand, that is half a million things told.
_TOLD_AT_MOST = 64


# What gives a name a value nobody can tell from here, for the doubt it is.
_SET_BLOCK = "set block"
_UNPACKED = "unpacked"
_LOOPED_OVER = "loop"
_MACRO_ARGUMENT = "macro argument"
_CALL_BLOCK_ARGUMENT = "call block argument"
_IMPORTED = "imported"
# A name in a macro body the template gives a value elsewhere: the macro
# sees the names where it is called, whichever those are.
_SEEN_FROM_THE_CALL = "name where the macro is called"
# `states.light[room]`: which entity of the domain, only rendering tells.
_DOMAIN_WORKED_OUT = "states.<domain>[...]"
# A value followed further than `_FOLLOWING_LIMIT` names deep.
_TOO_DEEP = "too deep"


class _Read(Enum):
    """What the reader makes of a kind of node, or of a filter, test or function."""

    # Read for what it names. Where it does not hand a value on, like
    # `states(x ~ 'y')` for `~`, that value is a doubt all the same.
    FOLLOWED = "followed"
    # Gives back nothing that can name a thing, or holds no value at all.
    NAMES_NOTHING = "names nothing"
    # Not followed: what it holds or runs, reading cannot tell.
    DOUBT = "doubt"


# Every kind of node Jinja parses, by what the reader makes of it. One that
# is not here, like one a later Jinja adds, is a doubt wherever it is met.
# A test holds that every node Jinja has is here.
_NODES: dict[type[nodes.Node], _Read] = {
    # The statements the reader goes through, and the template itself.
    nodes.Template: _Read.FOLLOWED,
    nodes.Output: _Read.FOLLOWED,
    nodes.TemplateData: _Read.FOLLOWED,
    nodes.Assign: _Read.FOLLOWED,
    nodes.AssignBlock: _Read.FOLLOWED,
    nodes.If: _Read.FOLLOWED,
    nodes.For: _Read.FOLLOWED,
    nodes.Macro: _Read.FOLLOWED,
    nodes.CallBlock: _Read.FOLLOWED,
    nodes.FilterBlock: _Read.FOLLOWED,
    nodes.With: _Read.FOLLOWED,
    nodes.ExprStmt: _Read.FOLLOWED,
    nodes.Scope: _Read.FOLLOWED,
    nodes.ScopedEvalContextModifier: _Read.FOLLOWED,
    # The values the reader follows, and the parts they are made of.
    nodes.Name: _Read.FOLLOWED,
    nodes.NSRef: _Read.FOLLOWED,
    nodes.Const: _Read.FOLLOWED,
    nodes.List: _Read.FOLLOWED,
    nodes.Tuple: _Read.FOLLOWED,
    nodes.Dict: _Read.FOLLOWED,
    nodes.Pair: _Read.FOLLOWED,
    nodes.Keyword: _Read.FOLLOWED,
    nodes.CondExpr: _Read.FOLLOWED,
    nodes.And: _Read.FOLLOWED,
    nodes.Or: _Read.FOLLOWED,
    nodes.Add: _Read.FOLLOWED,
    nodes.Mul: _Read.FOLLOWED,
    nodes.Concat: _Read.FOLLOWED,
    nodes.Getattr: _Read.FOLLOWED,
    nodes.Getitem: _Read.FOLLOWED,
    nodes.Filter: _Read.FOLLOWED,
    nodes.Call: _Read.FOLLOWED,
    # A number, a boolean, or no value at all.
    nodes.Compare: _Read.NAMES_NOTHING,
    nodes.Operand: _Read.NAMES_NOTHING,
    nodes.Test: _Read.NAMES_NOTHING,
    nodes.Not: _Read.NAMES_NOTHING,
    nodes.Neg: _Read.NAMES_NOTHING,
    nodes.Pos: _Read.NAMES_NOTHING,
    nodes.Div: _Read.NAMES_NOTHING,
    nodes.FloorDiv: _Read.NAMES_NOTHING,
    nodes.Pow: _Read.NAMES_NOTHING,
    nodes.Slice: _Read.NAMES_NOTHING,
    nodes.Break: _Read.NAMES_NOTHING,
    nodes.Continue: _Read.NAMES_NOTHING,
    nodes.EvalContextModifier: _Read.NAMES_NOTHING,
    # A template this one runs, which is not read here.
    nodes.Include: _Read.DOUBT,
    nodes.Extends: _Read.DOUBT,
    nodes.Import: _Read.DOUBT,
    nodes.FromImport: _Read.DOUBT,
    # A body the reader does not go through.
    nodes.Block: _Read.DOUBT,
    nodes.OverlayScope: _Read.DOUBT,
    # Text made with `%`, and `-`, which takes sets apart.
    nodes.Mod: _Read.DOUBT,
    nodes.Sub: _Read.DOUBT,
    # What only an extension or Jinja's compiler makes, never the parser.
    nodes.MarkSafe: _Read.DOUBT,
    nodes.MarkSafeIfAutoescape: _Read.DOUBT,
    nodes.ContextReference: _Read.DOUBT,
    nodes.DerivedContextReference: _Read.DOUBT,
    nodes.EnvironmentAttribute: _Read.DOUBT,
    nodes.ExtensionAttribute: _Read.DOUBT,
    nodes.ImportedName: _Read.DOUBT,
    nodes.InternalName: _Read.DOUBT,
}

# The templates a template runs that are not read here. What they look up
# or write out, reading this one cannot tell.
_RUNS_UNREAD = frozenset(
    {
        nodes.Include.__name__,
        nodes.Extends.__name__,
        nodes.Import.__name__,
        nodes.FromImport.__name__,
    }
)

# The filters, tests and functions of Home Assistant and Jinja the reader
# does not follow (`LOOKUPS`, `HANDING_ON`), by one rule. One names nothing
# only when what it gives back cannot be text that names something: a
# number, a boolean, a datetime or a timedelta, or `None`. Anything that
# gives back text, a list, a set or a mapping is a doubt, and so is one
# that hands back its `default` when it fails: a default can be anything.
# Tests give a boolean by definition.
#
# A name in none of the tables, like a filter of a custom integration or
# one a later Home Assistant adds, is a doubt wherever it runs: it may look
# up anything it is handed. A test asks for a decision on every name Home
# Assistant has; one that only some versions have may be here all the same.
_FILTERS_NAMING_NOTHING = frozenset(
    {
        "abs",
        "as_local",
        "as_timedelta",
        "clamp",
        "contains",
        "count",
        "is_number",
        "length",
        "ord",
        "regex_match",
        "regex_search",
        "remap",
        "today_at",
        "wordcount",
        "wrap",
    }
)
_FILTERS_IN_DOUBT = frozenset(
    {
        # Text.
        "base64_decode",
        "base64_encode",
        "capitalize",
        "center",
        "e",
        "escape",
        "filesizeformat",
        "forceescape",
        "format",
        "indent",
        "join",
        "lower",
        "md5",
        "ordinal",
        "pprint",
        "regex_findall_index",
        "regex_replace",
        "relative_time",
        "replace",
        "safe",
        "sha1",
        "sha256",
        "sha512",
        "slugify",
        "string",
        "striptags",
        "time_since",
        "time_until",
        "timedelta_string",
        "title",
        "to_json",
        "tojson",
        "trim",
        "truncate",
        "typeof",
        "upper",
        "urlencode",
        "urlize",
        "version",
        "wordwrap",
        "xmlattr",
        # A list, a set, a mapping, bytes, or whatever it is handed or runs.
        "apply",
        "as_function",
        "attr",
        "bitwise_and",
        "bitwise_or",
        "bitwise_xor",
        "dictsort",
        "from_hex",
        "from_json",
        "groupby",
        "issue",
        "items",
        "map",
        "pack",
        "regex_findall",
        "sum",
        "unpack",
        # Its default when it fails.
        "acos",
        "add",
        "as_datetime",
        "as_timestamp",
        "asin",
        "atan",
        "atan2",
        "average",
        "bool",
        "cos",
        "float",
        "int",
        "log",
        "median",
        "multiply",
        "round",
        "sin",
        "sqrt",
        "tan",
        "timestamp_custom",
        "timestamp_local",
        "timestamp_utc",
    }
)
_TESTS_NAMING_NOTHING = frozenset(
    {
        "<",
        "<=",
        ">",
        ">=",
        "apply",
        "boolean",
        "callable",
        "contains",
        "datetime",
        "defined",
        "divisibleby",
        "escaped",
        "even",
        "false",
        "filter",
        "float",
        "ge",
        "greaterthan",
        "gt",
        "integer",
        "is_number",
        "iterable",
        "le",
        "lessthan",
        "list",
        "lower",
        "lt",
        "mapping",
        "match",
        "none",
        "number",
        "odd",
        "sameas",
        "search",
        "sequence",
        "set",
        "string",
        "string_like",
        "test",
        "timedelta",
        "true",
        "tuple",
        "undefined",
        "upper",
    }
)
_GLOBALS_NAMING_NOTHING = frozenset(
    {
        "as_local",
        "as_timedelta",
        "clamp",
        "e",
        "is_number",
        "now",
        "pi",
        "remap",
        "tau",
        "timedelta",
        "today_at",
        "utcnow",
        "wrap",
    }
)
_GLOBALS_IN_DOUBT = frozenset(
    {
        # Text.
        "lipsum",
        "md5",
        "relative_time",
        "sha1",
        "sha256",
        "sha512",
        "slugify",
        "time_since",
        "time_until",
        "timedelta_string",
        "typeof",
        "urlencode",
        "version",
        # A list, a set, a mapping, bytes, an object that hands out what
        # it was given, or whatever it is handed or runs.
        "apply",
        "areas",
        "as_function",
        "bitwise_and",
        "bitwise_or",
        "bitwise_xor",
        "cycler",
        "floors",
        "issue",
        "issues",
        "joiner",
        "merge_response",
        "pack",
        "range",
        "unpack",
        "zip",
        # Its default when it fails.
        "acos",
        "as_datetime",
        "as_timestamp",
        "asin",
        "atan",
        "atan2",
        "average",
        "bool",
        "cos",
        "float",
        "int",
        "log",
        "median",
        "sin",
        "sqrt",
        "strptime",
        "tan",
    }
)


# The methods of what a template holds: text, lists, mappings, sets and
# times. None looks anything up. A member called by any other name holds
# a function of its own, like `{'lookup': is_state}`.
_METHODS_OF_VALUES = frozenset(
    name
    for kind in (str, list, dict, set, tuple, datetime, date, timedelta)
    for name in dir(kind)
    if not name.startswith("_")
)

# What a mapping has itself. Jinja takes an attribute before an item, so
# `mapping.get` is the method, and `mapping.lower` is what the mapping holds
# under `lower`.
_METHODS_OF_MAPPINGS = frozenset(name for name in dir(dict) if not name.startswith("_"))

# The filters, tests and functions that run what they are handed, like
# `apply(is_state, 'on')`: what that looks up, reading cannot tell.
_RUNS_WHAT_IT_IS_HANDED = frozenset({"apply"})


def _may_look_up_anything(read: _Read | None, name: str) -> bool:
    """Return whether a filter, test or function may look up what nobody can tell.

    One the reader does not know, or one that runs what it is handed.
    """
    return read is None or name in _RUNS_WHAT_IT_IS_HANDED


def _filter_read(name: str) -> _Read | None:
    """Return what the reader makes of a filter, or `None` when it does not know it."""
    lookup, handing = LOOKUPS.get(name), HANDING_ON.get(name)
    if (lookup is not None and lookup.as_filter) or (
        handing is not None and handing.as_filter
    ):
        return _Read.FOLLOWED
    if name in _FILTERS_NAMING_NOTHING:
        return _Read.NAMES_NOTHING
    if name in _FILTERS_IN_DOUBT:
        return _Read.DOUBT
    return None


def _test_read(name: str) -> _Read | None:
    """Return what the reader makes of a test, or `None` when it does not know it."""
    if (
        (lookup := LOOKUPS.get(name)) is not None and lookup.as_test
    ) or name in _TESTS_AS_OPERATORS:
        return _Read.FOLLOWED
    if name in _TESTS_NAMING_NOTHING:
        return _Read.NAMES_NOTHING
    return None


def _global_read(name: str) -> _Read | None:
    """Return what the reader makes of a function, `None` for one it does not know."""
    lookup, handing = LOOKUPS.get(name), HANDING_ON.get(name)
    if (
        (lookup is not None and lookup.as_function)
        or (handing is not None and handing.as_function)
        or name in _CONTAINER_FUNCTIONS
    ):
        return _Read.FOLLOWED
    if name in _GLOBALS_NAMING_NOTHING:
        return _Read.NAMES_NOTHING
    if name in _GLOBALS_IN_DOUBT:
        return _Read.DOUBT
    return None


# A template that cannot be read is said once at debug, not on every look.
# Bounded, so a house full of broken templates cannot make it grow forever.
_SAY_ONCE_LIMIT = 1024
_said: set[int] = set()


@cache
def _environment() -> TemplateEnvironment:
    """Return Home Assistant's own template environment, for parsing.

    Without `hass`: parsing needs none, and so the reader stays a function
    of the template alone. The same tags as a running Home Assistant, so a
    tag it adds later is parsed the same way here.
    """
    return TemplateEnvironment(None)


class _CouldNotRead(Exception):  # noqa: N818 - it says what happened
    """A template that cannot be read, and why."""

    def __init__(self, unread: Unread, detail: str) -> None:
        """Remember why, and what went wrong exactly."""
        super().__init__(detail)
        self.unread = unread


class _LineMap:  # pylint: disable=too-few-public-methods
    """Turn an offset in the lexer's text into one in the template.

    The lexer turns every line break into a plain newline and drops one
    final newline before it lexes (`Lexer.tokeniter`). So tokens are found
    back in that text, and mapped back to the template line by line.
    """

    def __init__(self, template: str, *, keep_trailing_newline: bool) -> None:
        """Split the template into lines and remember where each one starts."""
        pieces = _LINE_BREAK.split(template)
        lines = pieces[::2]
        breaks = pieces[1::2]
        if not keep_trailing_newline and lines[-1] == "":
            del lines[-1]

        self.lexed = "\n".join(lines)
        self._lexed_starts: list[int] = []
        self._template_starts: list[int] = []

        lexed_at = template_at = 0
        for number, line in enumerate(lines):
            self._lexed_starts.append(lexed_at)
            self._template_starts.append(template_at)
            lexed_at += len(line) + 1
            line_break = breaks[number] if number < len(breaks) else ""
            template_at += len(line) + len(line_break)

    def __call__(self, offset: int) -> int:
        """Return where an offset in the lexer's text is in the template."""
        line = bisect.bisect_right(self._lexed_starts, offset) - 1
        return self._template_starts[line] + offset - self._lexed_starts[line]


class _SpanParser(Parser):
    """Jinja's parser, noting which string tokens each string literal took.

    `parse_primary` is the one place in Jinja's parser that turns string
    tokens into a constant, joining the ones side by side into one. This
    notes the token it starts at and the one it stops at, and changes
    nothing it does. It leans on no private part of Jinja; the tests say
    the day that stops being enough.
    """

    def __init__(
        self,
        environment: TemplateEnvironment,
        stream: TokenStream,
        position_of: dict[int, int],
    ) -> None:
        """Parse from a stream of our own instead of lexing a source."""
        # Lexing an empty template costs nothing; the stream is replaced.
        super().__init__(environment, "")
        self.stream = stream
        self._position_of = position_of
        # Per constant: the constant, and the positions of the tokens it took.
        self.taken: list[tuple[nodes.Const, range]] = []

    def parse_primary(self, *args: Any, **kwargs: Any) -> nodes.Expr:
        """Parse a name or literal, and note the tokens a string took."""
        first = self.stream.current
        if first.type != "string":
            return super().parse_primary(*args, **kwargs)

        node = super().parse_primary(*args, **kwargs)
        start = self._position_of[id(first)]
        after = self._position_of.get(id(self.stream.current), len(self._position_of))
        if isinstance(node, nodes.Const):
            self.taken.append((node, range(start, after)))
        return node


def _parse(
    template: str,
) -> tuple[nodes.Template, dict[int, Span], dict[int, tuple[int, str]]]:
    """Parse a template, and place every string literal in it.

    Returns the tree, the span of each string constant by the constant's
    `id`, and the text of each `raw` block as `_raw_texts` places it.
    Raises `_CouldNotRead` for anything that cannot be read, including
    spans that do not add up.
    """
    environment = _environment()
    if environment.preprocess(template) != template:
        msg = "an extension rewrites the template before it is parsed"
        raise _CouldNotRead(Unread.REWRITTEN, msg)

    line_map = _LineMap(
        template, keep_trailing_newline=environment.keep_trailing_newline
    )
    raw_tokens = list(environment.lex(template))
    starts = _token_starts(line_map.lexed, raw_tokens)

    stream, position_of, raw_number_of = _stream_for_the_parser(environment, raw_tokens)
    parser = _SpanParser(environment, stream, position_of)
    tree = parser.parse()

    spans, claims = _placed(parser.taken, raw_number_of, raw_tokens, starts, line_map)
    _check_spans(tree, spans, raw_tokens, claims)
    raw_texts = _raw_texts(template, tree, raw_tokens, starts, line_map)
    return tree, spans, raw_texts


def _raw_texts(
    template: str,
    tree: nodes.Template,
    raw_tokens: list[tuple[int, str, str]],
    starts: list[int],
    line_map: _LineMap,
) -> dict[int, tuple[int, str]]:
    """Return the text of each `raw` block, by the `id` of its text node.

    With where it starts in the template, and as the template holds it:
    `template[start:start + len(text)]`. Jinja turns a raw block into the
    same plain text as text outside any expression, so only the tokens say
    which is which. The parser makes one text node of each data token that
    holds something, in order, so the two are matched up in order. Should
    that ever stop being true, the template is not read.
    """
    data = [
        number
        for number, (_line, kind, value) in enumerate(raw_tokens)
        if kind == "data" and value
    ]
    in_raw = {
        number
        for number in data
        if number > 0 and raw_tokens[number - 1][1] == "raw_begin"
    }
    if not in_raw:
        return {}

    texts = [
        node for node in _in_source_order(tree) if isinstance(node, nodes.TemplateData)
    ]
    if [node.data for node in texts] != [raw_tokens[number][2] for number in data]:
        msg = "the text of the template does not add up to its data tokens"
        raise _CouldNotRead(Unread.SPANS, msg)

    found: dict[int, tuple[int, str]] = {}
    for node, number in zip(texts, data, strict=True):
        if number not in in_raw:
            continue
        start = line_map(starts[number])
        end = line_map(starts[number] + len(raw_tokens[number][2]))
        found[id(node)] = (start, template[start:end])
    return found


def _placed(
    taken: list[tuple[nodes.Const, range]],
    raw_number_of: list[int],
    raw_tokens: list[tuple[int, str, str]],
    starts: list[int],
    line_map: _LineMap,
) -> tuple[dict[int, Span], defaultdict[int, int]]:
    """Return where each string constant sits, and how often each token is taken.

    The span of each constant by its `id`, and for each raw string token
    the number of constants that took it: one, when all is well.
    """
    spans: dict[int, Span] = {}
    claims: defaultdict[int, int] = defaultdict(int)
    for constant, positions in taken:
        string_numbers = [
            number
            for number in (raw_number_of[position] for position in positions)
            if raw_tokens[number][1] == "string"
        ]
        for number in string_numbers:
            claims[number] += 1

        # From the first quote of the first literal to the last quote of
        # the last one: Jinja folds literals side by side into one constant.
        first, last = string_numbers[0], string_numbers[-1]
        spans[id(constant)] = Span(
            line_map(starts[first]),
            line_map(starts[last] + len(raw_tokens[last][2])),
            folded=len(string_numbers) > 1,
        )

    return spans, claims


def _stream_for_the_parser(
    environment: TemplateEnvironment, raw_tokens: list[tuple[int, str, str]]
) -> tuple[TokenStream, dict[int, int], list[int]]:
    """Return the tokens the parser reads, and which raw token each came from.

    The stream, the position of each of its tokens by the token's `id`, and
    for each position the number of the raw token behind it.
    """
    # Wrap the raw tokens the way the lexer does for the parser, and remember
    # which raw token each wrapped one came from. `wrap` reads one raw token
    # and hands back at most one, right away, so the last raw token handed
    # in is the one a wrapped token came from.
    handed_in = [-1]

    def _feed() -> Iterator[tuple[int, str, str]]:
        for number, token in enumerate(raw_tokens):
            handed_in[0] = number
            yield token

    wrapped = []
    raw_number_of: list[int] = []
    try:
        for token in environment.lexer.wrap(_feed()):
            wrapped.append(token)
            raw_number_of.append(handed_in[0])
    except ValueError as error:
        # `wrap` turns an integer token into a number with `int()`, which
        # refuses one of more than 4300 digits. Home Assistant cannot
        # compile that template either.
        raise _CouldNotRead(Unread.SYNTAX, str(error)) from error
    position_of = {id(token): position for position, token in enumerate(wrapped)}

    # What `Environment._tokenize` does after lexing, without calling it.
    stream = TokenStream(iter(wrapped), None, None)
    for extension in environment.iter_extensions():
        filtered = extension.filter_stream(stream)
        stream = (
            filtered
            if isinstance(filtered, TokenStream)
            else TokenStream(filtered, None, None)
        )

    return stream, position_of, raw_number_of


def _token_starts(lexed: str, raw_tokens: list[tuple[int, str, str]]) -> list[int]:
    """Return where each raw token starts in the lexer's text.

    The lexer hands back no offsets. Its tokens follow each other without a
    gap, except for whitespace it drops in front of `{{-`, `{%-` and `{#-`.
    So each one is found back over whitespace only.
    """
    starts: list[int] = []
    offset = 0
    for _line, _kind, value in raw_tokens:
        while (
            not lexed.startswith(value, offset)
            and offset < len(lexed)
            and lexed[offset].isspace()
        ):
            offset += 1
        if not lexed.startswith(value, offset):
            msg = f"token {value!r} not found back at {offset}"
            raise _CouldNotRead(Unread.SPANS, msg)

        starts.append(offset)
        offset += len(value)
    return starts


def _check_spans(
    tree: nodes.Template,
    spans: dict[int, Span],
    raw_tokens: list[tuple[int, str, str]],
    claims: Mapping[int, int],
) -> None:
    """Raise when a string literal has no span, or a string token two owners."""
    for node in every_node(tree):
        if (
            isinstance(node, nodes.Const)
            and isinstance(node.value, str)
            and id(node) not in spans
        ):
            msg = f"the literal {node.value!r} on line {node.lineno} has no span"
            raise _CouldNotRead(Unread.SPANS, msg)

    for number, (_line, kind, value) in enumerate(raw_tokens):
        if kind == "string" and claims.get(number, 0) != 1:
            msg = f"the string {value!r} is taken {claims.get(number, 0)} times"
            raise _CouldNotRead(Unread.SPANS, msg)


def _in_source_order(tree: nodes.Node) -> Iterator[nodes.Node]:
    """Yield every node of a tree in the order it is written, without recursion.

    Jinja keeps the fields of a node in the order they are written, so a
    walk that goes down each field in turn goes through the source in order.
    """
    stack = [tree]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(list(node.iter_child_nodes())))


def every_node(tree: nodes.Node) -> Iterator[nodes.Node]:
    """Yield every node of a tree, without recursion.

    `Node.find_all` recurses, and a chain of 2000 `or` is 2000 levels deep.
    """
    stack = [tree]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(node.iter_child_nodes())


class _Pick(Enum):
    """Which item of a list or a mapping is used."""

    FIRST = "first"
    LAST = "last"
    # Any one of them: `random`, a loop, a list in another order. The items
    # of a mapping are its keys.
    ANY = "any"
    # Any one value of a mapping: `.values()`, a loop over them.
    VALUE = "value"


@dataclass(frozen=True, slots=True)
class _Key:
    """The member at one key: `x.kitchen`, `x['kitchen']`, `x[0]`.

    `None` for a key nobody can tell from here, `x[room]`: any member. But
    those at the keys in `besides`, which an `if` around it rules out.
    """

    key: str | int | None
    besides: frozenset[str | int] = frozenset()
    # A name an `if` holds to this key, not a key written there. What a
    # mapping has under a key worked out when it renders may be at it too.
    told: bool = False


type _Step = _Pick | _Key


@dataclass(frozen=True, slots=True)
class _Use:  # pylint: disable=too-many-instance-attributes
    """How a value is used where the reader meets it."""

    kinds: tuple[Kind, ...]
    how: How
    lookup: str
    any_case: bool = False
    # Takes a list of them too: `expand`, a comparison with `in`, a macro.
    many: bool = False
    # Takes the whole of a mapping, its values too, not only the keys a loop
    # over it would see: what is written out, or handed on.
    whole: bool = False
    # Where only a part of the value is used: the steps that take it, in
    # turn. `lamps.kitchen | first` uses the first item of the member
    # `kitchen` of `lamps`.
    path: tuple[_Step, ...] = ()
    # Looked up to pair it with an attribute or a state: then what is found
    # is gathered for that pair, not noted as an entity found.
    paired: bool = False
    # Held against the user of a person that is a name, see `Finding`.
    person: Finding | None = None


@dataclass(frozen=True, slots=True)
class _Half:
    """The attribute or the states a pair is made with, while its entity is followed."""

    attribute: bool
    # Each as written, and the span of its literal.
    values: tuple[tuple[str, Span | None], ...]
    negative: bool = False
    probed: bool = False

    @classmethod
    def of_attribute(
        cls, attribute: tuple[str, Span | None], *, probed: bool = False
    ) -> _Half:
        """Return the half of a pair that is one attribute."""
        return cls(attribute=True, values=(attribute,), probed=probed)

    @classmethod
    def of_states(
        cls, states: tuple[tuple[str, Span | None], ...], *, negative: bool
    ) -> _Half:
        """Return the half of a pair that is the states held against an entity."""
        return cls(attribute=False, values=states, negative=negative)


@dataclass(frozen=True, slots=True, eq=False)
class _StateSource:
    """The entity whose state, or state object, an expression is, and how it is looked up.

    A node to follow to it, or an entity ID spelled out after `states.`.
    """

    entity: nodes.Node | str
    env: _Env | None
    use: _Use


def _with_step(use: _Use, step: _Step) -> _Use:
    """Return a use of the part of a value one step in."""
    return replace(use, path=(step, *use.path))


# A name the template gives a value: the expression, the bindings in force
# where it was given, and whether the name stands for the value itself, for
# each item of it (`item`), or for each value of a mapping (`value`).
# Records are told apart by identity, not by value: Jinja nodes compare by
# value, and the same literal written in two places is two references.
@dataclass(frozen=True, slots=True, eq=False)
class _Bound:
    node: nodes.Node
    env: _Env | None
    each: str | None = None
    # The name of the key, for the value of `for key, value in x.items()`.
    key: _Env | None = None


# What an `if` says about a name used as a key, in the branch it runs:
# `key == 'area_id'` holds it to that one, the `else` to any but that one.
# The name by its record, so the same name given another value is another
# one, or by its text when the template gives it no value.
@dataclass(frozen=True, slots=True)
class _Told:
    name: _Env | str
    keys: frozenset[str | int]
    # It is one of `keys`, or it is none of them.
    one_of: bool


# What a branch holds a variable of the configuration to: `source == 'a'`
# runs only where `source` is one of these. Only text: a number in a
# variable is text Home Assistant turns into one, and which is not told
# here. A branch is never held to what a variable is not: undefined is
# not `'a'` either, so `!=` may hold where a variable is not given yet.
type _Guard = tuple[str, frozenset[str]]


# The names in force at one point of a template, newest first. Never
# changed, only added to, so what was in force where a name was given
# stays as it was. A namespace attribute set with `{% set ns.x = %}` is
# kept as `ns.x`: no Jinja name holds a dot.
@dataclass(frozen=True, slots=True, eq=False)
class _Env:  # pylint: disable=too-many-instance-attributes
    name: str
    bound: tuple[_Bound, ...]
    parent: _Env | None
    # Given under an `if` that may not run: the name may also hold no value
    # of the template's here, and be the renderer's or Home Assistant's.
    open: bool = False
    # Also holds a value nobody can tell from here, and what gives it:
    # like a macro argument worked out where the macro is called.
    unknown: str | None = None
    # What the `if` this record opens a branch of says (`_Reader._branch`).
    told_here: tuple[_Told, ...] = ()
    # And that of every branch around it.
    told: tuple[_Told, ...] = field(init=False)
    # What that `if` holds the variables of the configuration to, and every
    # branch around it.
    guards_here: tuple[_Guard, ...] = ()
    guards: tuple[_Guard, ...] = field(init=False)

    def __post_init__(self) -> None:
        """Take over what the branches around this record say."""
        around = self.parent.told if self.parent is not None else ()
        told = (*around, *self.told_here) if self.told_here else around
        object.__setattr__(self, "told", told)

        around_guards = self.parent.guards if self.parent is not None else ()
        guards = (
            (*around_guards, *self.guards_here) if self.guards_here else around_guards
        )
        object.__setattr__(self, "guards", guards)


# The name of a record that opens a branch. It names nothing, so no name the
# template uses ever finds it.
_BRANCH = ""


# Where a lookup like `trigger.to_state.context.user_id` starts: the name it
# starts at, the names in force there, and the keys it goes through in turn.
# A key worked out when it renders is `None`.
type _Root = tuple[str, _Env | None, tuple[str | None, ...]]


def _live_branches(
    node: nodes.If,
) -> tuple[list[nodes.Node], list[list[nodes.Node]]]:
    """Return the tests an `if` runs, and the branches it may take.

    A branch a constant test never takes is left out, and so is everything
    after one it takes every time.
    """
    tests: list[nodes.Node] = []
    branches: list[list[nodes.Node]] = []
    for test, body in [
        (node.test, node.body),
        *((elif_.test, elif_.body) for elif_ in node.elif_),
    ]:
        truth = _constant_truth(test)
        if truth is None:
            tests.append(test)
            branches.append(body)
            continue
        if truth:
            branches.append(body)
            break
    else:
        branches.append(node.else_)
    return tests, branches


def _bound_to(name: str, env: _Env | None) -> tuple[_Bound, ...] | None:
    """Return what a name stands for where it is used, or `None` if unbound."""
    record = _in_force(name, env)
    return record.bound if record is not None else None


def _in_force(name: str, env: _Env | None) -> _Env | None:
    """Return the newest record of a name where it is used, or `None` if unbound."""
    while env is not None:
        if env.name == name:
            return env
        env = env.parent
    return None


def _constant_truth(node: nodes.Node) -> bool | None:
    """Return whether a test holds whatever runs, or `None` when nobody can tell.

    Made of constants alone: `true`, `0`, `-1`, `not`, `and`, `or` and comparisons
    of constants, nothing that runs a filter or a function to find out. Or
    an `and` or `or` decided by a left side that is one constant: `false
    and ...` never holds, `true or ...` always does, and the right side
    never runs. Decided by the right side, the left still runs and has to
    be read, so that is not decided here.
    """
    if all(isinstance(part, _CONSTANT_TEST_PARTS) for part in every_node(node)):
        try:
            return bool(node.as_const())  # type: ignore[attr-defined]
        except nodes.Impossible:
            return None

    if isinstance(node, (nodes.And, nodes.Or)):
        # `and` is decided by a side that does not hold, `or` by one that does.
        deciding = isinstance(node, nodes.Or)
        if _one_constant(node.left) is deciding:
            return deciding
    return None


def _one_constant(node: nodes.Node) -> bool | None:
    """Return whether one constant holds, `not` in front of it or not, or `None`.

    Only that, so asking costs the same for any side: asked of every `and`
    and `or` of a long chain, more would go through the chain again and
    again.
    """
    if isinstance(node, nodes.Not):
        truth = _one_constant(node.node) if isinstance(node.node, nodes.Const) else None
        return None if truth is None else not truth
    if isinstance(node, nodes.Const):
        return bool(node.value)
    return None


def _told_by(
    test: nodes.Node, *, holds: bool
) -> Iterator[tuple[str, frozenset[str | int], bool]]:
    """Yield what a test says about the names it holds against constants.

    The name, the constants, and whether it is one of them or none of them.
    For where the test holds, or where it does not: `a and b` says both of
    its sides where it holds, `a or b` denies both where it does not. The
    other way around either side may be the one, so that says nothing.

    No more than `_TEST_PARTS_READ` of it, the nearest first. Less said only
    leaves more keys a name may hold.
    """
    stack = [(test, holds)]
    for _ in range(_TEST_PARTS_READ):
        if not stack:
            return
        node, holds = stack.pop()
        if isinstance(node, nodes.Not):
            stack.append((node.node, not holds))
        elif isinstance(node, (nodes.And, nodes.Or)):
            if holds is isinstance(node, nodes.And):
                stack.extend([(node.left, holds), (node.right, holds)])
        elif (compared := _name_compared(node)) is not None:
            name, keys, one_of = compared
            yield name, keys, one_of is holds


def _name_compared(
    node: nodes.Node,
) -> tuple[str, frozenset[str | int], bool] | None:
    """Return the name one comparison holds against constants, and those.

    `key == 'area_id'`, `'area_id' != key`, `key in ['area_id', 'areas']`.
    With whether the comparison holds when the name is one of them. `None`
    for anything else.
    """
    if not isinstance(node, nodes.Compare) or len(node.ops) != 1:
        return None

    [operand] = node.ops
    left, right = node.expr, operand.expr
    if operand.op in _EQUALITY_OPERATORS:
        if isinstance(right, nodes.Name):
            left, right = right, left
        constants = [right]
    elif operand.op in _MEMBERSHIP_OPERATORS and isinstance(
        right, (nodes.List, nodes.Tuple)
    ):
        constants = right.items
    else:
        return None

    keys = [_literal_key(constant) for constant in constants]
    if not isinstance(left, nodes.Name) or None in keys:
        return None
    return left.name, frozenset(keys), operand.op not in _NEGATIVE_OPERATORS


def _guards(
    said: list[tuple[str, frozenset[str | int], bool]],
    env: _Env | None,
    given_late: Collection[str],
) -> tuple[_Guard, ...]:
    """Return what a test that holds holds the variables of the configuration to.

    `said` is what `_told_by` says about the test where it holds. A name in
    `given_late` may hold a value of the template's, whatever is in force.
    """
    guards: list[_Guard] = []
    for name, keys, one_of in said:
        texts = frozenset(key for key in keys if isinstance(key, str))
        if not one_of or len(texts) != len(keys) or name in given_late:
            continue
        if (variable := _variable_named(name, env)) is not None:
            guards.append((variable, texts))
    return tuple(guards)


def _guards_at(env: _Env | None) -> frozenset[_Guard]:
    """Return what the branches around a place hold the variables to."""
    return frozenset(env.guards) if env is not None else frozenset()


def _variable_named(name: str, env: _Env | None) -> str | None:
    """Return the variable of the configuration a name is, or `None`.

    The name itself, when the template gives it no value. Or the one it was
    set from, once and for all: `{% set source = position_source %}`.
    """
    record = _in_force(name, env)
    if record is None:
        return name
    if record.open or record.unknown is not None or len(record.bound) != 1:
        return None

    [bound] = record.bound
    if (
        bound.each is None
        and isinstance(bound.node, nodes.Name)
        and _in_force(bound.node.name, bound.env) is None
    ):
        return bound.node.name
    return None


def _keys_told(
    name: _Env | str, told: tuple[_Told, ...]
) -> tuple[frozenset[str | int] | None, frozenset[str | int]]:
    """Return the keys a name may hold, and those it does not.

    `None` for the first when nothing says which ones it may hold.
    """
    only: frozenset[str | int] | None = None
    besides: frozenset[str | int] = frozenset()
    for each in told:
        if each.name != name:
            continue
        if each.one_of:
            only = each.keys if only is None else only & each.keys
        else:
            besides |= each.keys
    return (None if only is None else only - besides), besides


def _steps_at(
    name: _Env | str, told: tuple[_Told, ...], any_member: _Step
) -> list[_Step]:
    """Return the steps that take the member at a key that is a name.

    One for each key the branches around it leave. `any_member` when they
    say nothing about the name.
    """
    only, besides = _keys_told(name, told)
    if only is not None:
        return [_Key(key, told=True) for key in sorted(only, key=str)]
    return [_Key(None, besides)] if besides else [any_member]


def _key_name(node: nodes.Node) -> str | None:
    """Return the name a member is looked up by: `x[key]`, `x.get(key)`."""
    if isinstance(node, nodes.Getitem):
        key = node.arg
    elif (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Getattr)
        and node.node.attr == "get"
        and node.args
    ):
        key = node.args[0]
    else:
        return None
    return key.name if isinstance(key, nodes.Name) else None


def _key_of_items(node: nodes.Node) -> str | None:
    """Return the name of the key in `for key, value in x.items()`."""
    if (
        isinstance(node, nodes.For)
        and isinstance(node.target, nodes.Tuple)
        and isinstance(node.target.items[0], nodes.Name)
    ):
        return node.target.items[0].name
    return None


def _names_used_as_keys(tree: nodes.Template) -> set[str]:
    """Return the names a template looks a member up by, anywhere."""
    names = (_key_name(node) or _key_of_items(node) for node in every_node(tree))
    return {name for name in names if name is not None}


# Tests that ask whether there is a value at all, and tests that ask what
# kind of value it is. Neither goes by the value itself, and an attribute
# that is not there (`state_attr` hands back `None`) only makes them false.
# The kind tests are all false for `None`, so passing one means there is a
# value. Issue #3229.
_PRESENCE_TESTS = frozenset({"none", "defined", "undefined"})
_KIND_TESTS = frozenset(
    {"boolean", "float", "integer", "mapping", "number", "sequence", "string"}
)
# What still tells when a missing attribute reads as undefined, not `none`.
# Undefined is empty and can be indexed, so it passes as a sequence.
_DEFINED_TESTS = frozenset({"defined", "undefined"})
_KIND_TESTS_UNDEFINED_FAILS = _KIND_TESTS - {"sequence"}


def _is_none(node: nodes.Node) -> bool:
    """Return whether a node is the literal `none`."""
    return isinstance(node, nodes.Const) and node.value is None


def _asked_about(node: nodes.Node, *, undefined_too: bool) -> nodes.Node | None:
    """Return what a test or a comparison only asks whether it holds a value.

    `x is none`, `x is defined`, `x is number`, `x == none`, `x != none`
    and `x in [none, ...]`, with `not` in front of any of them too. Where
    what is missing reads as undefined (`undefined_too`), asking about
    `none` tells nothing: only `defined` and the kind tests do.
    """
    if isinstance(node, nodes.Test):
        presence = _DEFINED_TESTS if undefined_too else _PRESENCE_TESTS
        kinds = _KIND_TESTS_UNDEFINED_FAILS if undefined_too else _KIND_TESTS
        asks = node.name in presence or node.name in kinds
        return node.node if asks and not node.args and not node.kwargs else None

    if undefined_too or not isinstance(node, nodes.Compare) or len(node.ops) != 1:
        return None

    operand = node.ops[0]
    if operand.op in _EQUALITY_OPERATORS:
        if _is_none(operand.expr):
            return node.expr
        if _is_none(node.expr):
            return operand.expr
    if (
        operand.op in ("in", "notin")
        and isinstance(operand.expr, (nodes.List, nodes.Tuple))
        and all(isinstance(item, nodes.Const) for item in operand.expr.items)
        and any(_is_none(item) for item in operand.expr.items)
    ):
        return node.expr
    return None


def _holding_a_value(test: nodes.Node, *, undefined_too: bool) -> frozenset[str]:
    """Return the names that hold a value wherever this test holds.

    `x`, `x is not none`, `x != none` and `x is number`, alone or joined
    with `and`. Where what is missing reads as undefined (`undefined_too`),
    `x is defined` and `x is not undefined` in place of the ones on `none`.
    """
    if isinstance(test, nodes.And):
        return _holding_a_value(
            test.left, undefined_too=undefined_too
        ) | _holding_a_value(test.right, undefined_too=undefined_too)
    if isinstance(test, nodes.Name):
        return frozenset({test.name})

    subject = _said_to_hold_a_value(test, undefined_too=undefined_too)
    if isinstance(subject, nodes.Name):
        return frozenset({subject.name})
    return frozenset()


def _said_to_hold_a_value(
    test: nodes.Node, *, undefined_too: bool
) -> nodes.Node | None:
    """Return what one test, not joined with others, says holds a value."""
    if isinstance(test, nodes.Not) and isinstance(test.node, nodes.Test):
        absent = "undefined" if undefined_too else "none"
        holds = test.node.name == absent and not test.node.args
        return test.node.node if holds else None

    if isinstance(test, nodes.Test):
        holds = (
            test.name in _KIND_TESTS_UNDEFINED_FAILS or test.name == "defined"
            if undefined_too
            else test.name in _KIND_TESTS
        )
        return test.node if holds and not test.args else None

    if (
        not undefined_too
        and isinstance(test, nodes.Compare)
        and len(test.ops) == 1
        and test.ops[0].op == "ne"
    ):
        if _is_none(test.ops[0].expr):
            return test.expr
        if _is_none(test.expr):
            return test.ops[0].expr
    return None


def _given_once(tree: nodes.Template) -> dict[str, nodes.Node]:
    """Return what a `set` gives each name the template gives nothing else.

    A name given more than once may hold something else where it is used.
    """
    given: dict[str, nodes.Node] = {}
    bindings: Counter[str] = Counter()
    for node in every_node(tree):
        if isinstance(node, nodes.Assign) and isinstance(node.target, nodes.Name):
            given[node.target.name] = node.node
        bindings.update(_names_bound(node))
    return {name: value for name, value in given.items() if bindings[name] == 1}


def _names_bound(node: nodes.Node) -> list[str]:
    """Return the names one node gives a value: a `set`, a loop, a macro, an import."""
    if isinstance(node, nodes.Name):
        return [node.name] if node.ctx in ("store", "param") else []
    if isinstance(node, nodes.Macro):
        return [node.name]
    if isinstance(node, nodes.Import):
        return [node.target]
    if isinstance(node, nodes.FromImport):
        return [name if isinstance(name, str) else name[1] for name in node.names]
    return []


class _Probes:  # pylint: disable=too-few-public-methods
    """Find what a template only asks whether it holds a value.

    That is how a template finds out whether an entity has an attribute
    only some entities have: `state_attr(lamp, 'off_brightness') is not
    none`. Such a read works fine on an entity without it, so a reader of
    attributes is told it is a probe. Also when the template `set`s a name
    to the read, and the name is only asked about, or only used where a
    test says it holds a value: `{{ saved | int if saved is number }}`.

    With `undefined_too`, for a read that gives undefined for what is
    missing, like `states.light.a.attributes.b`: that is not `none`, so
    a test on `none` lets it through.
    """

    def __init__(self, *, undefined_too: bool) -> None:
        """Start with nothing found."""
        self._undefined_too = undefined_too
        self.probes: set[int] = set()
        # Where a name is asked about, by identity, the names asked about
        # anywhere, and the names used for what they hold somewhere.
        self._asked: set[int] = set()
        self._asked_names: set[str] = set()
        self._used: set[str] = set()

    def find(self, tree: nodes.Template) -> frozenset[int]:
        """Return the identity of every expression a template only asks about."""
        self._walk(tree, frozenset())
        self.probes.update(
            id(value)
            for name, value in _given_once(tree).items()
            if name in self._asked_names and name not in self._used
        )
        return frozenset(self.probes)

    def _walk(self, node: nodes.Node, holding: frozenset[str]) -> None:
        """Go through a node, knowing which names hold a value there."""
        if (
            subject := _asked_about(node, undefined_too=self._undefined_too)
        ) is not None:
            if isinstance(subject, nodes.Name):
                self._asked_about_name(subject)
            else:
                self.probes.add(id(subject))

        if (
            isinstance(node, nodes.Assign)
            and isinstance(node.target, nodes.Name)
            and node.target.name in holding
        ):
            # A guard on what the name held before says nothing of this.
            self._used.add(node.target.name)

        if isinstance(node, nodes.Name):
            self._name(node, holding)
        elif isinstance(node, (nodes.If, nodes.CondExpr)):
            self._branches(node, holding)
        elif isinstance(node, nodes.And):
            # The right side of an `and` only runs where the left one holds.
            self._asked_as_a_test(node.left)
            self._walk(node.left, holding)
            self._walk(node.right, holding | self._holding(node.left))
        else:
            for child in node.iter_child_nodes():
                self._walk(child, holding)

    def _name(self, node: nodes.Name, holding: frozenset[str]) -> None:
        """Note a name used for what it holds, where nothing says it holds a value."""
        if (
            node.ctx == "load"
            and id(node) not in self._asked
            and node.name not in holding
        ):
            self._used.add(node.name)

    def _branches(
        self, node: nodes.If | nodes.CondExpr, holding: frozenset[str]
    ) -> None:
        """Go through an `if`, knowing what its test says in the first branch."""
        self._asked_as_a_test(node.test)
        self._walk(node.test, holding)

        inside = holding | self._holding(node.test)
        if isinstance(node, nodes.If):
            for child in node.body:
                self._walk(child, inside)
            for child in (*node.elif_, *node.else_):
                self._walk(child, holding)
            return

        self._walk(node.expr1, inside)
        if node.expr2 is not None:
            self._walk(node.expr2, holding)

    def _holding(self, test: nodes.Node) -> frozenset[str]:
        """Return the names that hold a value wherever this test holds."""
        return _holding_a_value(test, undefined_too=self._undefined_too)

    def _asked_as_a_test(self, test: nodes.Node) -> None:
        """Note a name that is a test on its own: `{% if saved %}`.

        Also on either side of an `and` or an `or`, or behind a `not`,
        where all it gives the test is whether it is true.
        """
        if isinstance(test, nodes.Name):
            self._asked_about_name(test)
        elif isinstance(test, (nodes.And, nodes.Or)):
            self._asked_as_a_test(test.left)
            self._asked_as_a_test(test.right)
        elif isinstance(test, nodes.Not):
            self._asked_as_a_test(test.node)

    def _asked_about_name(self, node: nodes.Name) -> None:
        """Note a name asked whether it holds a value, there."""
        self._asked.add(id(node))
        self._asked_names.add(node.name)


def _only_probed(tree: nodes.Template) -> tuple[frozenset[int], frozenset[int]]:
    """Return the identity of every expression a template only asks about.

    Twice: for a read that gives `none` for what is missing, like
    `state_attr`, and for one that gives undefined.
    """
    try:
        return (
            _Probes(undefined_too=False).find(tree),
            _Probes(undefined_too=True).find(tree),
        )
    except RecursionError:
        # Too deep to tell: nothing is a probe, the way it was before.
        return frozenset(), frozenset()


def _string(node: nodes.Node | None) -> str | None:
    """Return the text of a string literal, or `None` for anything else."""
    if isinstance(node, nodes.Const) and isinstance(node.value, str):
        return node.value
    return None


def _keyword(arguments: list[nodes.Keyword], name: str) -> nodes.Node | None:
    """Return the value of one keyword argument, if handed."""
    return next(
        (argument.value for argument in arguments if argument.key == name), None
    )


class _Reader:  # pylint: disable=too-many-instance-attributes,too-few-public-methods
    """One walk over one parsed template.

    Statements are read in order, with the names in force at each point, so
    `{% set x %}` given twice is read as Jinja runs it. Expressions are
    read for what each part is to whatever uses it: looked up, compared,
    handed on, written out, or none of that.
    """

    # One statement per thing it keeps, so many of them.
    # pylint: disable-next=too-many-arguments,too-many-statements
    def __init__(  # noqa: PLR0915
        self,
        tree: nodes.Template,
        spans: dict[int, Span],
        shadowed: frozenset[str],
        raw_texts: Mapping[int, tuple[int, str]],
        *,
        follows_left: int = _FOLLOWS_AT_LEAST,
    ) -> None:
        """Collect what the template defines before reading it in order.

        `follows_left` is the budget it starts with: the floor for a
        template, what the template around it has left for the text of a
        `raw` block.
        """
        self._tree = tree
        # The statements at the top of the template, by identity: checked
        # for every `set`, so a lookup, not a scan.
        self._at_the_top = {id(statement) for statement in tree.body}
        self._spans = spans
        self._shadowed = shadowed
        self._raw_texts = raw_texts
        self._findings: dict[tuple[Any, ...], Finding] = {}
        self._written: dict[tuple[Any, ...], Finding] = {}
        self._names: dict[tuple[Any, ...], Finding] = {}
        # The bindings followed so far, how many names deep the reader is,
        # and how many more times it may follow one.
        self._followed: dict[tuple[Any, ...], _Bound] = {}
        self._following = 0
        self._follows_left = follows_left
        # The names used as a key anywhere, the only ones it matters what an
        # `if` says about. And what the branches the reader came through say,
        # while it follows a name to where it was given.
        self._key_names = _names_used_as_keys(tree)
        # What the template only asks whether it holds a value, by identity:
        # for a read that gives `none` for what is missing, and for one that
        # gives undefined.
        self._probes, self._probes_undefined_too = _only_probed(tree)
        self._told: tuple[_Told, ...] = ()
        self._ways_told: defaultdict[tuple[_Bound, _Use, int], set[Any]] = defaultdict(
            set
        )
        # Only the top of the template writes the output; a macro, a block
        # `set`, a filter or a call block writes into something else.
        self._writing = True
        # How many macro bodies deep the reader is, and how many call block
        # bodies: those run where the macro calls `caller`, maybe later.
        self._in_macro = 0
        self._in_call_block = 0

        # The pairs found so far, kept in the order found. How many `not`
        # turn an expression around, by its `id`, and which `not` have their
        # outcome compared. And what each binding was found to be
        # the state of, once per binding and depth.
        self._attribute_pairs: dict[Pair, None] = {}
        self._state_pairs: dict[Pair, None] = {}
        self._negations: dict[int, int] = {}
        self._compared_outcomes: set[int] = set()
        self._sources_of: dict[
            tuple[str, int, int, bool], tuple[_Bound, list[_StateSource]]
        ] = {}
        # The entities found for the pair being made, and what each
        # expression paired so far was found to be.
        self._gathered: dict[tuple[Finding, bool], None] = {}
        self._entities_of: dict[
            tuple[Any, ...], tuple[Any, tuple[tuple[Finding, bool], ...]]
        ] = {}

        # What each binding was found to hold of a trigger ID or a user ID,
        # and the lookups it may start, once per binding and depth.
        self._ids_of_binding: dict[
            tuple[int, int, bool], tuple[_Bound, frozenset[_Use]]
        ] = {}
        self._roots_of_binding: dict[
            tuple[int, int, bool], tuple[_Bound, tuple[_Root, ...]]
        ] = {}

        # Every name the template gives a value anywhere. A macro sees the
        # names where it is called, so in its body such a name may be the
        # template's own, and nobody can tell from here which it is.
        self._local: set[str] = set()
        # The names the template sets itself, not as a parameter.
        self._stored: set[str] = set()
        # The modules of macros the template imports.
        self._modules: set[str] = set()
        # The calls by each name, to follow a macro's parameters to what it
        # is handed. And the macros handed around as a value, not only
        # called by their name: a call by another name hands them anything.
        self._calls: defaultdict[str, list[nodes.Call]] = defaultdict(list)
        self._handed_around: set[str] = set()
        # The names asked whether they are there, anywhere: `is defined`,
        # `is callable`, or given a `default`.
        self._guarded: set[str] = set()
        # The macros the template defines, by name, and the names a `set`
        # hands one to (`_macro_given`).
        self._macros: dict[str, list[nodes.Macro]] = defaultdict(list)
        # Macros defined in a scope of their own, like inside a `with`, a
        # loop or another macro: gone outside of it (`_macro_named`).
        self._scoped_macros: set[str] = set()
        self._aliases: dict[str, str] = {}
        # The names a `set` gives `m | as_function`: they hand over `returns`.
        self._function_aliases: set[str] = set()
        # How many times the template gives each name a value: a macro, a
        # parameter, a loop, a `set`, a `with`, an import. A call only runs
        # a macro by a name given nothing else, see `_macro_named`.
        self._bindings: Counter[str] = Counter()
        # Where the reader is, for what it calls: the top of the template, the
        # body of a macro, a default of one of its parameters, or the body of
        # a call block. What one of those calls only runs when it runs itself,
        # which `_reached` works out once the whole template is read.
        self._context: _Context = _TOP
        self._macro_names: list[str] = []
        # The names in force where each macro the reader is in is written.
        self._outside_macro: list[_Env | None] = []
        # The namespace attributes the template sets anywhere, by the name
        # it sets them through: a macro reads the one in force where it is
        # called.
        self._namespace_sets: set[tuple[str, str]] = set()
        # Where a call spreads a list or a mapping into a macro, and which.
        self._spread_into: list[tuple[_Context, str, frozenset[str]]] = []
        # What a macro parameter may be handed, by the names in force that
        # give it: `_name_stands_for`.
        self._handed_to_parameters: dict[
            int, tuple[_Env, list[tuple[nodes.Node, _Env | None]]]
        ] = {}
        # What a container holds under a key, once worked out: `_held_under`.
        self._held: dict[
            tuple[int, int, str | int | None, bool],
            tuple[nodes.Node, list[tuple[nodes.Node, _Env | None]]],
        ] = {}
        # The defaults of `caller` and `returns` a call runs because it is
        # no call block or `as_function`: for the doubt only, by where.
        self._runs_for_doubt: defaultdict[_Context, set[_Context]] = defaultdict(set)
        # The other names a `set` gives a name: `{% set run = m %}`. And
        # those it gives a macro turned into a function, which hand over
        # `returns`.
        self._given_as: defaultdict[str, set[str]] = defaultdict(set)
        self._function_names: set[str] = set()
        # The macros turned into a function and called where it is written:
        # `(m | as_function)(...)`, not among `_calls`.
        self._called_inline: set[str] = set()
        # How many `_held_under` are working something out inside each other.
        self._holding_depth = 0
        # The macro parameters a call may hand what is not known where the
        # macro is written, by identity: `_written_holder`.
        self._unsettled: dict[int, _Env] = {}
        # The calls of call blocks, by identity: they hand over `caller`.
        self._block_calls: set[int] = set()
        # The names called that nothing in the template gives a value, where,
        # in the order they are met. And which contexts each context runs.
        self._called: dict[tuple[_Context, str], None] = {}
        self._read: dict[tuple[_Context, str], None] = {}
        # The names that are called, by identity: read, but not as a value.
        self._callees: set[int] = set()
        self._filtered: dict[tuple[_Context, str], None] = {}
        self._tested: dict[tuple[_Context, str], None] = {}
        self._read_deep: dict[tuple[_Context, str], None] = {}
        # The lookups of an entity handed a value only rendering tells.
        self._entities_worked_out: dict[tuple[_Context, str], None] = {}
        # Every part whose value reading cannot tell, and how it is used.
        self._doubts: dict[tuple[_Context, Doubt], None] = {}
        # The doubts of each follow, for where the same binding is followed
        # again, and those of the follows the reader is in.
        self._doubts_of_follow: dict[tuple[Any, ...], tuple[Doubt, ...]] = {}
        self._collecting_doubts: list[dict[Doubt, None]] = []
        # Where `states` is gone through, and the `states` that only spell
        # out one entity, by identity.
        self._states_gone_through: dict[_Context, None] = {}
        self._states_naming_one: set[int] = set()
        self._used_as_numbers: dict[tuple[_Context, StateAsNumber], None] = {}
        self._compared_with_numbers: dict[
            tuple[_Context, StateComparedWithNumber], None
        ] = {}
        self._runs: defaultdict[_Context, set[_Context]] = defaultdict(set)
        # Each call block: where it is, the macro it calls, and its body. And
        # the macros whose body calls `caller`, which runs that body.
        self._blocks: list[tuple[_Context, str, _Context]] = []
        self._call_caller: set[str] = set()
        self._collect_definitions(tree)
        self._collect_scoped_macros(tree)
        if self._key_names:
            # Each follow may be done again for every way the branches differ.
            self._follows_left += _WAYS_TOLD * max(
                self._follows_left - follows_left, _FOLLOWS_AT_LEAST
            )

    def read(self) -> TemplateReading:
        """Read the whole template and return what it names."""
        self._statements(self._tree.body, None)
        reached = self._reached()
        doubted_in = self._maybe_reached(reached)
        return TemplateReading(
            findings=_in_order(self._findings),
            written=_in_order(self._written),
            names=_in_order(self._names),
            attributes=_pairs_in_order(self._attribute_pairs),
            states=_pairs_in_order(self._state_pairs),
            called=tuple(
                dict.fromkeys(
                    name
                    for context, name in self._called
                    if context in reached and name not in self._guarded
                )
            ),
            read=tuple(
                dict.fromkeys(
                    name
                    for context, name in self._read
                    if context in reached and name not in self._guarded
                )
            ),
            filtered=tuple(
                dict.fromkeys(
                    name for context, name in self._filtered if context in reached
                )
            ),
            tested=tuple(
                dict.fromkeys(
                    name for context, name in self._tested if context in reached
                )
            ),
            read_deep=tuple(
                dict.fromkeys(
                    read for context, read in self._read_deep if context in reached
                )
            ),
            entities_worked_out=tuple(
                dict.fromkeys(
                    lookup
                    for context, lookup in self._entities_worked_out
                    if context in reached
                )
            ),
            doubts=tuple(
                dict.fromkeys(
                    doubt for context, doubt in self._doubts if context in doubted_in
                )
            ),
            states_gone_through=any(
                context in reached for context in self._states_gone_through
            ),
            used_as_numbers=tuple(
                dict.fromkeys(
                    used
                    for context, used in self._used_as_numbers
                    if context in reached
                )
            ),
            compared_with_numbers=tuple(
                dict.fromkeys(
                    compared
                    for context, compared in self._compared_with_numbers
                    if context in reached
                )
            ),
            output=_output_of(self._tree.body),
        )

    def _maybe_reached(self, reached: set[_Context]) -> set[_Context]:
        """Return the contexts that may run: those reached, and what a spread may run.

        A call that spreads into a macro may run any of its defaults, and
        whatever those call in turn. So may the default of `caller` or
        `returns` a call does not hand over. Not reached as far as the
        repairs go: which ones run, nobody can tell. For the doubt, any may.
        """
        maybe = set(reached)
        while (
            more := (
                {
                    (_DEFAULT_CONTEXT, macro, parameter.name)
                    for where, macro, handed_over in self._spread_into
                    if where in maybe
                    for definition in self._macros.get(macro, [])
                    for parameter in definition.args[
                        len(definition.args) - len(definition.defaults) :
                    ]
                    if parameter.name not in handed_over
                }
                | {
                    context
                    for where, runs in self._runs_for_doubt.items()
                    if where in maybe
                    for context in runs
                }
            )
            - maybe
        ):
            maybe |= more
            waiting = list(more)
            while waiting:
                for context in self._runs.get(waiting.pop(), ()):
                    if context not in maybe:
                        maybe.add(context)
                        waiting.append(context)
        return maybe

    def _reached(self) -> set[_Context]:
        """Return the contexts the template gets to.

        The top of the template runs, and so does whatever a context that
        runs calls, however many steps away. The body of a call block runs
        when the block runs and its macro calls `caller`. A call in a branch
        that never runs is never read, so it reaches nothing.
        """
        for where, macro, body in self._blocks:
            if macro in self._call_caller:
                self._runs[where].add(body)

        reached = {_TOP}
        waiting = [_TOP]
        while waiting:
            for context in self._runs.get(waiting.pop(), ()):
                if context not in reached:
                    reached.add(context)
                    waiting.append(context)
        return reached

    def _collect_scoped_macros(self, tree: nodes.Template) -> None:
        """Note the macros defined in a scope of their own, like a `with`.

        One walk with a stack of its own, like `every_node`: a long chain
        of `or` inside a loop would be too deep to recurse into.
        """
        stack: list[tuple[nodes.Node, bool]] = [(tree, False)]
        while stack:
            node, scoped = stack.pop()
            if scoped and isinstance(node, nodes.Macro):
                self._scoped_macros.add(node.name)
            scoped = scoped or isinstance(node, _SCOPES)
            stack.extend((child, scoped) for child in node.iter_child_nodes())

    def _collect_calls_handing_over(self, tree: nodes.Template) -> None:
        """Note the calls of call blocks, and the other names a `set` gives a name.

        Before any macro body is read: a spread call of a call block still
        hands over `caller`, and a call by another name of a macro hands
        over what it hands over too.
        """
        for node in every_node(tree):
            if isinstance(node, nodes.CallBlock):
                self._block_calls.add(id(node.call))
            elif isinstance(node, nodes.Call) and (
                (inline := _as_function_of(node.node)) is not None
            ):
                self._called_inline.add(inline)
            elif isinstance(node, nodes.Assign) and isinstance(node.target, nodes.Name):
                given = node.node
                source = _as_function_of(given) or (
                    given.name if isinstance(given, nodes.Name) else None
                )
                if source is not None:
                    self._given_as[source].add(node.target.name)
                if _as_function_of(given) is not None:
                    self._function_names.add(node.target.name)
        # And every other name those are given: `{% set g = f %}`.
        waiting = list(self._function_names)
        while waiting:
            for other in self._given_as.get(waiting.pop(), ()):
                if other not in self._function_names:
                    self._function_names.add(other)
                    waiting.append(other)

    def _collect_definitions(self, tree: nodes.Template) -> None:  # noqa: C901
        """Note every name the template gives a value, and its imports.

        And how many nodes it has, which is what following its names may
        cost, and the names it asks whether they are there.
        """
        callees: set[int] = set()
        loaded: list[str] = []
        self._collect_calls_handing_over(tree)
        for node in every_node(tree):
            self._follows_left += _FOLLOWS_PER_NODE
            if isinstance(node, nodes.Call):
                callees.add(id(node.node))
            elif (
                isinstance(node, nodes.Name)
                and node.ctx == "load"
                and id(node) not in callees
            ):
                loaded.append(node.name)
            if (
                isinstance(node, nodes.Name) and node.ctx in ("store", "param")
            ) or isinstance(node, nodes.Macro):
                self._local.add(node.name)
                self._bindings[node.name] += 1
                if isinstance(node, nodes.Name) and node.ctx == "store":
                    self._stored.add(node.name)
                if isinstance(node, nodes.Macro):
                    self._macros[node.name].append(node)
            elif isinstance(node, nodes.FromImport):
                for imported in node.names:
                    name = imported if isinstance(imported, str) else imported[1]
                    self._local.add(name)
                    self._bindings[name] += 1
            elif isinstance(node, nodes.NSRef):
                self._namespace_sets.add((node.name, node.attr))
            elif isinstance(node, nodes.Import):
                self._local.add(node.target)
                self._bindings[node.target] += 1
                self._modules.add(node.target)
            elif isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
                self._calls[node.node.name].append(node)
            elif (guarded := _guarded_name(node)) is not None:
                self._guarded.add(guarded)
        self._handed_around = {name for name in loaded if name in self._macros}

    def _is_home_assistants(self, name: str, env: _Env | None) -> bool:
        """Return whether a name used here is Home Assistant's own.

        Called, Home Assistant's function of that name; `states` with a dot
        after it, the state machine. Not where the configuration gives the
        name a meaning, nor where the template gives it one in force here:
        a macro parameter, a loop name or a `with` stop at the end of their
        scope, a `set` at the top only holds from where it is given on.

        Where a name may be given or not, by an `if` that may not run, it
        may be either.

        A macro sees the names where it is called, not where it is written,
        so in a macro body a name the template gives a value anywhere may be
        the template's own.
        """
        if name in self._shadowed:
            return False
        if (record := _in_force(name, env)) is not None and not record.open:
            return False
        return not (self._in_macro and name in self._local)

    def _may_be_own(self, name: str, env: _Env | None) -> bool:
        """Return whether a name used here may be the template's or configuration's own."""
        return (
            name in self._shadowed
            or _in_force(name, env) is not None
            or (self._in_macro and name in self._local)
        )

    # Statements.

    def _statements(self, body: list[nodes.Node], env: _Env | None) -> _Env | None:
        """Read statements in order, and return the names in force after."""
        for statement in body:
            env = self._statement(statement, env)
        return env

    def _statement(  # noqa: C901, PLR0911, PLR0912 # pylint: disable=too-many-return-statements,too-many-branches
        self, node: nodes.Node, env: _Env | None
    ) -> _Env | None:
        """Read one statement, and return the names in force after it.

        One the reader does not go through, like `include`, may look up
        anything: see `_NODES`.
        """
        if _NODES.get(type(node), _Read.DOUBT) is _Read.DOUBT:
            self._may_look_up(type(node).__name__)

        if isinstance(node, nodes.Output):
            for part in node.nodes:
                if isinstance(part, nodes.TemplateData):
                    if (raw := self._raw_texts.get(id(part))) is not None:
                        self._raw(*raw)
                    continue
                if self._writing:
                    self._reference(part, env, _WRITTEN)
                self._expression(part, env)
            return env

        if isinstance(node, nodes.Assign):
            self._expression(node.node, env)
            # Only a `set` at the top of the template, which runs once and
            # holds from there on. In a branch, a loop or a macro, which one
            # holds where the name is called is not clear from here.
            if (
                isinstance(node.target, nodes.Name)
                and (macro := self._macro_given(node.node))
                and id(node) in self._at_the_top
            ):
                self._aliases[node.target.name] = macro
                if _as_function_of(node.node) is not None or (
                    isinstance(node.node, nodes.Name)
                    and node.node.name in self._function_aliases
                ):
                    self._function_aliases.add(node.target.name)
            return _assigned(node.target, node.node, env, env)

        if isinstance(node, nodes.AssignBlock):
            # The value is the text the block writes, not a literal. Its
            # lookups count; what it writes is not followed (yet).
            env = _carried_out(env, self._quietly(node.body, env))
            if node.filter is not None:
                self._expression(node.filter, env)
                if (looked_up := _looks_up_the_body(node.filter)) is not None:
                    self._may_look_up(f"set block | {looked_up}")
            return _unknown(node.target, env, _SET_BLOCK)

        if isinstance(node, nodes.If):
            return self._if(node, env)

        if isinstance(node, nodes.For):
            return self._for(node, env)

        if isinstance(node, nodes.Macro):
            # What the body sets on a namespace holds after any call of it,
            # or none.
            after = _carried_out(env, self._macro(node, env))
            return _Env(node.name, (), _merged(env, [env, after]))

        if isinstance(node, nodes.CallBlock):
            return self._call_block(node, env)

        if isinstance(node, nodes.FilterBlock):
            self._expression(node.filter, env)
            # What it writes is the body, filtered: not followed (yet).
            if self._writing and not self._names_nothing(node.filter, env):
                self._doubt(_WRITTEN, f"filter block | {node.filter.name}")
            # A lookup filter looks up the text the body renders, which is
            # not followed either.
            if (looked_up := _looks_up_the_body(node.filter)) is not None:
                self._may_look_up(f"filter block | {looked_up}")
            return _carried_out(env, self._quietly(node.body, env))

        if isinstance(node, nodes.With):
            # Every value is worked out with the names in force before the
            # `with`, not with the ones it gives before it.
            inner = env
            for target, value in zip(node.targets, node.values, strict=False):
                self._expression(value, env)
                inner = _assigned(target, value, env, inner)
            return _carried_out(env, self._statements(node.body, inner))

        if isinstance(node, nodes.Import):
            return _Env(node.target, (), env, unknown=_IMPORTED)

        if isinstance(node, nodes.FromImport):
            for imported in node.names:
                name = imported if isinstance(imported, str) else imported[1]
                env = _Env(name, (), env, unknown=_IMPORTED)
            return env

        if isinstance(node, nodes.ExprStmt):
            self._expression(node.node, env)
            return _added_to_by_do(node.node, env)

        if isinstance(node, (nodes.Scope, nodes.ScopedEvalContextModifier)):
            # `{% autoescape x %}` works out `x` first. Not read for the
            # repairs (yet): anything but a constant there is a doubt.
            if any(
                not isinstance(option.value, nodes.Const)
                for option in getattr(node, "options", ())
            ):
                self._may_look_up("autoescape")
            self._statements(node.body, env)
            return env

        # `include`, `extends` and a `block` were doubted above. `break`,
        # `continue` and the rest name nothing.
        return env

    def _call_block(self, node: nodes.CallBlock, env: _Env | None) -> _Env | None:
        """Read a call block: the call, and the body it hands the macro.

        The body runs as often as the macro calls `caller`: maybe never.
        Each block is a context of its own, which only runs when the block
        does. One whose macro is no macro here never runs as far as this
        can tell.
        """
        self._expression(node.call, env)
        # What it writes is what the macro writes, the body among it: not
        # followed, like `{{ m() }}`.
        if self._writing:
            self._doubt(_WRITTEN, f"call block {_construct_of(node.call)}")
        inner = env
        for parameter in node.args:
            inner = _Env(parameter.name, (), inner, unknown=_CALL_BLOCK_ARGUMENT)

        body: _Context = ("caller", str(id(node)))
        callee = node.call.node
        if isinstance(callee, nodes.Name) and (macro := self._macro_named(callee.name)):
            self._blocks.append((self._context, macro, body))

        context, self._context = self._context, body
        self._in_call_block += 1
        try:
            after = _carried_out(env, self._quietly(node.body, inner))
        finally:
            self._context = context
            self._in_call_block -= 1
        return _merged(env, [env, after])

    def _raw(self, start: int, text: str) -> None:
        """Read the text of a `raw` block that is a template of its own.

        It is not run here: it is handed on, to whatever renders it later.
        What that template looks up, compares or hands on is a reference
        all the same (Frenck, October 2026, confirmed 2026-11-30). Its
        literals keep their place, moved to where the text starts.

        Its names, what it writes, and what it holds the trigger ID or a
        user against are left out: they belong to whoever renders it, not
        to the configuration around this template. A text that cannot be
        read leaves this template read; following its names spends this
        template's budget, so a text that takes too much gives up on both.
        """
        if not is_template_string(text):
            return

        try:
            tree, spans, _raw_texts = _parse(text)
        except _CouldNotRead, TemplateError, RecursionError:
            return

        # Raw text cannot hold a raw block of its own: its first `endraw`
        # ends the outer one, so an inner `raw` never parses. Handed no raw
        # texts, the inner reader goes no deeper whatever Jinja does.
        inner = _Reader(tree, spans, frozenset(), {}, follows_left=self._follows_left)
        try:
            reading = inner.read()
        except RecursionError:
            return
        finally:
            # One budget for the template, the text in it included.
            self._follows_left = inner._follows_left  # pylint: disable=protected-access

        for finding in reading.findings:
            if (moved := _moved_from_raw(finding, start)) is not None:
                self._findings.setdefault((moved,), moved)

        for inner_pairs, pairs in (
            (reading.attributes, self._attribute_pairs),
            (reading.states, self._state_pairs),
        ):
            for pair in inner_pairs:
                if pair.named:
                    continue
                if (entity := _moved_from_raw(pair.entity, start)) is not None:
                    # What the text holds a variable to is up to whoever
                    # renders it later, not to this configuration.
                    pairs.setdefault(
                        replace(
                            pair,
                            entity=entity,
                            span=_moved(pair.span, start),
                            guards=frozenset(),
                        )
                    )

    def _quietly(self, body: list[nodes.Node], env: _Env | None) -> _Env | None:
        """Read statements whose output goes somewhere other than the output."""
        writing, self._writing = self._writing, False
        try:
            return self._statements(body, env)
        finally:
            self._writing = writing

    def _if(self, node: nodes.If, env: _Env | None) -> _Env | None:
        """Read an `if`, leaving out a branch a constant test never takes."""
        tests, branches = _live_branches(node)

        # Each branch runs where its own test holds and those before do not.
        # The last may have no test of its own: the `else`.
        inside: list[_Env | None] = []
        names = env
        for test in tests:
            self._expression(test, names)
            inside.append(self._branch(test, names, holds=True))
            names = self._branch(test, names, holds=False)
        inside.append(names)

        afterwards = [
            self._statements(body, names)
            for body, names in zip(branches, inside, strict=False)
        ]
        return _merged(env, afterwards)

    def _branch(
        self, test: nodes.Node, env: _Env | None, *, holds: bool
    ) -> _Env | None:
        """Return the names in force where a test holds, or where it does not.

        The same ones, with what the test says about those used as a key,
        and where it holds, what it holds the variables of the configuration
        to.
        """
        # Where a test does hold it is always told: that is what ties a
        # lookup to its own key, however far down the `elif`s it is.
        tells = bool(self._key_names) and (
            holds or env is None or len(env.told) < _TOLD_AT_MOST
        )
        # No more guards than that around one place either: fewer only
        # leaves more branches that may run.
        guards_it = holds and (env is None or len(env.guards) < _TOLD_AT_MOST)
        if not tells and not guards_it:
            return env

        said = list(_told_by(test, holds=holds))
        told = (
            tuple(
                _Told(_in_force(name, env) or name, keys, one_of)
                for name, keys, one_of in said
                if name in self._key_names
            )
            if tells
            else ()
        )
        # A macro sees the names where it is called, and a call block body
        # where the macro calls `caller`: one the template gives a value
        # anywhere may hold that there.
        given_late = (
            self._local if self._in_macro or self._in_call_block else frozenset()
        )
        guards = _guards(said, env, given_late) if guards_it else ()
        if not told and not guards:
            return env
        return _Env(_BRANCH, (), env, told_here=told, guards_here=guards)

    def _branch_of(
        self, node: nodes.Node, part: nodes.Node, env: _Env | None
    ) -> _Env | None:
        """Return the names in force in one part of an expression.

        `a if test else b` runs each side where the test says so, and the
        right side of an `and` only runs where the left one holds, that of
        an `or` where it does not.
        """
        if isinstance(node, nodes.CondExpr) and part is not node.test:
            return self._branch(node.test, env, holds=part is node.expr1)
        if isinstance(node, (nodes.And, nodes.Or)) and part is node.right:
            return self._branch(node.left, env, holds=isinstance(node, nodes.And))
        return env

    def _branches_inside(
        self, node: nodes.Node, env: _Env | None
    ) -> dict[int, _Env | None]:
        """Return the names in force in each part a value may be, by identity.

        The branches of a ternary, and the operands of a chain of `and` and
        `or`, however deep in it, as `_operands` takes it apart.
        """
        if not self._key_names:
            return {}
        if isinstance(node, nodes.CondExpr):
            return {
                id(part): self._branch_of(node, part, env)
                for part in (node.expr1, node.expr2)
                if part is not None
            }

        inside: dict[int, _Env | None] = {}
        stack = [(node, env)]
        while stack:
            part, names = stack.pop()
            if isinstance(part, (nodes.And, nodes.Or)):
                stack.append((part.left, names))
                stack.append((part.right, self._branch_of(part, part.right, names)))
            else:
                inside[id(part)] = names
        return inside

    def _for(self, node: nodes.For, env: _Env | None) -> _Env | None:
        """Read a loop: its name stands for each item of what it goes over.

        Returns the names in force after it: those before, and what the body
        or the `else` set on a namespace. The body may run any number of
        times, the `else` instead of it. Over a list written here, it is
        one or the other: the body when the list holds something, the
        `else` when it is empty. The one that never runs is left out, like
        a branch of an `if` a constant test never takes.
        """
        self._expression(node.iter, env)
        self._gone_through(node.iter)
        count = _known_count(node)
        if count == 0:
            return _carried_out(env, self._statements(node.else_, env))

        inner = _loop_names(node.target, node.iter, env)
        if node.test is not None:
            self._expression(node.test, inner)
            inner = self._branch(node.test, inner, holds=True)
        after_body = _carried_out(env, self._statements(node.body, inner))
        if count is not None:
            return after_body

        after_else = _carried_out(env, self._statements(node.else_, env))
        return _merged(env, [env, after_body, after_else])

    def _macro(self, node: nodes.Macro, env: _Env | None) -> _Env | None:
        """Read a macro body, its parameters followed to literal arguments.

        A parameter stands for its default and for every literal handed to
        it by a call in this template. One handed anything else stands for
        what nobody can tell from here. Returns the names in force at the
        end of the body.
        """
        defaults = dict(
            zip(
                [parameter.name for parameter in node.args[-len(node.defaults) :]]
                if node.defaults
                else [],
                node.defaults,
                strict=True,
            )
        )
        calls = self._calls.get(node.name, [])
        handed_anything = self._handed_anything(node.name)
        inner = env
        for position, parameter in enumerate(node.args):
            handed = [defaults[parameter.name]] if parameter.name in defaults else []
            for call in calls:
                if position < len(call.args):
                    handed.append(call.args[position])
                if (value := _keyword(call.kwargs, parameter.name)) is not None:
                    handed.append(value)
            literal = tuple(
                _Bound(value, None) for value in handed if _is_literal(value)
            )
            inner = _Env(
                parameter.name,
                literal,
                inner,
                unknown=(
                    _MACRO_ARGUMENT
                    if handed_anything
                    or _handed_unread(
                        # A number or a boolean, like `x > 3`, names nothing.
                        [
                            value
                            for value in handed
                            if not self._names_nothing(value, env)
                        ],
                        defaults.get(parameter.name),
                        default_runs=_left_out(calls, position, parameter.name),
                    )
                    else None
                ),
            )
            self._keep_handed(
                inner,
                [*handed, *self._spread_to(calls, env)],
                defaults.get(parameter.name),
                env,
                default_runs=_left_out(calls, position, parameter.name),
            )
            if not self._settled_at_calls(node.name, calls, position, parameter.name):
                self._unsettled[id(inner)] = inner

        writing, self._writing = self._writing, False
        context, self._context = self._context, ("macro", node.name)
        self._in_macro += 1
        self._macro_names.append(node.name)
        self._outside_macro.append(env)
        try:
            self._defaults(node, defaults, env)
            return self._statements(node.body, inner)
        finally:
            self._writing = writing
            self._context = context
            self._in_macro -= 1
            self._macro_names.pop()
            self._outside_macro.pop()

    def _lookup_in_default_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Note a lookup of Home Assistant in a default, which is not read for what it looks up.

        Read, it would count for the repairs too. Until then, what it looks
        up when the default runs is a doubt.
        """
        if isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
            name = node.node.name
            if (
                (lookup := LOOKUPS.get(name)) is not None
                and lookup.as_function
                and self._is_home_assistants(name, env)
            ):
                self._may_look_up(f"{name}()")
        elif isinstance(node, nodes.Compare) and self._compares_entity_ids(node, env):
            # Compared, a literal counts as a reference; in a default it is
            # not read.
            self._doubt(_COMPARED, "compared in a default")
        elif (
            isinstance(node, nodes.Test)
            and node.name in _TESTS_AS_OPERATORS
            and any(
                self._holds_entity_ids(side, env) for side in (node.node, *node.args)
            )
        ):
            self._doubt(_COMPARED, f"is {node.name} in a default")
        elif isinstance(node, nodes.Filter) and _selects_by_entity_id(node):
            self._doubt(_COMPARED, f"| {node.name} in a default")
        elif isinstance(node, nodes.Filter) and _is_lookup(node.name, "as_filter"):
            self._may_look_up(f"| {node.name}")
        elif (
            isinstance(node, nodes.Filter)
            and (named := _runs_on_each(node)) is not None
        ):
            self._may_look_up(f"| {node.name}('{named}')")
        elif isinstance(node, nodes.Test) and _is_lookup(node.name, "as_test"):
            self._may_look_up(f"is {node.name}")

    def _unknown_name_at(self, node: nodes.Node) -> None:
        """Note a filter or test right here that may look up anything.

        Also the one `map`, `select` and the like run on each item. For
        the defaults of a macro, which are not read as expressions, and
        for `_filter` and `_test`.
        """
        if isinstance(node, nodes.Filter):
            self._run_on_each_named(node)
            if _may_look_up_anything(_filter_read(node.name), node.name):
                self._may_look_up(f"| {node.name}")
        elif isinstance(node, nodes.Test) and _may_look_up_anything(
            _test_read(node.name), node.name
        ):
            self._may_look_up(f"is {node.name}")

    def _run_on_each_named(self, node: nodes.Filter) -> None:
        """Note the filter or test `map`, `select` and the like run, if it may look up anything.

        Named by text the reader cannot tell, it may be any.
        """
        if node.name == _MAPPING_FILTER:
            position, read, written = 0, _filter_read, "|"
        elif node.name in _SELECTING_FILTERS:
            position, read, written = 0, _test_read, "is"
        elif node.name in _SELECTING_BY_ATTRIBUTE:
            position, read, written = 1, _test_read, "is"
        else:
            return
        if len(node.args) <= position:
            # Handed with `*` or `**`, the name may be any.
            if _spread(node):
                self._may_look_up(f"| {node.name}(*...)")
            return

        named = _string(node.args[position])
        if named is None:
            self._may_look_up(f"| {node.name}(...)")
        elif _may_look_up_anything(read(named), named):
            self._may_look_up(f"{written} {named}")
        elif (
            node.name in _SELECTING_BY_ATTRIBUTE
            and (lookup := LOOKUPS.get(named)) is not None
            and lookup.as_test
        ):
            # What the attribute of each item holds is not followed into
            # the lookup.
            self._may_look_up(f"{written} {named}")
        elif (
            _spread(node)
            and (lookup := LOOKUPS.get(named)) is not None
            and (lookup.arguments is not Arguments.NAMED or len(lookup.takes) > 1)
        ):
            # Each item is the first argument; what is spread after it may
            # be looked up too.
            self._may_look_up(f"{written} {named}(*...)")

    def _handed_anything(self, macro: str) -> bool:
        """Return whether a macro may be handed anything at all.

        Handed around as a value, a call by another name hands it whatever
        it likes, and so does a call that spreads a list or a mapping.
        """
        return macro in self._handed_around or any(
            call.dyn_args is not None or call.dyn_kwargs is not None
            for call in self._calls.get(macro, [])
        )

    def _defaults(
        self, node: nodes.Macro, defaults: dict[str, nodes.Node], env: _Env | None
    ) -> None:
        """Note what the defaults of a macro's parameters call, filter, test, or compare.

        Only for that: a default runs when a call leaves its parameter out,
        so each is a context of its own, see `_runs_macro`.
        """
        for parameter, default in defaults.items():
            context, self._context = (
                self._context,
                (_DEFAULT_CONTEXT, node.name, parameter),
            )
            try:
                for part in _live_parts(default, self._never_holds_in(env)):
                    self._numbers_at(part, env)
                    self._compared_with_numbers_at(part, env)
                    self._uses_at(part, env)
                    self._unknown_name_at(part)
                    self._lookup_in_default_at(part, env)
                    if isinstance(part, nodes.Call):
                        self._note_call(part, env)
                        self._may_run_anything(part, env)
                    self._read_at(part, env)
            finally:
                self._context = context

    # Expressions, read for whatever they look up.

    def _expression(self, node: nodes.Node, env: _Env | None) -> None:
        """Read an expression for its lookups, wherever they are in it.

        With a stack, not recursion: `a or b or c` 2000 times over is a
        tree 2000 levels deep.
        """
        stack = [(node, env)]
        while stack:
            part, names = stack.pop()
            stack.extend(
                (inside, self._branch_of(part, inside, names))
                for inside in self._look_at(part, names)
            )

    def _look_at(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, node: nodes.Node, env: _Env | None
    ) -> Iterable[nodes.Node]:
        """Read one part of an expression, and return the parts left to read."""
        self._pairs_at(node, env)
        self._ids_at(node, env)
        self._numbers_at(node, env)
        self._compared_with_numbers_at(node, env)
        self._uses_at(node, env)
        self._read_at(node, env)

        if isinstance(node, nodes.Call):
            return self._call(node, env)

        if isinstance(node, nodes.Filter):
            return self._filter(node, env)

        if isinstance(node, nodes.Test):
            return self._test(node, env)

        if isinstance(node, nodes.Compare):
            self._compare(node, env)
            reached = self._reached_operands(node, env)
            return [node.expr, *(operand.expr for operand in reached)]

        if isinstance(node, (nodes.Getattr, nodes.Getitem)):
            return self._states_object(node, env)

        if isinstance(node, nodes.CondExpr):
            truth = _constant_truth(node.test)
            if truth is None:
                return node.iter_child_nodes()
            branch = node.expr1 if truth else node.expr2
            return [branch] if branch is not None else []

        # Jinja runs the right side only when the left does not decide:
        # never after `false and`, nor after `true or`.
        if isinstance(node, (nodes.And, nodes.Or)) and _one_constant(
            node.left
        ) is isinstance(node, nodes.Or):
            return [node.left]

        return node.iter_child_nodes()

    def _call(self, node: nodes.Call, env: _Env | None) -> Iterable[nodes.Node]:
        """Read a call: Home Assistant's lookup, a macro, or anything else."""
        callee = node.node
        self._note_call(node, env)
        if isinstance(callee, nodes.Name):
            name = callee.name
            # A macro's `caller` is given by the call block, not by a name.
            if name == _CALLER or self._may_be_own(name, env):
                self._hand_on(name, node, env)
            # A name of the template's or the configuration's own that is no
            # macro of the template here, like `{% set f = states %}`, runs
            # whatever it holds. Not `caller` and `returns`: Jinja and Home
            # Assistant hand those over, and they look nothing up.
            self._may_run_anything(node, env)
            if (
                (lookup := LOOKUPS.get(name)) is not None
                and lookup.as_function
                and self._is_home_assistants(name, env)
            ):
                return self._lookup(name, lookup, None, node, env)
            return node.iter_child_nodes()

        # A macro of an imported template: `tools.lamp('light.kitchen')`.
        # A method of anything else is that thing's own business.
        if (
            isinstance(callee, nodes.Getattr)
            and isinstance(callee.node, nodes.Name)
            and callee.node.name in self._modules
        ):
            self._hand_on(f"{callee.node.name}.{callee.attr}", node, env)

        self._may_run_anything(node, env)
        return node.iter_child_nodes()

    def _may_run_anything(self, node: nodes.Call, env: _Env | None) -> None:
        """Note a call of a value that holds more than the reader follows.

        A name of the template's or the configuration's own that is no
        macro of the template here, like `{% set f = states %}`, runs
        whatever it holds. Not `caller` and `returns` in a macro, where
        Jinja and Home Assistant hand those over and they look nothing up,
        unless the template sets them itself. So does a member of anything
        but Home Assistant's own names, unless it is a method of what it is
        a member of, and anything picked with `[...]`.
        """
        callee = node.node
        if isinstance(callee, nodes.Name):
            name = callee.name
            if (
                name in _HANDED_OVER_BY_THE_CALLER
                and self._macro_names
                and name not in self._stored
            ):
                # Handed over by Jinja or Home Assistant, unless a call hands
                # it a value of its own, declared as a parameter or not, or
                # hands nothing over and its default runs.
                macro = self._macro_names[-1]
                if self._handed_by_a_call(macro, name) or self._own_default_runs(
                    macro, name
                ):
                    self._may_look_up(f"{name}()")
            elif (
                self._may_be_own(name, env) and self._macro_named(name) is None
            ) or name == _LOOP:
                # `loop(...)` runs the body of a recursive loop again, over
                # what it is handed, which is not followed (yet).
                self._may_look_up(f"{name}()")
        elif isinstance(callee, nodes.Getattr):
            if self._is_a_method(callee, env):
                return
            # Of anything: a name of the template's own, a global of a
            # custom integration, or a variable, what it holds is not read.
            self._may_look_up(f".{callee.attr}()")
        elif (as_function := _as_function_of(callee)) is None or (
            self._macro_named(as_function) is None
        ):
            # Picked with `[...]`, or a macro the reader cannot tell here,
            # like one in a scope of its own.
            self._may_look_up(f"{type(callee).__name__}()")

    def _keep_handed(
        self,
        parameter: _Env,
        handed: list[nodes.Node],
        default: nodes.Node | None,
        env: _Env | None,
        *,
        default_runs: bool,
    ) -> None:
        """Keep what a macro parameter may be handed, for `_name_stands_for`.

        Not followed for the repairs; only to tell what a member is called
        on: `{% macro m(f={'lower': is_state}) %}`. The default only where
        a call may leave the parameter out. Each with the names in force
        where the macro is written: those at a call are not known here.
        """
        self._handed_to_parameters[id(parameter)] = (
            parameter,
            [(value, env) for value in handed if value is not default or default_runs],
        )

    def _settled_at_calls(
        self, macro: str, calls: list[nodes.Call], position: int, parameter: str
    ) -> bool:
        """Return whether what the calls hand a parameter holds there what it holds here.

        `_keep_handed` reads it with the names in force where the macro is
        written. Not so for a call of the macro turned into a function where
        it is written, `(m | as_function)(f=x)`, which is not among its
        calls. Nor for a name the template gives another value too: at the
        call it may hold that one.
        """
        if macro in self._called_inline:
            return False

        for call in calls:
            handed = [call.args[position]] if position < len(call.args) else []
            if (value := _keyword(call.kwargs, parameter)) is not None:
                handed.append(value)
            if any(
                isinstance(part, nodes.Name) and self._bindings[part.name] > 1
                for value in handed
                for part in every_node(value)
            ):
                return False
        return True

    def _spread_to(self, calls: list[nodes.Call], env: _Env | None) -> list[nodes.Node]:
        """Return what calls of a macro may hand any parameter with `*` or `**`."""
        return [
            held
            for call in calls
            for spread in (call.dyn_args, call.dyn_kwargs)
            if spread is not None
            for held, _where in self._held_under(spread, None, env)
        ]

    def _handed_by_a_call(self, macro: str, parameter: str) -> bool:
        """Return whether a call of a macro may hand a parameter a value of its own.

        By position, by keyword, or spread. Jinja takes `caller` and
        `returns` by keyword even where the macro does not name them.
        """
        for definition in self._macros.get(macro, []):
            names = [argument.name for argument in definition.args]
            position = names.index(parameter) if parameter in names else None
            for call in self._calls_of(macro):
                if (
                    (position is not None and position < len(call.args))
                    or _keyword(call.kwargs, parameter) is not None
                    or (
                        _spread(call)
                        # A call block hands over `caller` all the same, and
                        # `as_function` hands over `returns`.
                        and not self._hands_over(
                            parameter, call, self._through_as_function(call)
                        )
                    )
                ):
                    return True
        return False

    def _own_default_runs(self, macro: str, parameter: str) -> bool:
        """Return whether a call may run the default a macro gives `caller` or `returns`.

        A call that is no call block, or no call of the macro turned into
        a function, hands nothing over: the default holds.
        """
        if not any(
            argument.name == parameter
            for definition in self._macros.get(macro, [])
            for argument in definition.args
        ):
            return False
        return any(
            not self._hands_over(parameter, call, self._through_as_function(call))
            for call in self._calls_of(macro)
        )

    def _through_as_function(self, call: nodes.Call) -> bool:
        """Return whether a call goes through a name `as_function` gave a macro."""
        return (
            isinstance(call.node, nodes.Name) and call.node.name in self._function_names
        )

    def _calls_of(self, macro: str) -> list[nodes.Call]:
        """Return the calls of a macro, by its name or any other a `set` gives it."""
        names, waiting = {macro}, [macro]
        while waiting:
            for other in self._given_as.get(waiting.pop(), ()):
                if other not in names:
                    names.add(other)
                    waiting.append(other)
        return [call for name in names for call in self._calls.get(name, [])]

    def _is_a_method(self, callee: nodes.Getattr, env: _Env | None) -> bool:
        """Return whether a member called is a method of what it is a member of.

        Of a namespace the template writes, every member is what it holds:
        `namespace(format=is_state)`. Of a mapping it writes, only the
        methods of a mapping are methods: Jinja takes an attribute before
        an item, so `mapping.get` is the method, and `mapping.lower` what it
        holds under `lower`. Of anything else, the methods of plain text, a
        list, a mapping or a time.
        """
        if (
            isinstance(callee.node, nodes.Name)
            and callee.node.name == _LOOP
            and callee.attr in _LOOP_METHODS
            and not self._may_be_own(_LOOP, env)
        ):
            return True
        if self._may_change_before_the_call(callee.node, env):
            return False
        holds = self._written_holder(callee.node, env)
        if holds in (_NAMESPACE, _ANYTHING):
            return False
        if holds is not None:
            return callee.attr in _METHODS_OF_MAPPINGS
        return callee.attr in _METHODS_OF_VALUES

    def _may_change_before_the_call(self, node: nodes.Node, env: _Env | None) -> bool:
        """Return whether a macro reads what a member is called on where it is called.

        The name it starts at, when the template gives it another value too,
        or a namespace attribute the template sets, through whichever name:
        then what it holds there is not what it holds here.
        """
        root = _root_of(node)
        if not isinstance(root, nodes.Name):
            return False
        if (record := _in_force(root.name, env)) is not None and (
            self._seen_from_the_call(root.name, record)
        ):
            return True
        member = _member_of(node)
        return (
            bool(self._outside_macro)
            and member is not None
            and member[0] is root
            and any(key == member[1].key for _through, key in self._namespace_sets)
            and self._holds_a_namespace(root.name, env)
        )

    def _holds_a_namespace(self, name: str, env: _Env | None) -> bool:
        """Return whether a name may hold a namespace the template writes, by whichever name."""
        return self._written_holder(nodes.Name(name, "load"), env) == _NAMESPACE

    def _written_holder(self, node: nodes.Node, env: _Env | None) -> str | None:
        """Return whether a value may be a mapping or namespace the template writes, and which.

        Followed through the names it is given, what it is picked from, and
        what hands its value on. A namespace wins: nothing of it is a method.
        So does a macro parameter a call may hand what is not known here
        (`_ANYTHING`).
        """
        found: str | None = None
        seen: set[int] = set()
        waiting = [(node, env)]
        while waiting:
            value, where = waiting.pop()
            if value is _BEYOND_THE_LIMIT or (
                isinstance(value, nodes.Name)
                and (record := _in_force(value.name, where)) is not None
                and self._unsettled.get(id(record)) is record
            ):
                return _ANYTHING
            if isinstance(value, nodes.Dict):
                found = _DICT
            elif isinstance(value, nodes.Call) and isinstance(value.node, nodes.Name):
                if value.node.name == _NAMESPACE:
                    return _NAMESPACE
                if value.node.name == _DICT:
                    found = _DICT
            if id(value) not in seen:
                seen.add(id(value))
                waiting.extend(self._stands_for(value, where))
        return found

    def _stands_for(
        self, value: nodes.Node, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what a value stands for one step on, with the names in force there.

        A name, what it is given, or each item of it for a loop. A member,
        `[...]` or `.get()`, what the container it picks from holds there:
        `f.inner`, `items[0]`, `f.get('inner', {})` and its default. A filter
        or function that hands its value on, like `| default({})`, what it
        is handed.
        """
        if isinstance(value, nodes.Name):
            return self._name_stands_for(value.name, env)
        if (member := _member_of(value)) is not None:
            holder, key, default = member
            # A copy: the list is kept in `_held` for the next time.
            held = list(self._held_under(holder, key.key, env))
            if default is not None and not _has_key(holder, key):
                held.append((default, env))
            return held
        if either := _either_of(value):
            return [(branch, env) for branch in either]
        return self._handed_back(value, env)

    def _handed_back(
        self, value: nodes.Node, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what a filter or function hands back of what it is handed.

        The value itself, like `| default({})`, or the item it picks, like
        `| first`. And the member `| attr('key')` picks.
        """
        if (
            isinstance(value, nodes.Filter)
            and value.name == _ATTR
            and value.node is not None
            and len(value.args) == 1
            and isinstance(key := _string(value.args[0]), str)
        ):
            return self._held_under(value.node, key, env)

        if (
            isinstance(value, nodes.Call)
            and isinstance(value.node, nodes.Getattr)
            and value.node.attr == _COPY
            and not value.args
        ):
            # `.copy()` of a mapping or a list: the same, again.
            return [(value.node.node, env)]

        if (handing := self._handing_on(value, env)) is None:
            return []
        entry, handed = handing
        parts = [(part, env) for part in handed]
        # What a spread hands it may be handed on too: `iif(c, **{...})`.
        parts.extend(
            held
            for spread in (value.dyn_args, value.dyn_kwargs)
            if spread is not None
            for held in self._held_under(spread, None, env)
        )
        if entry.hands in (Hands.VALUES, Hands.ITEMS):
            # A list of the values, or of the items (a mapping's keys), maybe
            # in another order: each as a list of its own, so a loop or
            # `[...]` over it gives any of them.
            return [
                (nodes.List([held]), held_in)
                for part, where in parts
                for held, held_in in self._held_under(
                    part, None, where, keys=entry.hands is Hands.ITEMS
                )
            ]
        if entry.hands not in _PLACE_PICKED:
            return parts
        return [
            held
            for part, where in parts
            for held in self._held_under(part, _PLACE_PICKED[entry.hands], where)
        ]

    def _mappings_handed(
        self, call: nodes.Call, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return the mappings a `dict()` or `namespace()` is handed to start from.

        `dict({...})`, spread: `dict(**{...})`, `dict(*[{...}])`, and the
        pairs of what is handed by position: `dict([('key', value)])`, each
        as a mapping of its own.
        """
        positional = [(argument, env) for argument in call.args]
        if call.dyn_args is not None:
            positional.extend(self._held_under(call.dyn_args, None, env))

        handed = list(positional)
        for argument, where in positional:
            handed.extend(
                (nodes.Dict([nodes.Pair(*pair.items)]), held_in)
                for pair, held_in in self._held_under(argument, None, where)
                if isinstance(pair, (nodes.List, nodes.Tuple)) and len(pair.items) == 2  # noqa: PLR2004
            )
        if call.dyn_kwargs is not None:
            handed.append((call.dyn_kwargs, env))
        return handed

    def _name_stands_for(
        self, name: str, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what a name stands for where it is in force: see `_stands_for`.

        A macro parameter stands for whatever a call or its default may
        hand it, literal or not, the default only where a call may leave
        it out.
        """
        record = _in_force(name, env)
        if record is None:
            return []
        if (handed := self._handed_to_parameters.get(id(record))) is not None and (
            handed[0] is record
        ):
            return handed[1]

        stands_for: list[tuple[nodes.Node, _Env | None]] = []
        for bound in record.bound:
            if bound.each is None:
                stands_for.append((bound.node, bound.env))
            else:
                stands_for.extend(
                    self._held_under(
                        bound.node, None, bound.env, keys=bound.each == "item"
                    )
                )
        return stands_for

    def _held_under(
        self,
        node: nodes.Node,
        key: str | int | None,
        env: _Env | None,
        *,
        keys: bool = False,
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what a container the template writes holds under a key.

        Under no key the reader can tell, like `[room]`, anything it holds,
        and so does a mapping under a key it works out. Each with the names
        in force where the container is written. With `keys`, the keys of
        a mapping instead, as a loop over it gives them.

        Kept per node, names in force and key: a name given a member of
        itself in both branches of an `if`, over and over, would otherwise
        be gone through once for every way there.
        """
        asked = (id(node), id(env), key, keys)
        if (known := self._held.get(asked)) is not None and known[0] is node:
            return known[1]
        if self._holding_depth >= _FOLLOWING_LIMIT:
            # A member of a member of ..., further than the reader follows:
            # it may hold anything. Not kept, so a shorter way there still
            # gets its own answer.
            return [(_BEYOND_THE_LIMIT, None)]

        # Asked again while working this out, it holds nothing more.
        self._held[asked] = (node, [])
        self._holding_depth += 1
        try:
            # Once per node and names in force: `t + t`, over and over, would
            # double the list each time.
            held = list(
                {
                    (id(value), id(where)): (value, where)
                    for value, where in self._look_under(node, key, env, keys=keys)
                }.values()
            )
        finally:
            self._holding_depth -= 1
        self._held[asked] = (node, held)
        return held

    def _held_in_written(
        self,
        value: nodes.Node,
        key: str | int | None,
        env: _Env | None,
        *,
        keys: bool,
    ) -> list[tuple[nodes.Node, _Env | None]] | None:
        """Return what a mapping or list written here holds under a key.

        `None` when it is neither. Lists joined with `+`, or repeated with
        `*`, hold the items of both sides, at any place.
        """
        if isinstance(value, nodes.Dict):
            return [
                (pair.key if keys else pair.value, env)
                for pair in value.items
                if key is None
                or not isinstance(pair.key, nodes.Const)
                or pair.key.value == key
            ]
        if isinstance(value, (nodes.List, nodes.Tuple)):
            return [(item, env) for item in _items_at(value.items, _Key(key))]
        if isinstance(value, (nodes.Add, nodes.Mul)) and not isinstance(key, str):
            return [
                held
                for side in (value.left, value.right)
                for held in self._held_under(side, None, env)
            ]
        return None

    def _look_under(
        self,
        node: nodes.Node,
        key: str | int | None,
        env: _Env | None,
        *,
        keys: bool,
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what a container holds under a key, worked out: see `_held_under`."""
        held: list[tuple[nodes.Node, _Env | None]] = []
        seen: set[int] = set()
        waiting = [(node, env)]
        while waiting:
            value, where = waiting.pop()
            if value is _BEYOND_THE_LIMIT:
                held.append((value, where))
            elif (
                written := self._held_in_written(value, key, where, keys=keys)
            ) is not None:
                held.extend(written)
            elif (
                isinstance(value, nodes.Call)
                and isinstance(value.node, nodes.Name)
                and value.node.name in _CONTAINER_FUNCTIONS
            ):
                given = [
                    (keyword.value, where)
                    for keyword in value.kwargs
                    if key is None or keyword.key == key
                ]
                held.extend(given)
                # A key given by keyword goes over what it starts from.
                if key is None or not given:
                    waiting.extend(self._mappings_handed(value, where))
            elif isinstance(value, nodes.Name) and id(value) not in seen:
                seen.add(id(value))
                waiting.extend(self._stands_for(value, where))
                # What `{% set ns.key = %}` gave the namespace since.
                if isinstance(key, str) and (
                    set_on := _set_on_namespace(
                        _namespace_named(value.name, where), key, where
                    )
                ):
                    held.extend((bound.node, bound.env) for bound in set_on.bound)
            elif id(value) not in seen:
                # `items[0][0]`, `(a if c else b)` or `a | default({})`:
                # what it may be.
                seen.add(id(value))
                waiting.extend(self._stands_for(value, where))
        return held

    def _note_call(self, node: nodes.Call, env: _Env | None) -> None:
        """Note what a call runs, from where the reader is.

        A name nothing gives a value, a macro of the template, one by a name
        a `set` handed it to (`_macro_given`), or the body of the call block
        that called the macro the reader is in.
        """
        callee = node.node
        self._callees.add(id(callee))
        if (as_function := _as_function_of(callee)) is not None:
            if macro := self._macro_named(as_function):
                self._runs_macro(macro, node, as_function=True)
            return
        if not isinstance(callee, nodes.Name):
            return

        name = callee.name
        if name == _CALLER:
            # Straight in the body of the macro: anywhere else, it may be
            # the `caller` of another.
            if self._macro_names and self._context == (
                "macro",
                self._macro_names[-1],
            ):
                self._call_caller.add(self._macro_names[-1])
        elif macro := self._macro_named(name):
            self._runs_macro(macro, node, as_function=name in self._function_aliases)
        # A name the template gives a value anywhere is left alone, even
        # where it is called before that: only what it never gives counts.
        elif (
            name not in self._local
            and name not in _GIVEN_BY_JINJA
            and not self._may_be_own(name, env)
        ):
            self._called.setdefault((self._context, name))
            if _may_look_up_anything(_global_read(name), name):
                self._may_look_up(f"{name}()")
            return

        # Called before the template gives it a value, the name is still
        # Home Assistant's, or an integration's, here: for the doubt. Also
        # a macro written further on, which the repairs still follow.
        if (
            name not in _GIVEN_BY_JINJA
            and not self._may_be_own(name, env)
            and _may_look_up_anything(_global_read(name), name)
        ):
            self._may_look_up(f"{name}()")

    def _read_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Note a bare name read right here, not called: `{{ x }}`, `x != off`.

        Like a call, only what the template never gives a value, and what
        neither Jinja nor the configuration gives one where it is read.
        `true`, `none` and the like are no names: Jinja reads them as
        constants.
        """
        if (
            not isinstance(node, nodes.Name)
            or node.ctx != "load"
            or id(node) in self._callees
        ):
            return

        name = node.name
        if (
            name in self._local
            or name in _GIVEN_BY_JINJA
            or name in _READ_FROM_JINJA
            or self._may_be_own(name, env)
        ):
            return
        self._read.setdefault((self._context, name))
        if name == _STATES and self._context[0] == _DEFAULT_CONTEXT:
            # A default is not read for what it looks up, so neither for
            # the state it picks, nor for how many it goes through.
            self._may_look_up("states in a default")
        if name == _STATES and id(node) not in self._states_naming_one:
            self._states_gone_through.setdefault(self._context)

    def _macro_given(self, value: nodes.Node) -> str | None:
        """Return the macro a `set` hands another name, if it hands one.

        `as_function` turns one into a function, and a plain name hands the
        macro itself over: `{% set run = m %}{{ run() }}` runs `m`. So does
        a name that was handed one before.
        """
        if (macro := _as_function_of(value)) is not None:
            return self._macro_named(macro)
        if not isinstance(value, nodes.Name):
            return None
        return self._macro_named(value.name)

    def _macro_named(self, name: str) -> str | None:
        """Return the macro a name runs, when nothing else could be meant by it.

        The macro by that name, or the one a `set` handed that name. Only
        for a name the template gives a value once: a parameter, a loop or
        another `set` by the same name may stand for something else where it
        is called, and then it runs no macro as far as this can tell. Not
        for a macro defined in a scope of its own either: outside of it, the
        name is Home Assistant's again.
        """
        if self._bindings[name] != 1 or name in self._scoped_macros:
            return None
        if name in self._macros:
            return name
        return self._aliases.get(name)

    def _runs_macro(
        self, name: str, call: nodes.Call, *, as_function: bool = False
    ) -> None:
        """Note a call of a macro: its body runs, and the defaults it leaves out.

        A call that spreads a list or a mapping into it may hand over any
        parameter, so then no default counts as left out. Neither do the
        parameters Jinja and Home Assistant hand over themselves: `caller`
        for a call block, `returns` for `as_function`.
        """
        runs = self._runs[self._context]
        runs.add(("macro", name))
        if call.dyn_args is not None or call.dyn_kwargs is not None:
            # Which defaults it leaves out, nobody can tell: any may run,
            # which only the doubt counts (`read`).
            # Not those Jinja and Home Assistant hand over themselves.
            handed_over = frozenset(
                parameter
                for parameter in _HANDED_OVER_BY_THE_CALLER
                if self._hands_over(parameter, call, as_function)
            )
            self._spread_into.append((self._context, name, handed_over))
            return

        handed = {keyword.key for keyword in call.kwargs}
        for macro in self._macros.get(name, []):
            first_default = len(macro.args) - len(macro.defaults)
            for position, parameter in enumerate(macro.args):
                if (
                    position >= first_default
                    and position >= len(call.args)
                    and parameter.name not in handed
                ):
                    default = (_DEFAULT_CONTEXT, name, parameter.name)
                    if parameter.name not in _HANDED_OVER_BY_THE_CALLER:
                        runs.add(default)
                    elif not self._hands_over(parameter.name, call, as_function):
                        # Neither a call block nor `as_function`: the default
                        # runs. Counted for the doubt only, as the repairs
                        # never read these.
                        self._runs_for_doubt[self._context].add(default)

    def _hands_over(self, parameter: str, call: nodes.Call, as_function: bool) -> bool:  # noqa: FBT001
        """Return whether a call hands `caller` or `returns` over: a call block, or `as_function`."""
        if parameter == _CALLER:
            return id(call) in self._block_calls
        return as_function

    def _hand_on(self, name: str, node: nodes.Call, env: _Env | None) -> None:
        """Read what is handed to a call of the template's or configuration's own."""
        use = _Use(_ENTITY, How.HANDED_ON, name, many=True, whole=True)
        for argument in [*node.args, *(keyword.value for keyword in node.kwargs)]:
            self._reference(argument, env, use)

    def _filter(self, node: nodes.Filter, env: _Env | None) -> Iterable[nodes.Node]:
        """Read a filter: a lookup, a select or a map that runs one, or not."""
        name = node.name
        if (lookup := LOOKUPS.get(name)) is not None and lookup.as_filter:
            return self._lookup(name, lookup, node.node, node, env)

        if name in _SELECTING_FILTERS and node.node is not None:
            self._select(node, env)
        elif name == _MAPPING_FILTER and node.node is not None:
            self._map(node, env)
        elif name in _SELECTING_BY_ATTRIBUTE:
            self._select_by_attribute(node, env)
        self._unknown_name_at(node)
        return node.iter_child_nodes()

    def _test(self, node: nodes.Test, env: _Env | None) -> Iterable[nodes.Node]:
        """Read a test: a lookup, a comparison, or neither."""
        name = node.name
        if (lookup := LOOKUPS.get(name)) is not None and lookup.as_test:
            return self._lookup(name, lookup, node.node, node, env)

        if node.args and name in _COMPARING_TESTS:
            self._compared(node.node, node.args[0], env)
        elif (
            _spread(node)
            and name in _COMPARING_TESTS
            and self._holds_entity_ids(node.node, env)
        ):
            # Held against what a spread hands it: `is eq(*wanted)`.
            self._doubt(_COMPARED, f"is {name}(*)")
        self._unknown_name_at(node)
        return node.iter_child_nodes()

    def _lookup(  # pylint: disable=too-many-arguments
        self,
        name: str,
        lookup: Lookup,
        in_front: nodes.Node | None,
        node: nodes.Call | nodes.Filter | nodes.Test,
        env: _Env | None,
    ) -> Iterable[nodes.Node]:
        """Read a lookup, and return its arguments, to be read for their own.

        Bound the way Python binds them: with an argument it does not take,
        or without one it needs, the call fails before it looks anything up.
        What it is handed with `*` or `**` may be what it looks up, unless
        what is written out already gives every parameter that looks up.
        """
        arguments = self._arguments(name, lookup, in_front, node)
        if _spread(node) and (
            lookup.arguments is not Arguments.NAMED
            or (arguments is not None and len(arguments) < len(lookup.takes))
        ):
            self._may_look_up(f"{name}(*...)")
        for argument, use in arguments or []:
            self._reference(argument, env, use)
        return node.iter_child_nodes()

    def _arguments(
        self,
        name: str,
        lookup: Lookup,
        in_front: nodes.Node | None,
        node: nodes.Call | nodes.Filter | nodes.Test,
    ) -> list[tuple[nodes.Node, _Use]] | None:
        """Return each argument that is looked up and how, or `None`.

        `None` when Python would refuse the call. With `*args` or `**kwargs`
        nobody can tell, so only what is written out is bound.
        """
        positional = [*([in_front] if in_front is not None else []), *node.args]
        loose = node.dyn_args is not None or node.dyn_kwargs is not None
        kinds = next(iter(lookup.takes.values()))
        one = _Use(kinds, How.LOOKED_UP, name, any_case=lookup.any_case)
        many = _Use(kinds, How.LOOKED_UP, name, any_case=lookup.any_case, many=True)

        if lookup.arguments is not Arguments.NAMED:
            if node.kwargs and not loose:
                return None
            if lookup.arguments is Arguments.EVERY:
                return [(argument, many) for argument in positional]
            if lookup.arguments is Arguments.DISTANCE:
                return [(argument, one) for argument in positional]
            return _closest_arguments(positional, in_front, one, many)

        bound = _bind(lookup, positional, node.kwargs, loose=loose)
        if bound is None:
            return None
        return [
            (bound[parameter], _Use(kinds, How.LOOKED_UP, name, lookup.any_case))
            for parameter, kinds in lookup.takes.items()
            if parameter in bound
        ]

    def _uses_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Note the filter or the test used right here, or a name read two steps deep.

        Filters and tests are Jinja's own registries, which no name of the
        template's hides. And what a lazy filter runs, where what it hands
        back is gone through, see `_gone_through`.
        """
        if isinstance(node, (nodes.Getattr, nodes.Getitem)):
            self._read_deep_at(node, env)
        elif isinstance(node, nodes.Test):
            self._tested.setdefault((self._context, node.name))
        elif isinstance(node, nodes.Filter):
            self._filtered.setdefault((self._context, node.name))
            if node.name in _CONSUMING_FILTERS and node.node is not None:
                self._gone_through(node.node)
        elif isinstance(node, nodes.Compare):
            for operand in self._reached_operands(node, env):
                if operand.op in _MEMBERSHIP_OPERATORS:
                    self._gone_through(operand.expr)
        elif isinstance(node, nodes.Call) and self._consumes_its_argument(node, env):
            self._gone_through(node.args[0])

    def _consumes_its_argument(self, node: nodes.Call, env: _Env | None) -> bool:
        """Return whether a call is Home Assistant's, going through its only argument.

        `max(x | map('states'))`. Not where the template or the configuration
        gives the name a value.
        """
        return (
            isinstance(node.node, nodes.Name)
            and node.node.name in _CONSUMING_FUNCTIONS
            and len(node.args) == 1
            and not node.kwargs
            and not _spread(node)
            and node.node.name not in self._local
            and not self._may_be_own(node.node.name, env)
        )

    def _gone_through(self, node: nodes.Node) -> None:
        """Note what the lazy filters a value is made with run, now it is gone through.

        By a filter or a function that goes through it, a loop over it, or
        `in` it. Each
        lazy filter in a row hands the question on to the one in front.
        Anywhere else, like written out as it is or `set` to a name, what
        they hold back never runs here.
        """
        while isinstance(node, nodes.Filter) and node.name in _LAZY_FILTERS:
            self._run_on_each_at(node)
            if node.node is None:
                return
            node = node.node

    def _run_on_each_at(self, node: nodes.Filter) -> None:
        """Note the filter or the test a filter runs on each item, by its name.

        `map('states')` runs the filter, `select('is_state', 'on')` and
        `selectattr('entity_id', 'is_state', 'on')` the test. Unless there
        is no item to run it on.
        """
        if node.node is not None and _is_empty(node.node):
            return

        if node.name == _MAPPING_FILTER and node.args:
            used, named = self._filtered, _string(node.args[0])
        elif node.name in _SELECTING_FILTERS and node.args:
            used, named = self._tested, _string(node.args[0])
        elif node.name in _SELECTING_BY_ATTRIBUTE and len(node.args) > 1:
            used, named = self._tested, _string(node.args[1])
        else:
            return

        if named is not None:
            used.setdefault((self._context, named))

    def _read_deep_at(
        self, node: nodes.Getattr | nodes.Getitem, env: _Env | None
    ) -> None:
        """Note a bare name read two steps deep, right here: `states.sensor.x`.

        Only the second step of a chain, so each chain is noted once. Not a
        name the template, the configuration or Jinja gives a value.
        """
        holder = node.node
        if not isinstance(holder, (nodes.Getattr, nodes.Getitem)):
            return
        if not isinstance(root := holder.node, nodes.Name):
            return

        name = root.name
        if (
            name in self._local
            or name in _GIVEN_BY_JINJA
            or self._may_be_own(name, env)
        ):
            return
        written = f"{name}{_step_written(holder)}{_step_written(node)}"
        self._read_deep.setdefault((self._context, written))

    def _numbers_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Note a state used as a number, right here: `states('sensor.x') > 20`.

        Only the state as it is, straight against a number written out.
        Anything in between may make it a number, or something else that
        does not raise: `| float`, `(states(x) or 0)`, a name that holds it.
        Each pair of a chain is its own: `0 < states(x) < 10` is two. Up to
        a pair that never holds: Python stops the chain there, see
        `_reached_operands`.
        """
        if isinstance(node, nodes.Compare):
            left = node.expr
            for operand in self._reached_operands(node, env):
                if (operator := _ORDERING_OPERATORS.get(operand.op)) is not None:
                    self._state_against_number(left, operator, operand.expr, env)
                left = operand.expr
        elif isinstance(node, nodes.BinExpr) and (
            operator := _ARITHMETIC_OPERATORS.get(type(node))
        ):
            self._state_against_number(node.left, operator, node.right, env)

    def _state_against_number(
        self, left: nodes.Node, operator: str, right: nodes.Node, env: _Env | None
    ) -> None:
        """Note a state on one side of an operator and a number on the other."""
        for state_side, number_side, number_first in (
            (left, right, False),
            (right, left, True),
        ):
            if (number := _number(number_side)) is None:
                continue
            if (state := self._bare_state(state_side, env)) is None:
                continue
            lookup, entity, literal = state
            used = StateAsNumber(
                lookup, entity, literal, operator, number, number_first=number_first
            )
            self._used_as_numbers.setdefault((self._context, used))

    def _compared_with_numbers_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Note a state held equal to a number or a boolean, right here.

        `states('sensor.x') == 5`, `!= true`, `in [1, 2]`, and the tests
        that do the same, like `is eq 5`. And `is_state('sensor.x', 5)`,
        called or as a test. Like `_numbers_at`: only the state as it is,
        straight against a value written out, and each pair of a chain up
        to where Python stops it, see `_reached_operands`.
        """
        if isinstance(node, nodes.Compare):
            left = node.expr
            for operand in self._reached_operands(node, env):
                self._state_held_to(left, operand.op, operand.expr, env)
                left = operand.expr
        elif isinstance(node, nodes.Test):
            if node.name == _IS_STATE:
                self._is_state_held_to(node, [node.node, *node.args], env)
            elif (
                node.name in _TESTS_AS_OPERATORS
                and len(node.args) == 1
                and not node.kwargs
                and not _spread(node)
            ):
                operator = _TESTS_AS_OPERATORS[node.name]
                self._state_held_to(node.node, operator, node.args[0], env)
        elif isinstance(node, nodes.Call) and _is_name(node.node, _IS_STATE):
            self._is_state_held_to(node, node.args, env)

    def _reached_operands(
        self, node: nodes.Compare, env: _Env | None
    ) -> list[nodes.Operand]:
        """Return the pairs of a chain Python gets to, with the names in force here.

        Up to and with the first pair that never holds: a pair of constants
        that does not, like `0 > 1`, or a state held equal to a number or a
        boolean, like `states(x) == 5`. `!=` and `not in` always hold, so
        the chain goes on after those. Every walk of the reader stops here,
        so what comes after is never read: it never runs.
        """
        return _live_operands(node, self._never_holds_in(env))

    def _never_holds_in(self, env: _Env | None) -> _NeverHolds:
        """Return the check for a pair of a chain that never holds, with these names."""

        def never_holds(left: nodes.Node, operator: str, right: nodes.Node) -> bool:
            return (
                operator not in _NEGATIVE_OPERATORS
                and self._held_to_number(left, operator, right, env) is not None
            )

        return never_holds

    def _state_held_to(
        self, left: nodes.Node, operator: str, right: nodes.Node, env: _Env | None
    ) -> None:
        """Note a state held equal to a number or a boolean, see `_held_to_number`."""
        if (compared := self._held_to_number(left, operator, right, env)) is not None:
            self._compared_with_numbers.setdefault((self._context, compared))

    def _held_to_number(
        self, left: nodes.Node, operator: str, right: nodes.Node, env: _Env | None
    ) -> StateComparedWithNumber | None:
        """Return a state on one side of `==` or `!=` and a number or a boolean on the other.

        Or a state in front of `in` or `not in`, and a list of only those
        behind it. A number in front of `in` the state raises instead.
        Notes nothing: `_reached_operands` asks this too.
        """
        if (written := _HOLDING_OPERATORS.get(operator)) is None:
            return None

        if operator in _MEMBERSHIP_OPERATORS:
            sides = [(left, _listed_numbers(right), False)]
        else:
            sides = [
                (left, _number_or_boolean(right), False),
                (right, _number_or_boolean(left), True),
            ]

        for state_side, value, value_first in sides:
            if value is None:
                continue
            if (state := self._bare_state(state_side, env)) is None:
                continue
            lookup, entity, literal = state
            return StateComparedWithNumber(
                lookup, entity, literal, written, value, value_first=value_first
            )
        return None

    def _is_state_held_to(
        self,
        node: nodes.Call | nodes.Test,
        positional: list[nodes.Node],
        env: _Env | None,
    ) -> None:
        """Note `is_state` holding a state to a number, a boolean, or a list of those.

        `StateExtension.is_state` holds the state to the value with `==`,
        and looks in it only when it is a list: a tuple is never in it
        either. Called, only Home Assistant's own, like `_bare_state`; a
        test is Jinja's own registry, which no name of the template's hides.
        """
        if _spread(node):
            return

        called = isinstance(node, nodes.Call)
        if called and (
            _IS_STATE in self._local or not self._is_home_assistants(_IS_STATE, env)
        ):
            return

        bound = _bind(LOOKUPS[_IS_STATE], positional, node.kwargs, loose=False)
        if bound is None:
            return

        held_to = bound[_STATE_PARAMETER]
        value = _number_or_boolean(held_to) or _listed_numbers(held_to)
        if value is None:
            return

        lookup = StateLookup.IS_STATE if called else StateLookup.IS_STATE_TESTED
        compared = StateComparedWithNumber(
            lookup, *_handed_entity(bound[_ENTITY_ID]), "", value
        )
        self._compared_with_numbers.setdefault((self._context, compared))

    def _bare_state(
        self, node: nodes.Node, env: _Env | None
    ) -> tuple[StateLookup, str, bool] | None:
        """Return how an expression gets the state of an entity as text, or `None`.

        `states(...)` and `... | states` always give text, `unknown` for an
        entity that is not there (`AllStates.__call__`, states.py), also
        `rounded` and `with_unit`. For `.state`, see `_state_member`. Only
        where `states` is Home Assistant's: not where the template or the
        configuration gives the name a value. A call Python would refuse
        raises before anything is compared, so it is no state.
        """
        if _STATES in self._local or not self._is_home_assistants(_STATES, env):
            return None

        lookup = LOOKUPS[_STATES]
        if isinstance(node, nodes.Call) and _is_name(node.node, _STATES):
            if _bind(lookup, node.args, node.kwargs, loose=_spread(node)) is None:
                return None
            handed = node.args[0] if node.args else _keyword(node.kwargs, _ENTITY_ID)
            return (StateLookup.CALLED, *_handed_entity(handed))

        if isinstance(node, nodes.Filter) and node.name == _STATES and node.node:
            positional = [node.node, *node.args]
            if _bind(lookup, positional, node.kwargs, loose=_spread(node)) is None:
                return None
            return (StateLookup.FILTERED, *_handed_entity(node.node))

        return _state_member(node)

    def _select(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `select` and `reject`: a test run on each item in front."""
        test = _string(node.args[0]) if node.args else None
        if test is None:
            return

        if (lookup := LOOKUPS.get(test)) is not None and lookup.as_test:
            self._run_on_each(test, lookup, node, env)
        elif test not in _COMPARING_TESTS or not self._holds_entity_ids(node.node, env):
            return
        elif len(node.args) > 1:
            self._reference(node.args[1], env, _COMPARED)
        elif _spread(node):
            # What is held against them, a spread hands it: `*wanted`.
            self._doubt(_COMPARED, f"| {node.name}(*)")

    def _map(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `map('states')` and the like: a lookup run on each item."""
        mapped = _string(node.args[0]) if node.args else None
        if mapped is None:
            return

        if (lookup := LOOKUPS.get(mapped)) is not None and lookup.as_filter:
            self._run_on_each(mapped, lookup, node, env)

    def _run_on_each(
        self, name: str, lookup: Lookup, node: nodes.Filter, env: _Env | None
    ) -> None:
        """Read a lookup `select` or `map` runs on each item in front.

        Jinja calls it with the item and the rest of the arguments, so it is
        bound the way that call is: `select('is_state')` lacks the state and
        runs nothing, `map('expand', 'group.extra')` expands both.
        """
        if _is_empty(node.node):
            # Run on no item at all, it never runs.
            return

        each_item = nodes.Filter(
            node.node, name, node.args[1:], node.kwargs, node.dyn_args, node.dyn_kwargs
        )
        for argument, use in self._arguments(name, lookup, node.node, each_item) or []:
            if argument is node.node:
                self._reference(argument, env, _with_step(use, _Pick.ANY))
            else:
                self._reference(argument, env, use)

    def _select_by_attribute(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `selectattr('entity_id', 'eq', ...)` on anything at all.

        The attribute is the entity ID of each item, or the members of a
        group. `contains` on the entity ID itself asks for a piece of text,
        on the members whether one is among them.
        """
        if len(node.args) < 2:  # noqa: PLR2004
            return

        attribute, test = _string(node.args[0]), _string(node.args[1])
        compared = (attribute == _ENTITY_ID and test in _COMPARING_TESTS) or (
            attribute in _MEMBERS and test == _CONTAINS_TEST
        )
        if compared and len(node.args) >= 3:  # noqa: PLR2004
            self._reference(node.args[2], env, _COMPARED)
        elif compared and _spread(node):
            # What is held against it, a spread hands it: `*wanted`.
            self._doubt(_COMPARED, f"| {node.name}(*)")
        elif attribute is None and (test in _COMPARING_TESTS or test == _CONTAINS_TEST):
            # The attribute is worked out when it renders: it may be the
            # entity ID, so what is held against it is a doubt.
            self._doubt(_COMPARED, f"| {node.name}(attribute worked out)")

    def _compare(self, node: nodes.Compare, env: _Env | None) -> None:
        """Read each `==`, `!=`, `in` and `not in` of a comparison.

        Jinja chains them like Python: `a == b == c` is `a == b and b == c`.
        """
        left = node.expr
        for operand in node.ops:
            if operand.op in _COMPARING_OPERATORS:
                self._compared(left, operand.expr, env)
            left = operand.expr

    def _compares_entity_ids(self, node: nodes.Compare, env: _Env | None) -> bool:
        """Return whether a comparison holds something against what holds entity IDs."""
        left = node.expr
        for operand in node.ops:
            if operand.op in _COMPARING_OPERATORS and (
                self._holds_entity_ids(left, env)
                or self._holds_entity_ids(operand.expr, env)
            ):
                return True
            left = operand.expr
        return False

    def _compared(self, left: nodes.Node, right: nodes.Node, env: _Env | None) -> None:
        """Read two sides held against each other, either way around."""
        if self._holds_entity_ids(left, env):
            self._reference(right, env, _COMPARED)
        if self._holds_entity_ids(right, env):
            self._reference(left, env, _COMPARED)

    def _holds_entity_ids(self, node: nodes.Node, env: _Env | None) -> bool:
        """Return whether an expression holds an entity ID, or a list of them.

        What is kept under `entity_id`, anywhere: the trigger, `this`, a
        state, the data of an event. The attributes that list entities,
        however they are read. And what the lookups that list entities
        return. Not a payload, not an event type: a literal held against
        those is whatever its sender meant.
        """
        if isinstance(node, nodes.Getattr):
            return node.attr in _ENTITY_ID_ATTRIBUTES
        if isinstance(node, nodes.Getitem):
            return _string(node.arg) in _ENTITY_ID_ATTRIBUTES

        if isinstance(node, (nodes.Call, nodes.Filter)):
            return self._returns_entity_ids(node, env)

        if isinstance(node, nodes.Name):
            bound = _bound_to(node.name, env) or ()
            self._spend_a_follow()
            return any(self._holds_entity_ids(each.node, each.env) for each in bound)

        return False

    def _returns_entity_ids(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, node: nodes.Call | nodes.Filter, env: _Env | None
    ) -> bool:
        """Return whether a call or a filter gives entity IDs back."""
        if isinstance(node, nodes.Call):
            if not isinstance(node.node, nodes.Name) or not self._is_home_assistants(
                node.node.name, env
            ):
                return False
            # Called, the entity comes first; as a filter, it is in front.
            name, after_the_entity = node.node.name, node.args[1:]
        else:
            name, after_the_entity = node.name, node.args

        if name == _STATE_ATTR:
            attribute = (
                after_the_entity[0]
                if after_the_entity
                else _keyword(node.kwargs, "name")
            )
            return _string(attribute) in _ENTITY_ID_ATTRIBUTES

        if (lookup := LOOKUPS.get(name)) is not None:
            offered = (
                lookup.as_function if isinstance(node, nodes.Call) else lookup.as_filter
            )
            return offered and lookup.gives_entity_ids

        if not isinstance(node, nodes.Filter):
            return False
        if name == _MAPPING_FILTER:
            mapped = _string(_keyword(node.kwargs, "attribute"))
            return mapped in _ENTITY_ID_ATTRIBUTES or mapped in _MEMBERS
        if (handing := HANDING_ON.get(name)) is not None and handing.as_filter:
            return node.node is not None and self._holds_entity_ids(node.node, env)
        return False

    def _states_object(
        self, node: nodes.Getattr | nodes.Getitem, env: _Env | None
    ) -> Iterable[nodes.Node]:
        """Read `states.light.kitchen`, `states['light.kitchen']` and the like.

        `AllStates.__getattr__` takes a name without a dot for a domain, and
        one with a dot for an entity ID; `DomainStates.__getattr__` takes
        the object ID (states.py). Subscripting is the same. An invalid
        domain raises, so it looks nothing up.
        """
        states_is_home_assistants = self._is_home_assistants(_STATES, env)
        if (
            isinstance(node, nodes.Getitem)
            and _is_name(node.node, _STATES)
            and states_is_home_assistants
        ):
            # `states['light']` is a whole domain, like `states.light`, and
            # so is `states['li' ~ 'ght']`.
            key = (
                node.arg.value
                if isinstance(node.arg, nodes.Const)
                else _folded(node.arg)
            )
            if not (isinstance(key, str) and "." not in key):
                self._states_naming_one.add(id(node.node))
            self._reference(node.arg, env, _STATES_SUBSCRIPT)
            return [node.node, node.arg]

        if (
            states_is_home_assistants
            and (entity_id := _spelled_out_entity_id(node)) is not None
        ):
            self._states_naming_one.add(id(node.node.node))  # type: ignore[attr-defined]
            self._found(entity_id, None, _STATES_OBJECT)
        elif states_is_home_assistants and _is_worked_out_on_a_domain(node):
            self._states_naming_one.add(id(node.node.node))  # type: ignore[attr-defined]
            self._worked_out(_STATES_OBJECT)
            self._doubt(_STATES_OBJECT, _DOMAIN_WORKED_OUT)

        return node.iter_child_nodes()

    # References: where a value is used as what the lookup looks up.

    def _reference(self, node: nodes.Node, env: _Env | None, use: _Use) -> None:
        """Find the literals an expression may be, used the way `use` says.

        Through lists, mappings, names, ternaries, members, and whatever
        hands a value on (`HANDING_ON`). What the expression looks up itself
        is not read here: whoever calls this reads the expression too.
        """
        if isinstance(node, nodes.Name):
            self._name(node.name, env, use)
            return

        if self._literal(node, env, use):
            return

        # `+` and `*` join or repeat a list written here, or make text of
        # anything else: `'light.' + suffix`, `'light.kitchen' * 1`. Their
        # items are still read, as before.
        if isinstance(node, (nodes.Add, nodes.Mul)) and not any(
            isinstance(side, (nodes.List, nodes.Tuple))
            for side in (node.left, node.right)
        ):
            self._doubt_value(node, env, use)
        # A slice of text is text, `'xlight.a'[1:]`, which is not read
        # (yet): its items are characters.
        elif self._slices_text(node, env):
            self._doubt(use, "a slice of text")

        parts = self._passed_on(node, env, use)
        if not parts:
            self._worked_out(use)
            self._doubt_value(node, env, use)
        inside = self._branches_inside(node, env)
        for part, part_use in parts:
            self._reference(part, inside.get(id(part), env), part_use)

    def _slices_text(self, node: nodes.Node, env: _Env | None) -> bool:
        """Return whether a value may be a slice of text: `'xlight.a'[1:]`.

        Also of text a name holds, `{% set t = 'xlight.a' %}{{ t[1:] }}`:
        followed, the name hands on its characters, not the slice. Followed
        further than the limit, it may be text too.
        """
        if not (isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Slice)):
            return False

        waiting = [(node.node, env)]
        seen: set[tuple[int, int]] = set()
        for _ in range(_FOLLOWING_LIMIT):
            if not waiting:
                return False
            sliced, where = waiting.pop()
            if (id(sliced), id(where)) in seen:
                continue
            seen.add((id(sliced), id(where)))

            if _is_text(sliced) or sliced is _BEYOND_THE_LIMIT:
                return True
            waiting.extend(self._stands_for(sliced, where))

        return bool(waiting)

    def _worked_out(self, use: _Use) -> None:
        """Note an entity looked up by a value only rendering tells.

        Like `states('sensor.' ~ room)`, or `expand(area_entities('x'))`:
        which entity that is, nobody can say from the text.
        """
        if use.how is How.LOOKED_UP and Kind.ENTITY_ID in use.kinds:
            self._entities_worked_out.setdefault((self._context, use.lookup))

    def _doubt_value(self, node: nodes.Node, env: _Env | None, use: _Use) -> None:
        """Note a value the reader does not follow, unless it names nothing.

        Written out, the things a lookup of Home Assistant hands back are no
        such value: `area_entities('Kitchen')` is the kitchen, and whether
        its own argument is known, the lookup says. Nor is anything that
        gives back a number or a boolean, like `x | int` or `x > 3`: see
        `_NODES` and the tables of filters and functions.
        """
        if (
            use.how is How.WRITTEN
            and _hands_back_things(node)
            and not self._own_lookup_at(node, env)
        ):
            return
        if self._names_nothing(node, env):
            return
        self._doubt(use, _construct_of(node))

    def _own_lookup_at(self, node: nodes.Node, env: _Env | None) -> bool:
        """Return whether a call of a lookup's name is the template's own, like a macro named `area_entities`."""
        while isinstance(node, nodes.Filter) and _picks_or_orders(node):
            node = node.node
        return (
            isinstance(node, nodes.Call)
            and isinstance(node.node, nodes.Name)
            and not self._is_home_assistants(node.node.name, env)
        )

    def _names_nothing(self, node: nodes.Node, env: _Env | None) -> bool:
        """Return whether a value cannot name anything, whatever it is handed."""
        if isinstance(node, nodes.Filter):
            return _filter_read(node.name) is _Read.NAMES_NOTHING
        if isinstance(node, nodes.Call):
            callee = node.node
            return (
                isinstance(callee, nodes.Name)
                and self._is_home_assistants(callee.name, env)
                and _global_read(callee.name) is _Read.NAMES_NOTHING
            )
        return _NODES.get(type(node)) is _Read.NAMES_NOTHING

    def _doubt(self, use: _Use, construct: str) -> None:
        """Note a part whose value reading cannot tell, used the way `use` says."""
        self._note_doubt(Doubt(use.how, use.kinds, construct))

    def _may_look_up(self, construct: str) -> None:
        """Note a part that may look up what nobody can tell from here.

        A filter, test or function the reader does not know, or a template
        it runs that is not read here.
        """
        self._note_doubt(Doubt(How.LOOKED_UP, _ANY_THING, construct))

    def _note_doubt(self, doubt: Doubt) -> None:
        """Note a doubt where the reader is, and for every follow it is in."""
        self._doubts.setdefault((self._context, doubt))
        for collected in self._collecting_doubts:
            collected.setdefault(doubt)

    def _literal(self, node: nodes.Node, env: _Env | None, use: _Use) -> bool:
        """Read a literal written here, or the part of it `use.path` takes.

        Returns whether the node was one.
        """
        if use.path:
            parts = _parts_at(node, use.path[0])
            if parts is None:
                # A part of text is a character, which no lookup finds.
                return isinstance(node, nodes.Const) or _folded(node) is not None

            rest = replace(use, path=use.path[1:])
            if (hidden := _hides_parts(node, use.path[0])) is not None:
                # Not followed for the repairs; what it may hold there is a
                # doubt.
                self._doubt(rest, hidden)
            for part in parts:
                self._reference(part, env, rest)
            return True

        if isinstance(node, nodes.Const):
            if isinstance(node.value, str):
                self._found(node.value, self._spans.get(id(node)), use)
            return True

        if isinstance(node, (nodes.List, nodes.Tuple, nodes.Dict)):
            self._container(node, env, use)
            return True

        if (folded := _folded(node)) is not None:
            self._found(folded, None, use)
            return True

        return False

    def _container(
        self, node: nodes.List | nodes.Tuple | nodes.Dict, env: _Env | None, use: _Use
    ) -> None:
        """Read a list or a mapping written here, used as a whole."""
        if isinstance(node, (nodes.List, nodes.Tuple)):
            if use.many:
                for item in node.items:
                    self._reference(item, env, use)
            return

        # A lookup goes over a mapping by its keys. Written out or handed on,
        # all of it goes.
        for pair in _kept_pairs(node):
            if use.many:
                self._reference(pair.key, env, use)
            if use.whole and not _names_a_file(pair.key):
                self._reference(pair.value, env, use)

    def _passed_on(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, node: nodes.Node, env: _Env | None, use: _Use
    ) -> list[tuple[nodes.Node, _Use]]:
        """Return the parts of an expression its value is made of, and their use.

        A ternary and `or` are any of their branches; a member is a part of
        what it is a member of; a filter or function in `HANDING_ON` hands
        on what its entry says. Anything else hands on nothing.
        """
        if isinstance(node, nodes.CondExpr):
            return [(branch, use) for branch in _branches(node)]

        if isinstance(node, (nodes.And, nodes.Or)):
            return [(operand, use) for operand in _operands(node)]

        if isinstance(node, (nodes.Add, nodes.Mul)):
            # Lists joined or repeated. Text joined is folded, or is a piece.
            return [
                *_as_items(node.left, use, _Pick.ANY),
                *_as_items(node.right, use, _Pick.ANY),
            ]

        if isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Slice):
            return _as_items(node.node, use, _Pick.ANY)

        if (member := _member_of(node)) is not None:
            container, key, default = member
            steps: list[_Step] = [key]
            if (name := _key_name(node)) is not None:
                steps = _steps_at(_in_force(name, env) or name, self._told_at(env), key)
            parts = [(container, _with_step(use, step)) for step in steps]
            if default is not None and not all(
                isinstance(step, _Key) and _has_key(container, step) for step in steps
            ):
                parts.append((default, use))
            return parts

        if (handing := self._handing_on(node, env)) is not None:
            return self._handed_on(node, *handing, use)

        return []

    def _handed_on(
        self, node: nodes.Node, entry: HandingOn, handed: list[nodes.Node], use: _Use
    ) -> list[tuple[nodes.Node, _Use]]:
        """Return the parts a filter, function or method hands on: `_passed_on`."""
        if _spread(node):
            # Which of its arguments it hands on, nobody can tell.
            self._doubt(use, f"{_construct_of(node)}(*...)")
        if isinstance(node, nodes.Filter) and node.name in _GROUPING_FILTERS:
            # Its items are lists of the items handed: picked from as the
            # items themselves, `| first` gives a list, not one.
            self._doubt(use, f"| {node.name}")
        if entry is HANDING_ON[_COMBINE] and use.path:
            handed = _combined_from(handed, use.path[0], node)
        return [passed for part in handed for passed in _handed(entry.hands, part, use)]

    def _handing_on(
        self, node: nodes.Node, env: _Env | None
    ) -> tuple[HandingOn, list[nodes.Node]] | None:
        """Return the entry of a filter, function or method that hands a value on.

        And what it is handed, bound the way its entry says. `None` for
        anything else.
        """
        if isinstance(node, nodes.Filter):
            entry = HANDING_ON.get(node.name)
            if entry is None or not entry.as_filter or node.node is None:
                return None
            positional = [node.node, *node.args]

        elif isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
            name = node.node.name
            entry = HANDING_ON.get(name)
            if (
                entry is None
                or not entry.as_function
                or not self._is_home_assistants(name, env)
            ):
                return None
            positional = list(node.args)

        elif (
            isinstance(node, nodes.Call)
            and isinstance(node.node, nodes.Getattr)
            and not node.args
        ):
            entry = METHODS.get(node.node.attr)
            if entry is None:
                return None
            positional = [node.node.node]

        else:
            return None

        return entry, _bound_for(entry, positional, node.kwargs)

    def _name(self, name: str, env: _Env | None, use: _Use) -> None:
        """Follow a name to what it stands for, or leave it to the renderer."""
        step = use.path[0] if use.path else None
        if isinstance(step, _Key) and isinstance(step.key, str):
            # What was set on the namespace since, through whichever name:
            # another name for the same namespace too, so any write of the
            # key counts.
            namespace = _namespace_named(name, env)
            if (
                self._outside_macro
                and any(
                    key == step.key for _written_through, key in self._namespace_sets
                )
                and self._holds_a_namespace(name, env)
            ):
                self._doubt(replace(use, path=use.path[1:]), _SEEN_FROM_THE_CALL)
            set_on = _set_on_namespace(namespace, step.key, env)
            if set_on is not None:
                # Set in an earlier turn of a loop, the key was another one:
                # the branches here say nothing about it.
                self._follow_record(set_on, replace(use, path=use.path[1:]), ())
                return

        record = _in_force(name, env)
        if record is not None:
            self._follow_record(record, use, self._told_at(env))
            if self._seen_from_the_call(name, record):
                self._doubt(use, _SEEN_FROM_THE_CALL)
            if not record.open:
                return

        if self._in_macro and name in self._local:
            self._doubt(use, _SEEN_FROM_THE_CALL)
            return

        # Left to whoever renders it, with the part of its value that is used.
        finding = Finding(
            name,
            use.kinds,
            use.how,
            use.lookup,
            None,
            use.any_case,
            use.path,
            use.many,
            use.whole,
            use.person,
        )
        if use.paired:
            self._gathered[finding, True] = None
            return

        self._names.setdefault((name, use), finding)

    def _seen_from_the_call(self, name: str, record: _Env) -> bool:
        """Return whether a macro reads a name given outside it, and given again.

        A macro sees the names where it is called: one the template gives
        another value later may hold that one there.
        """
        return (
            bool(self._outside_macro)
            and self._bindings[name] > 1
            and _in_force(name, self._outside_macro[-1]) is record
        )

    def _told_at(self, env: _Env | None) -> tuple[_Told, ...]:
        """Return what the branches around a part say about the keys used in it.

        Those around where it is written, and those the reader came through
        to get there: a name used in a branch was given its value before it.
        """
        if env is None or not env.told:
            return self._told
        return tuple(dict.fromkeys((*self._told, *env.told)))

    def _follow_record(self, record: _Env, use: _Use, told: tuple[_Told, ...]) -> None:
        """Read what a name stands for where it is in force, doubts included."""
        before, self._told = self._told, told
        try:
            for each in record.bound:
                self._follow(each, use)
        finally:
            self._told = before
        if record.unknown is not None:
            self._doubt(use, record.unknown)

    def _follow(self, bound: _Bound, use: _Use) -> None:
        """Read what a name stands for, used the way `use` says.

        Each binding is followed once per use and depth: a name given again
        and again from itself (`{% set lamps = lamps + lamps %}`) is gone
        over once per `set`, not once per way to it. No further than
        `_FOLLOWING_LIMIT` names deep; past that, nothing is found, and that
        is a doubt. Where
        each way to a binding is used another way, that does not bound the
        ways: the budget of the read does. And once per way the branches it
        is read in differ in what they say about a key, up to `_WAYS_TOLD`.
        """
        if self._following >= _FOLLOWING_LIMIT:
            self._doubt(use, _TOO_DEEP)
            return
        if told := self._told:
            ways = self._ways_told[bound, use, self._following]
            if told in ways or len(ways) < _WAYS_TOLD:
                ways.add(told)
            else:
                told = ()

        key = (id(bound), use, self._following, told)
        if key in self._followed:
            # Followed before, maybe from a macro no call runs: its doubts
            # hold here too.
            for doubt in self._doubts_of_follow.get(key, ()):
                self._note_doubt(doubt)
            return
        # Kept, so no other binding is given its `id` while this one counts.
        self._followed[key] = bound
        self._spend_a_follow()
        self._collecting_doubts.append(collected := {})

        uses = [use]
        if bound.each == "item":
            uses = [_with_step(use, _Pick.ANY)]
        elif bound.each == "value":
            steps: list[_Step] = [_Pick.VALUE]
            if bound.key is not None:
                steps = _steps_at(bound.key, told, _Pick.VALUE)
            uses = [_with_step(use, step) for step in steps]

        self._following += 1
        before, self._told = self._told, told
        try:
            for each in uses:
                self._reference(bound.node, bound.env, each)
        finally:
            self._told = before
            self._following -= 1
            self._collecting_doubts.pop()
            self._doubts_of_follow[key] = tuple(collected)

    def _spend_a_follow(self) -> None:
        """Count one follow of a name, and give up on the template past its budget.

        Given up on as a whole: what was found so far is not all of it, and
        a part of a reading must not pass for all of it.
        """
        self._follows_left -= 1
        if self._follows_left < 0:
            msg = "following its names takes more than its budget"
            raise _CouldNotRead(Unread.TOO_MUCH_WORK, msg)

    def _found(self, value: str, span: Span | None, use: _Use) -> None:
        """Note one value a template names."""
        if use.lookup == _STATES_SUBSCRIPT.lookup and "." not in value:
            # `states['light']` is the light domain, not a lookup by itself.
            return

        finding = Finding(
            value, use.kinds, use.how, use.lookup, span, use.any_case, person=use.person
        )
        if use.paired:
            self._gathered[finding, False] = None
            return

        target = self._written if use.how is How.WRITTEN else self._findings
        target.setdefault(
            (value, span, use.kinds, use.how, use.lookup, use.person), finding
        )

    # Pairs: an entity with an attribute it reads, or a state held against it.

    def _pair_up(
        self,
        entity: nodes.Node | str,
        env: _Env | None,
        use: _Use,
        half: _Half,
        guards: frozenset[_Guard] | None = None,
    ) -> None:
        """Note the pairs of the entities an expression may be with the other half.

        `guards` are those of the branches around where the other half is
        read, when that is not where the entity is; by default, those
        around `env`.
        """
        target = self._attribute_pairs if half.attribute else self._state_pairs
        listed = () if half.attribute else tuple(value for value, _span in half.values)
        if guards is None:
            guards = _guards_at(env)
        for found, named in self._entities_paired(entity, env, use):
            for value, span in half.values:
                target.setdefault(
                    Pair(
                        found,
                        named,
                        value,
                        span,
                        half.negative,
                        listed,
                        half.probed,
                        guards,
                    )
                )

    def _entities_paired(
        self, entity: nodes.Node | str, env: _Env | None, use: _Use
    ) -> tuple[tuple[Finding, bool], ...]:
        """Return the entities an expression may be, each with whether it is a name.

        Followed once for every way an expression is written, not once for
        every pair made with it: a name checked a thousand times over would
        otherwise be followed a thousand times, and take the budget of the
        whole read with it. The other half is not part of the question, so
        `'on'` here and `'off'` there ask the same.
        """
        written = entity.name if isinstance(entity, nodes.Name) else entity
        # In a macro a name the template gives a value is not left to whoever
        # renders it, see `_name`, so what is found there is kept apart.
        key = (
            written if isinstance(written, str) else id(written),
            id(env),
            use,
            bool(self._in_macro),
        )
        if (known := self._entities_of.get(key)) is not None:
            return known[1]

        # Followed apart from everything else: a binding the entity reader
        # went by already has to be gone by again, for what it leads to.
        gathered, self._gathered = self._gathered, {}
        followed, self._followed = self._followed, {}
        doubts_of_follow, self._doubts_of_follow = self._doubts_of_follow, {}
        following, self._following = self._following, 0
        try:
            if isinstance(entity, str):
                self._found(entity, None, use)
            else:
                self._reference(entity, env, use)
            found = tuple(self._gathered)
        finally:
            self._gathered = gathered
            self._followed = followed
            self._doubts_of_follow = doubts_of_follow
            self._following = following

        # Kept with what was asked, so nothing else is given its `id`.
        self._entities_of[key] = ((entity, env), found)
        return found

    def _pairs_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Read one part of an expression for the pairs it makes.

        A `not` is only counted here, for what stands right behind it: Jinja
        reads it before what it turns around. A `not` whose outcome is
        compared or tested is taken as written, without it: what it is held
        to may turn it back, as in `(not is_state(...)) == false`.

        What turns around an `and` or an `or` turns around both sides, the
        way `not (a and b)` is `not a or not b`. What turns around a ternary
        turns around both branches, never the test that picks one.
        """
        if isinstance(node, nodes.Not):
            if id(node) not in self._compared_outcomes:
                self._negations[id(node.node)] = self._negations.get(id(node), 0) + 1
        elif isinstance(node, (nodes.And, nodes.Or, nodes.CondExpr)):
            self._negations_handed_on(node)
        elif isinstance(node, nodes.Compare):
            self._outcomes_compared(
                [node.expr, *(operand.expr for operand in node.ops)]
            )
            self._held_to_a_boolean(node)
            self._states_compared(node, env)
        elif isinstance(node, nodes.Test):
            self._outcomes_compared([node.node, *node.args])
            self._tested_for_a_boolean(node)
            self._paired_by_lookup(node, env)
            self._state_tested(node, env)
        elif isinstance(node, nodes.Call):
            self._paired_by_lookup(node, env)
            self._attribute_got(node, env)
        elif isinstance(node, nodes.Filter):
            self._paired_by_lookup(node, env)
        elif isinstance(node, (nodes.Getattr, nodes.Getitem)):
            self._attribute_read(node, env)

    def _negations_handed_on(self, node: nodes.And | nodes.Or | nodes.CondExpr) -> None:
        """Hand the turns of an `and`, an `or` or a ternary on to what it is made of.

        Set, not added: only the parent stands right in front of a part, so
        nothing else counts turns for it. And a part read twice keeps the
        same count, where adding would turn it back on the second read.
        """
        if not (turns := self._negations.get(id(node))):
            return

        if isinstance(node, nodes.CondExpr):
            parts = [node.expr1, node.expr2]
        else:
            parts = [node.left, node.right]
        for part in parts:
            if part is not None:
                self._negations[id(part)] = turns

    def _outcomes_compared(self, operands: Iterable[nodes.Node]) -> None:
        """Note the `not` among what a comparison or a test holds against something."""
        self._compared_outcomes.update(
            id(operand) for operand in operands if isinstance(operand, nodes.Not)
        )

    def _held_to_a_boolean(self, node: nodes.Compare) -> None:
        """Count the turns of a `not` held to `true` or `false` with `==` or `!=`.

        `(not is_state(...)) == true` still turns it around; `== false` and
        `!= true` turn it back. Held to anything else, nobody can tell, and
        it stays as written.
        """
        if len(node.ops) != 1 or node.ops[0].op not in _EQUALITY_OPERATORS:
            return

        operator, other = node.ops[0].op, node.ops[0].expr
        for turned, held_to in ((node.expr, other), (other, node.expr)):
            self._turned_by_a_boolean(node, turned, held_to, operator)

    def _tested_for_a_boolean(self, node: nodes.Test) -> None:
        """Count the turns of a `not` tested with `is true`, `is false`, `is eq true`."""
        if node.kwargs or _spread(node):
            return

        if node.name in _BOOLEAN_TESTS and not node.args:
            held_to: nodes.Node = nodes.Const(node.name == "true")
            operator = "eq"
        elif node.name in _TESTS_AS_OPERATORS and len(node.args) == 1:
            held_to = node.args[0]
            operator = _TESTS_AS_OPERATORS[node.name]
        else:
            return

        if operator in _EQUALITY_OPERATORS:
            self._turned_by_a_boolean(node, node.node, held_to, operator)

    def _turned_by_a_boolean(
        self, node: nodes.Node, turned: nodes.Node, held_to: nodes.Node, operator: str
    ) -> None:
        """Count the turns of what is held to `true` or `false`, a `not` in front too.

        `is_state(...) == false` holds the state to not be it, the same as a
        `not` in front does.
        """
        if not isinstance(held_to, nodes.Const) or not isinstance(held_to.value, bool):
            return

        turns = (
            self._negations.get(id(node), 0)
            + (not held_to.value)
            + (operator in _NEGATIVE_OPERATORS)
        )
        if isinstance(turned, nodes.Not):
            turned, turns = turned.node, turns + 1

        self._negations[id(turned)] = turns

    def _negated(self, node: nodes.Node) -> bool:
        """Return whether a `not` turns an expression around: one, or three."""
        return self._negations.get(id(node), 0) % 2 == 1

    def _paired_by_lookup(
        self, node: nodes.Call | nodes.Filter | nodes.Test, env: _Env | None
    ) -> None:
        """Read `is_state`, `state_attr` and the like, called, as a filter or a test.

        Called, only Home Assistant's own; filters and tests are Jinja's own
        registries, which no name of the template's hides.
        """
        if isinstance(node, nodes.Filter) and (
            node.name in _SELECTING_FILTERS or node.name == _MAPPING_FILTER
        ):
            self._paired_on_each(node, env)
            return

        if isinstance(node, nodes.Call):
            if not isinstance(node.node, nodes.Name):
                return
            name = node.node.name
            lookup = LOOKUPS.get(name)
            offered = (
                lookup is not None
                and lookup.as_function
                and self._is_home_assistants(name, env)
            )
        else:
            # The value of a filter block is the text it wraps, not a literal.
            if node.node is None:
                return
            name = node.name
            lookup = LOOKUPS.get(name)
            offered = lookup is not None and (
                lookup.as_test if isinstance(node, nodes.Test) else lookup.as_filter
            )

        negative = self._negated(node)
        if offered and (paired := self._paired_argument(name, node, negative=negative)):
            entity, use, half = paired
            self._pair_up(entity, env, use, half)

    def _paired_on_each(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `select('is_state', 'on')` and `map('state_attr', 'brightness')`.

        Jinja runs the test or the filter on each item, with the rest of the
        arguments; `reject` keeps the items the test turns down.
        """
        name = _string(node.args[0]) if node.args else None
        if name is None or node.node is None or _is_empty(node.node):
            return

        lookup = LOOKUPS.get(name)
        selecting = node.name in _SELECTING_FILTERS
        if lookup is None or not (lookup.as_test if selecting else lookup.as_filter):
            return

        # The lookup as Jinja runs it on each item: the item in front.
        each_item = nodes.Filter(
            node.node, name, node.args[1:], node.kwargs, node.dyn_args, node.dyn_kwargs
        )
        negative = node.name == _REJECT
        if paired := self._paired_argument(name, each_item, negative=negative):
            items, use, half = paired
            self._pair_up(items, env, _with_step(use, _Pick.ANY), half)

    def _paired_argument(
        self,
        name: str,
        node: nodes.Call | nodes.Filter | nodes.Test,
        *,
        negative: bool,
    ) -> tuple[nodes.Node, _Use, _Half] | None:
        """Return the entity a lookup is handed, how it is used, and what it is paired with.

        Bound the way Python binds them, the value in front of a filter or a
        test first. With `*args` or `**kwargs` nobody can tell which
        argument is which, so that is no pair.
        """
        if _spread(node):
            return None

        lookup = LOOKUPS[name]
        in_front = [] if isinstance(node, nodes.Call) else [node.node]
        bound = _bind(lookup, [*in_front, *node.args], node.kwargs, loose=False)
        if bound is None:
            return None

        half = self._half_of(
            name, bound, negative=negative, probed=id(node) in self._probes
        )
        parameter, kinds = next(iter(lookup.takes.items()))
        if half is None or parameter not in bound:
            return None

        use = _Use(kinds, How.LOOKED_UP, name, lookup.any_case, paired=True)
        return bound[parameter], use, half

    def _half_of(
        self,
        name: str,
        bound: Mapping[str, nodes.Node],
        *,
        negative: bool,
        probed: bool = False,
    ) -> _Half | None:
        """Return the attribute or the states a lookup names, when it names literals.

        Only `state_attr` hands over the attribute as it is, so only its
        read can be a probe: `is_state_attr` holds it to a value.
        """
        if (parameter := _ATTRIBUTE_LOOKUPS.get(name)) is not None:
            attribute = self._literal_text(bound.get(parameter))
            if attribute is None:
                return None
            return _Half.of_attribute(attribute, probed=probed and name == _STATE_ATTR)

        if name != _IS_STATE:
            return None

        state = bound.get(_STATE_PARAMETER)
        if (one := self._literal_text(state)) is not None:
            return _Half.of_states((one,), negative=negative)
        if (listed := self._literal_list(state, (nodes.List,))) is not None:
            return _Half.of_states(listed, negative=negative)
        return None

    def _literal_text(self, node: nodes.Node | None) -> tuple[str, Span | None] | None:
        """Return the text a literal is, and its span, or `None` for anything else.

        Literals joined with `~` or `+` are the text they make, without a span.
        """
        if (text := _string(node)) is not None:
            return text, self._spans.get(id(node))
        if node is not None and (folded := _folded(node)) is not None:
            return folded, None
        return None

    def _literal_list(
        self, node: nodes.Node | None, containers: tuple[type[nodes.Node], ...]
    ) -> tuple[tuple[str, Span | None], ...] | None:
        """Return the texts of a list written here of literals only, or `None`.

        With one item that is not a literal, the list says no more than that
        it holds something nobody can tell: that is no list of states.
        """
        if not isinstance(node, containers) or not node.items:  # type: ignore[attr-defined]
            return None

        items = [self._literal_text(item) for item in node.items]  # type: ignore[attr-defined]
        if any(item is None for item in items):
            return None
        return tuple(item for item in items if item is not None)

    def _states_compared(self, node: nodes.Compare, env: _Env | None) -> None:
        """Read each `==`, `!=`, `in` and `not in` of a comparison for a state.

        A `not` in front turns around a comparison of two; one in front of a
        chain turns around all of it, not each part.
        """
        negated = len(node.ops) == 1 and self._negated(node)
        left = node.expr
        for operand in node.ops:
            if operand.op in _COMPARING_OPERATORS:
                self._state_held(left, operand.op, operand.expr, env, negated=negated)
            left = operand.expr

    def _state_tested(self, node: nodes.Test, env: _Env | None) -> None:
        """Read `states('light.kitchen') is eq 'on'` and the other comparing tests."""
        operator = _TESTS_AS_OPERATORS.get(node.name)
        if operator is None or len(node.args) != 1 or node.kwargs or _spread(node):
            return

        self._state_held(
            node.node, operator, node.args[0], env, negated=self._negated(node)
        )

    def _state_held(
        self,
        left: nodes.Node,
        operator: str,
        right: nodes.Node,
        env: _Env | None,
        *,
        negated: bool,
    ) -> None:
        """Pair the state on one side with the literal states on the other.

        `==` and `!=` either way around. `in` only with the state first, and a
        list or a tuple of literals after it: a text `in` the state, or the
        state `in` a text, looks for a piece of it.
        """
        negative = (operator in _NEGATIVE_OPERATORS) != negated
        if operator in _EQUALITY_OPERATORS:
            for state, other in ((left, right), (right, left)):
                if (literal := self._literal_text(other)) is not None:
                    self._paired_with(
                        self._state_sources(state, env, 0),
                        _Half.of_states((literal,), negative=negative),
                        env,
                    )
            return

        if (listed := self._literal_list(right, (nodes.List, nodes.Tuple))) is not None:
            self._paired_with(
                self._state_sources(left, env, 0),
                _Half.of_states(listed, negative=negative),
                env,
            )

    def _attribute_read(
        self, node: nodes.Getattr | nodes.Getitem, env: _Env | None
    ) -> None:
        """Read `states.light.kitchen.attributes.brightness`, or `['brightness']`."""
        attributes = node.node
        if not _is_member(attributes, _ATTRIBUTES):
            return

        if isinstance(node, nodes.Getattr):
            if node.attr in _MAPPING_METHODS:
                return
            attribute: tuple[str, Span | None] | None = (node.attr, None)
        else:
            attribute = self._literal_text(node.arg)

        if attribute is not None:
            # A missing attribute reads as undefined here, which is not `none`.
            probed = id(node) in self._probes_undefined_too
            self._paired_with(
                self._state_objects(attributes.node, env, 0),  # type: ignore[attr-defined]
                _Half.of_attribute(attribute, probed=probed),
                env,
            )

    def _attribute_got(self, node: nodes.Call, env: _Env | None) -> None:
        """Read `states.light.kitchen.attributes.get('brightness', 0)`."""
        if (
            not isinstance(node.node, nodes.Getattr)
            or node.node.attr != "get"
            or not 1 <= len(node.args) <= 2  # noqa: PLR2004
            or node.kwargs
            or _spread(node)
        ):
            return

        attributes = node.node.node
        attribute = self._literal_text(node.args[0])
        if _is_member(attributes, _ATTRIBUTES) and attribute is not None:
            self._paired_with(
                self._state_objects(attributes.node, env, 0),  # type: ignore[attr-defined]
                _Half.of_attribute(attribute, probed=id(node) in self._probes),
                env,
            )

    def _paired_with(
        self, sources: list[_StateSource], half: _Half, read_in: _Env | None
    ) -> None:
        """Follow each entity whose state or state object it is, to pair it.

        `read_in` is where the state or the attribute is read. Only the
        branches around that count: `lamp.attributes.b` reads the attribute
        there, and in a macro `lamp` may be another state object by then
        than the one given it in a branch.
        """
        guards = _guards_at(read_in)
        for source in sources:
            use = replace(source.use, paired=True)
            self._pair_up(source.entity, source.env, use, half, guards)

    def _state_sources(
        self, node: nodes.Node, env: _Env | None, depth: int
    ) -> list[_StateSource]:
        """Return the entities an expression is the state of, as it is.

        `states('light.kitchen')` with nothing that makes it pretty, as a
        filter too, `.state` on a state object, and a name given one of
        those. Through `default` only right after `states()`, which never
        hands it the undefined value it replaces. Not after `.state`: on an
        entity that is not there, that is undefined, and what is compared
        is the default. Anything else, a filter that changes it above all,
        is no state.
        """
        defaulted = False
        while (
            isinstance(node, nodes.Filter)
            and node.name in _DEFAULTS
            and node.node is not None
        ):
            if not _replaces_only_undefined(node):
                return []
            node, defaulted = node.node, True

        if defaulted:
            return self._looked_up_state(node, env)
        if isinstance(node, nodes.Name):
            return self._named_sources(_STATE_TEXT, node.name, env, depth)
        if _is_member(node, _STATE):
            return self._state_objects(node.node, env, depth)  # type: ignore[attr-defined]
        return self._looked_up_state(node, env)

    def _state_objects(
        self, node: nodes.Node, env: _Env | None, depth: int
    ) -> list[_StateSource]:
        """Return the entities an expression is the state object of.

        `states.light.kitchen`, `states['light.kitchen']`, and a name given
        one of those (`AllStates.__getattr__`, `DomainStates`, states.py).
        """
        if isinstance(node, nodes.Name):
            return self._named_sources(_STATE_OBJECT, node.name, env, depth)
        if not isinstance(
            node, (nodes.Getattr, nodes.Getitem)
        ) or not self._is_home_assistants(_STATES, env):
            return []

        if isinstance(node, nodes.Getitem) and _is_name(node.node, _STATES):
            return [_StateSource(node.arg, env, _STATES_SUBSCRIPT)]
        if (entity_id := _spelled_out_entity_id(node)) is not None:
            return [_StateSource(entity_id, env, _STATES_OBJECT)]
        return []

    def _looked_up_state(
        self, node: nodes.Node, env: _Env | None
    ) -> list[_StateSource]:
        """Return the entity `states()` looks up the state of, as it is.

        Not with `rounded` or `with_unit` set: then it is the state made
        pretty for people (`AllStates.__call__`, states.py). Set to a
        constant that is false, it is the state all the same.
        """
        if (
            isinstance(node, nodes.Call)
            and _is_name(node.node, _STATES)
            and self._is_home_assistants(_STATES, env)
        ):
            positional = list(node.args)
        elif (
            isinstance(node, nodes.Filter)
            and node.name == _STATES
            and node.node is not None
        ):
            positional = [node.node, *node.args]
        else:
            return []

        if _spread(node):
            return []
        lookup = LOOKUPS[_STATES]
        bound = _bind(lookup, positional, node.kwargs, loose=False)
        parameter, kinds = next(iter(lookup.takes.items()))
        if bound is None or parameter not in bound:
            return []
        if any(
            not _is_false_constant(value)
            for name, value in bound.items()
            if name != parameter
        ):
            return []

        use = _Use(kinds, How.LOOKED_UP, _STATES, lookup.any_case)
        return [_StateSource(bound[parameter], env, use)]

    def _named_sources(
        self, kind: str, name: str, env: _Env | None, depth: int
    ) -> list[_StateSource]:
        """Return what the values a name stands for are the state, or state object, of.

        A loop name is no state: what it goes over is a list. Each binding is
        looked at once per depth, so names given from names in branches do
        not double with every `set`.
        """
        if depth >= _FOLLOWING_LIMIT:
            return []

        found: dict[tuple[Any, ...], _StateSource] = {}
        for bound in _bound_to(name, env) or ():
            if bound.each is not None:
                continue

            # In a macro a lookup may be the template's own, see
            # `_is_home_assistants`, so what is found there is kept apart.
            key = (kind, id(bound), depth, bool(self._in_macro))
            if key not in self._sources_of:
                self._spend_a_follow()
                sources = (
                    self._state_sources(bound.node, bound.env, depth + 1)
                    if kind == _STATE_TEXT
                    else self._state_objects(bound.node, bound.env, depth + 1)
                )
                self._sources_of[key] = (bound, sources)

            for source in self._sources_of[key][1]:
                entity = (
                    source.entity
                    if isinstance(source.entity, str)
                    else id(source.entity)
                )
                found.setdefault((entity, id(source.env), source.use), source)
        return list(found.values())

    # Trigger IDs and users: the literals a template holds them against.

    def _ids_at(self, node: nodes.Node, env: _Env | None) -> None:
        """Read one part of an expression for what it holds a trigger ID or a user ID against."""
        if isinstance(node, nodes.Compare):
            # Chained like Python: `a == b == c` is `a == b and b == c`.
            left = node.expr
            for operand in node.ops:
                if operand.op in _COMPARING_OPERATORS:
                    self._ids_held(left, operand.op, operand.expr, env)
                left = operand.expr
            return

        if isinstance(node, nodes.Test):
            operator = _TESTS_AS_OPERATORS.get(node.name)
            if (
                operator is not None
                and len(node.args) == 1
                and not node.kwargs
                and not _spread(node)
            ):
                self._ids_held(node.node, operator, node.args[0], env)
            elif node.name == _IS_STATE_ATTR:
                self._user_of_a_person_held(node, env)
            return

        if isinstance(node, nodes.Filter) and node.name in _SELECTING_FILTERS:
            self._user_of_each_person_held(node, env)
            return

        # Called, only Home Assistant's own; a test is Jinja's own registry,
        # which no name of the template's hides.
        if (
            isinstance(node, nodes.Call)
            and _is_name(node.node, _IS_STATE_ATTR)
            and self._is_home_assistants(_IS_STATE_ATTR, env)
        ):
            self._user_of_a_person_held(node, env)

    def _ids_held(
        self, left: nodes.Node, operator: str, right: nodes.Node, env: _Env | None
    ) -> None:
        """Read the literals a trigger ID or a user ID is held against.

        `==` and `!=` either way around. `in` and `not in` only with the ID
        first, against each item of what follows: a text `in` an ID, or an
        ID `in` a text, looks for a piece of it. Which way it is held does
        not matter: a literal it must not be names one all the same.
        """
        if operator in _EQUALITY_OPERATORS:
            for held, other in ((left, right), (right, left)):
                for use in self._ids_of(held, env, 0):
                    self._reference(other, env, use)
            return

        for use in self._ids_of(left, env, 0):
            self._reference(right, env, _with_step(use, _Pick.ANY))

    def _ids_of(
        self, node: nodes.Node, env: _Env | None, depth: int
    ) -> frozenset[_Use]:
        """Return whether an expression is the trigger ID or a user ID, as the use of what it is held against.

        The lookup as a whole side, or a name given it. Anything that runs
        on it first, a filter above all, makes something else of it:
        `trigger.id | lower` is not the trigger ID.
        """
        if isinstance(node, nodes.Name):
            return self._named_ids(node.name, env, depth)

        uses: set[_Use] = set()
        if isinstance(node, (nodes.Getattr, nodes.Getitem)):
            for root, root_env, keys in self._member_paths(node, env, depth):
                if root == _TRIGGER and keys == (_ID,):
                    if self._is_the_runs_trigger(root_env):
                        uses.add(_TRIGGER_ID_COMPARED)
                elif _is_user_id_path(root, keys) and self._is_home_assistants(
                    root, root_env
                ):
                    uses.add(_USER_ID_COMPARED)

        return frozenset(uses | self._users_of_a_person(node, env))

    def _named_ids(self, name: str, env: _Env | None, depth: int) -> frozenset[_Use]:
        """Return how what is held against a name is used, by what the name was given.

        A loop name is no ID: what it goes over is a list. Each binding is
        looked at once per depth, so names given from names in branches do
        not double with every `set`. Each use handed on costs a follow, from
        what is kept too: a person that is a name is one use per way to it.
        """
        if depth >= _FOLLOWING_LIMIT:
            return frozenset()

        uses: set[_Use] = set()
        for bound in _bound_to(name, env) or ():
            if bound.each is not None:
                continue

            # In a macro a name may be the template's own, see
            # `_is_home_assistants`, so what is found there is kept apart.
            key = (id(bound), depth, bool(self._in_macro))
            if key not in self._ids_of_binding:
                self._spend_a_follow()
                held = self._ids_of(bound.node, bound.env, depth + 1)
                self._ids_of_binding[key] = (bound, held)
            for use in self._ids_of_binding[key][1]:
                self._spend_a_follow()
                uses.add(use)
        return frozenset(uses)

    def _member_paths(
        self, node: nodes.Node, env: _Env | None, depth: int
    ) -> tuple[_Root, ...]:
        """Return where a lookup like `trigger.id` may start, and the keys it goes through.

        Through names given a lookup, too: after
        `{% set state = trigger.to_state %}`, `state.context.user_id` starts
        at `trigger`.
        """
        keys: list[str | None] = []
        while isinstance(node, (nodes.Getattr, nodes.Getitem)):
            if isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Slice):
                return ()
            keys.append(_member_name(node))
            node = node.node

        if not isinstance(node, nodes.Name):
            return ()

        keys.reverse()
        return tuple(
            (root, root_env, (*start, *keys))
            for root, root_env, start in self._roots(node.name, env, depth)
        )

    def _roots(self, name: str, env: _Env | None, depth: int) -> tuple[_Root, ...]:
        """Return where a lookup that starts at a name may start.

        At the name itself where the template does not give it a value, or
        may not; where it does, wherever the lookup it was given starts.
        Each the same once, however many ways lead to it.

        Every path handed on costs a follow, from what is kept too: each
        binding is looked at once, but branches that each add a key double
        the paths with every `set`, and those are paid for one by one.
        """
        record = _in_force(name, env)
        roots: dict[tuple[str, int, tuple[str | None, ...]], _Root] = {}
        if record is None or record.open:
            roots[name, id(env), ()] = (name, env, ())
        if record is None or depth >= _FOLLOWING_LIMIT:
            return tuple(roots.values())

        for bound in record.bound:
            if bound.each is not None:
                continue

            key = (id(bound), depth, bool(self._in_macro))
            if key not in self._roots_of_binding:
                self._spend_a_follow()
                paths = self._member_paths(bound.node, bound.env, depth + 1)
                self._roots_of_binding[key] = (bound, paths)
            for root in self._roots_of_binding[key][1]:
                self._spend_a_follow()
                roots.setdefault((root[0], id(root[1]), root[2]), root)
        return tuple(roots.values())

    def _is_the_runs_trigger(self, env: _Env | None) -> bool:
        """Return whether `trigger` used here is the trigger the run is handed.

        Not where the template gives it a value of its own, the way
        `_is_home_assistants` tells. Where the configuration gives it one
        (`shadowed`), it still is: an automation hands the run its trigger,
        and the variables of the automation never go over what the run is
        handed (`ScriptVariables.async_render`, helpers/script_variables.py).
        The matrix holds the reader to that. A `variables` step could go
        over it, but `shadowed` does not say where a name is given, and only
        an automation has a trigger ID to hold it against.
        """
        if (record := _in_force(_TRIGGER, env)) is not None and not record.open:
            return False
        return not (self._in_macro and _TRIGGER in self._local)

    def _users_of_a_person(self, node: nodes.Node, env: _Env | None) -> frozenset[_Use]:
        """Return whether an expression reads the `user_id` attribute of a person, as the use of what it is held against.

        `state_attr('person.alice', 'user_id')`, as a filter too, and
        `states.person.alice.attributes.user_id`, `['user_id']` or
        `.get('user_id')`. The person is followed the way the attribute
        pairs follow their entity.
        """
        if isinstance(node, nodes.Filter) and node.name == _STATE_ATTR:
            offered = node.node is not None
        elif isinstance(node, nodes.Call) and _is_name(node.node, _STATE_ATTR):
            offered = self._is_home_assistants(_STATE_ATTR, env)
        else:
            offered = False

        if offered:
            paired = self._paired_argument(_STATE_ATTR, node, negative=False)  # type: ignore[arg-type]
            if paired is None:
                return frozenset()
            entity, use, half = paired
            if half.values[0][0] != _USER_ID:
                return frozenset()
            return self._user_ids_of(entity, env, use)

        state_object = _state_object_of_user_id(node)
        if state_object is None:
            return frozenset()

        uses: set[_Use] = set()
        for source in self._state_objects(state_object, env, 0):
            uses |= self._user_ids_of(
                source.entity, source.env, replace(source.use, paired=True)
            )
        return frozenset(uses)

    def _user_of_a_person_held(
        self,
        node: nodes.Call | nodes.Filter | nodes.Test,
        env: _Env | None,
        *,
        each: bool = False,
    ) -> None:
        """Read `is_state_attr('person.alice', 'user_id', 'abc123')`: the user's ID last.

        With `each`, Jinja runs it on each item of what is in front.
        """
        if _spread(node):
            return

        lookup = LOOKUPS[_IS_STATE_ATTR]
        in_front = [] if isinstance(node, nodes.Call) else [node.node]
        bound = _bind(lookup, [*in_front, *node.args], node.kwargs, loose=False)
        if bound is None or _text(bound["name"]) != _USER_ID:
            return

        # The same use the attribute pair is made with, so the person is
        # followed once for both.
        use = _Use(_ENTITY, How.LOOKED_UP, _IS_STATE_ATTR, lookup.any_case, paired=True)
        if each:
            use = _with_step(use, _Pick.ANY)
        for user_id in self._user_ids_of(bound["entity_id"], env, use):
            self._reference(bound["value"], env, user_id)

    def _user_of_each_person_held(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `select('is_state_attr', 'user_id', 'abc123')`, and `reject`.

        The way `_paired_on_each` reads it: Jinja runs the test on each item,
        with the rest of the arguments. Kept or turned down, the item is a
        person held against that user all the same.
        """
        name = _string(node.args[0]) if node.args else None
        if name != _IS_STATE_ATTR or node.node is None or _is_empty(node.node):
            return

        each_item = nodes.Filter(
            node.node, name, node.args[1:], node.kwargs, node.dyn_args, node.dyn_kwargs
        )
        self._user_of_a_person_held(each_item, env, each=True)

    def _user_ids_of(
        self, entity: nodes.Node | str, env: _Env | None, use: _Use
    ) -> frozenset[_Use]:
        """Return how a literal held against the user of the person an expression may be is used.

        A person the reader follows to a literal makes it a user ID. A name
        left to whoever renders the template makes it one only where that
        name is given a person, so the use says which name. Anything else
        is no person anybody can tell from here.
        """
        found = self._entities_paired(entity, env, use)
        if any(
            not named and _is_person(finding.value, any_case=finding.any_case)
            for finding, named in found
        ):
            return frozenset({_USER_ID_COMPARED})

        return frozenset(
            replace(_USER_ID_COMPARED, person=finding)
            for finding, named in found
            if named
        )


_COMPARED = _Use(_ENTITY, How.COMPARED, "", many=True)
_TRIGGER_ID_COMPARED = _Use((Kind.TRIGGER_ID,), How.COMPARED, f"{_TRIGGER}.{_ID}")
_USER_ID_COMPARED = _Use((Kind.USER_ID,), How.COMPARED, _USER_ID)
# `cv.comp_entity_ids` takes a list or comma separated text, and lower cases
# (helpers/config_validation.py).
_WRITTEN = _Use(_ENTITY, How.WRITTEN, "", any_case=True, many=True, whole=True)
_STATES_OBJECT = _Use(_ENTITY, How.LOOKED_UP, f"{_STATES}.", any_case=True)
_STATES_SUBSCRIPT = _Use(_ENTITY, How.LOOKED_UP, f"{_STATES}[]", any_case=True)


# Held against the trigger, or a user, of whoever renders the template.
_HELD_AGAINST_A_RUN = frozenset({Kind.TRIGGER_ID, Kind.USER_ID})


def _moved_from_raw(finding: Finding, start: int) -> Finding | None:
    """Return a finding of the text of a `raw` block, placed in the template around it.

    `None` for what belongs to whoever renders that text: what it holds
    its trigger ID or a user against.
    """
    if finding.person is not None or _HELD_AGAINST_A_RUN.intersection(finding.kinds):
        return None
    return replace(finding, span=_moved(finding.span, start), in_raw=True)


def _moved(span: Span | None, start: int) -> Span | None:
    """Return a span of the text of a `raw` block as a span of the template."""
    if span is None:
        return None
    return Span(start + span.start, start + span.end, span.folded)


def _in_order(found: dict[tuple[Any, ...], Finding]) -> tuple[Finding, ...]:
    """Return findings in the order they are written, the unplaced ones first."""
    return tuple(
        sorted(
            found.values(),
            key=lambda finding: (
                finding.span.start if finding.span else -1,
                finding.value,
                finding.how,
                finding.lookup,
            ),
        )
    )


def _pairs_in_order(found: dict[Pair, None]) -> tuple[Pair, ...]:
    """Return pairs in the order their entity is written, the unplaced ones first."""
    return tuple(
        sorted(
            found,
            key=lambda pair: (
                pair.entity.span.start if pair.entity.span else -1,
                pair.span.start if pair.span else -1,
                pair.entity.value,
                pair.value,
                pair.negative,
                pair.probed,
            ),
        )
    )


def _as_function_of(node: nodes.Node | None) -> str | None:
    """Return the macro `as_function` turns into a function here, if it does."""
    if (
        isinstance(node, nodes.Filter)
        and node.name == _AS_FUNCTION
        and isinstance(node.node, nodes.Name)
    ):
        return node.node.name
    return None


def _live_parts(node: nodes.Node, never_holds: _NeverHolds) -> Iterator[nodes.Node]:
    """Return the parts of an expression, but those in a part that never runs.

    Like `_Reader._look_at` leaves those out: the branch a constant test
    never takes, the right side `false and` or `true or` never gets to, and
    the rest of a chain after a pair that never holds.
    """
    stack = [node]
    while stack:
        part = stack.pop()
        yield part

        if (
            isinstance(part, nodes.CondExpr)
            and (truth := _constant_truth(part.test)) is not None
        ):
            branch = part.expr1 if truth else part.expr2
            stack.extend([branch] if branch is not None else [])
        elif isinstance(part, (nodes.And, nodes.Or)) and _one_constant(
            part.left
        ) is isinstance(part, nodes.Or):
            stack.append(part.left)
        elif isinstance(part, nodes.Compare):
            stack.append(part.expr)
            stack.extend(operand.expr for operand in _live_operands(part, never_holds))
        else:
            stack.extend(part.iter_child_nodes())


def _live_operands(
    node: nodes.Compare, never_holds: _NeverHolds
) -> list[nodes.Operand]:
    """Return the pairs of a chain Python gets to: `0 > 1 > x` never gets to `x`.

    Up to and with the first pair that does not hold: of constants, or one
    `never_holds` says never does. The chain stops there.
    """
    live = []
    left = node.expr
    for operand in node.ops:
        live.append(operand)
        pair = nodes.Compare(left, [operand], environment=node.environment)
        if _constant_truth(pair) is False or never_holds(
            left, operand.op, operand.expr
        ):
            break
        left = operand.expr
    return live


def _guarded_name(node: nodes.Node) -> str | None:
    """Return the name a test or a filter asks whether it is there, if it does.

    `foo is defined`, `foo is callable`, `foo | default(...)`.
    """
    if not isinstance(node, (nodes.Test, nodes.Filter)) or not isinstance(
        node.node, nodes.Name
    ):
        return None

    guards = _GUARDING_TESTS if isinstance(node, nodes.Test) else _DEFAULTS
    return node.node.name if node.name in guards else None


def _is_member(node: nodes.Node, name: str) -> bool:
    """Return whether a node takes the member `name`: `x.name` or `x['name']`."""
    return isinstance(node, (nodes.Getattr, nodes.Getitem)) and (
        _member_name(node) == name
    )


def _is_false_constant(node: nodes.Node) -> bool:
    """Return whether an expression is a constant that is false: `false`, `0`, `none`."""
    return isinstance(node, nodes.Const) and not node.value


def _root_of(node: nodes.Node) -> nodes.Node:
    """Return what a chain of members starts at: `ns` of `ns.tools.lamp`."""
    while isinstance(node, (nodes.Getattr, nodes.Getitem)):
        node = node.node
    return node


def _either_of(value: nodes.Node) -> list[nodes.Node]:
    """Return the values a branch or `and`/`or` may give back as they are."""
    if isinstance(value, nodes.CondExpr):
        return _branches(value)
    if isinstance(value, (nodes.And, nodes.Or)):
        return _operands(value)
    return []


def _looks_up_the_body(node: nodes.Filter) -> str | None:
    """Return the lookup filter a block hands the text its body renders, if it is one.

    The first filter of a chain is handed the body: `{% filter states | lower %}`.
    """
    first = node
    while isinstance(first.node, nodes.Filter):
        first = first.node
    if first.node is None and _is_lookup(first.name, "as_filter"):
        return first.name
    if first.node is None and (named := _runs_on_each(first)) is not None:
        return f"{first.name}('{named}')"
    return None


def _selects_by_entity_id(node: nodes.Filter) -> bool:
    """Return whether `selectattr` or `rejectattr` holds entity IDs against a value.

    `selectattr('entity_id', 'eq', 'light.a')`, or whether a list of them
    holds one: `selectattr('attributes.entity_id', 'contains', 'light.a')`.
    """
    if node.name not in _SELECTING_BY_ATTRIBUTE or len(node.args) < 2:  # noqa: PLR2004
        return False

    # An attribute worked out when it renders may be any of them.
    attribute, test = _string(node.args[0]), _string(node.args[1])
    compares = test in _TESTS_AS_OPERATORS and (
        attribute is None or attribute in _ENTITY_ID_ATTRIBUTES
    )
    holds = test == _CONTAINS_TEST and (attribute is None or attribute in _MEMBERS)
    return compares or holds


def _runs_on_each(node: nodes.Filter) -> str | None:
    """Return the lookup `map`, `select` and the like run on each item, if they run one."""
    if node.name == _MAPPING_FILTER:
        position, used_as = 0, "as_filter"
    elif node.name in _SELECTING_FILTERS:
        position, used_as = 0, "as_test"
    elif node.name in _SELECTING_BY_ATTRIBUTE:
        position, used_as = 1, "as_test"
    else:
        return None
    if len(node.args) <= position:
        return None
    named = _string(node.args[position])
    return named if named is not None and _is_lookup(named, used_as) else None


def _is_lookup(name: str, used_as: str) -> bool:
    """Return whether a name is a lookup of Home Assistant used the way it is: `as_filter` or `as_test`."""
    lookup = LOOKUPS.get(name)
    return lookup is not None and getattr(lookup, used_as)


def _handed_unread(
    handed: list[nodes.Node], default: nodes.Node | None, *, default_runs: bool
) -> bool:
    """Return whether a macro parameter may be handed what is not a literal.

    The default is followed like the rest, but counts only when it runs:
    a call that gives the parameter every time never runs it.
    """
    return any(
        not _is_literal(value) and (default_runs or value is not default)
        for value in handed
    )


def _left_out(calls: list[nodes.Call], position: int, name: str) -> bool:
    """Return whether a call may leave a macro parameter out, so its default runs.

    With no call here, nobody can tell: it may.
    """
    return not calls or any(
        position >= len(call.args) and _keyword(call.kwargs, name) is None
        for call in calls
    )


def _spread(node: nodes.Call | nodes.Filter | nodes.Test) -> bool:
    """Return whether a call hands on `*args` or `**kwargs`: then nobody can tell which is which."""
    return node.dyn_args is not None or node.dyn_kwargs is not None


def _replaces_only_undefined(node: nodes.Filter) -> bool:
    """Return whether a `default` replaces an undefined value, and nothing else.

    With `boolean` true it replaces anything false too, an empty state
    among them (`do_default`, jinja2/filters.py).
    """
    if _spread(node):
        return False

    # `do_default(value, default_value="", boolean=False)`: called any other
    # way it raises, and nothing is compared at all.
    taken = [
        *_DEFAULT_PARAMETERS[: len(node.args)],
        *(each.key for each in node.kwargs),
    ]
    if len(node.args) > len(_DEFAULT_PARAMETERS) or len(taken) != len(set(taken)):
        return False
    if not set(taken) <= set(_DEFAULT_PARAMETERS):
        return False

    boolean = node.args[1] if len(node.args) > 1 else _keyword(node.kwargs, "boolean")
    return boolean is None or _is_false_constant(boolean)


def _bind(
    lookup: Lookup,
    positional: list[nodes.Node],
    keywords: list[nodes.Keyword],
    *,
    loose: bool,
) -> dict[str, nodes.Node] | None:
    """Bind arguments to a lookup's parameters, or `None` when Python refuses."""
    if len(positional) > len(lookup.parameters) and not loose:
        return None

    bound = dict(zip(lookup.parameters, positional, strict=False))
    for keyword in keywords:
        known = keyword.key in lookup.parameters or keyword.key in lookup.keyword_only
        if keyword.key in bound or not known:
            if loose:
                continue
            return None
        bound[keyword.key] = keyword.value

    missing = [
        name for name in lookup.parameters[: lookup.required] if name not in bound
    ]
    if missing and not loose:
        return None
    return bound


def _closest_arguments(
    positional: list[nodes.Node],
    in_front: nodes.Node | None,
    one: _Use,
    many: _Use,
) -> list[tuple[nodes.Node, _Use]]:
    """Return what `closest` looks up, by how many arguments it gets.

    One: the entities. Two: a point, then the entities. Three or more: a
    latitude, a longitude, the entities. As a filter, the value in front
    goes last (`closest_filter`, extensions/state.py).
    """
    arguments = positional[1:] + positional[:1] if in_front is not None else positional
    if len(arguments) == 1:
        return [(arguments[0], many)]
    if len(arguments) == 2:  # noqa: PLR2004
        return [(arguments[0], one), (arguments[1], many)]
    if len(arguments) > 2:  # noqa: PLR2004
        return [(arguments[2], many)]
    return []


def _assigned(
    target: nodes.Node, value: nodes.Node, worked_out_in: _Env | None, into: _Env | None
) -> _Env | None:
    """Return the names in force after `{% set target = value %}`.

    `value` is worked out with the names `worked_out_in`, and the names it
    gives are added to `into`. Those differ for `{% set a, b = b, a %}` and
    for `with`: Jinja works out every value before it gives any name.
    """
    if isinstance(target, nodes.Name):
        return _Env(target.name, (_Bound(value, worked_out_in),), into)

    if isinstance(target, nodes.NSRef):
        name = f"{_namespace_named(target.name, worked_out_in)}.{target.attr}"
        return _Env(name, (_Bound(value, worked_out_in),), into)

    if isinstance(target, nodes.Tuple):
        items = value.items if isinstance(value, (nodes.List, nodes.Tuple)) else None
        for position, part in enumerate(target.items):
            if items is not None and len(items) == len(target.items):
                into = _assigned(part, items[position], worked_out_in, into)
            else:
                into = _unknown(part, into, _UNPACKED)
        return into

    return into


def _unknown(target: nodes.Node, env: _Env | None, why: str) -> _Env | None:
    """Return the names in force after a name gets a value nobody can tell.

    `why` says what gives it that value, for the doubt it is.
    """
    if isinstance(target, nodes.Name):
        return _Env(target.name, (), env, unknown=why)
    if isinstance(target, nodes.NSRef):
        # Still read as what it held before, as the repairs have always read
        # it: that they find that value too is for another change.
        # The bindings in force already, as they are: read through, each
        # block would be one more step to follow, and enough of them would
        # lose the earlier value.
        named = _namespace_named(target.name, env)
        name = f"{named}.{target.attr}"
        previous = _set_on_namespace(named, target.attr, env)
        bound = previous.bound if previous is not None else _after_branch(name, env)
        return _Env(name, bound, env, unknown=why)
    if isinstance(target, nodes.Tuple):
        for part in target.items:
            env = _unknown(part, env, why)
    return env


def _loop_names(target: nodes.Node, over: nodes.Node, env: _Env | None) -> _Env | None:
    """Return the names in force inside a loop over `over`.

    `for x in list` stands for each item, `for key in mapping` for each key,
    `.keys()`, `.values()` and `for key, value in mapping.items()` for what
    they say. Anything else stands for what nobody can tell.
    """
    method = None
    if (
        isinstance(over, nodes.Call)
        and isinstance(over.node, nodes.Getattr)
        and not over.args
        and over.node.attr in (_KEYS, _VALUES, _ITEMS)
    ):
        method = over.node.attr
        over = over.node.node

    if isinstance(target, nodes.Name) and method in (None, _KEYS):
        return _Env(target.name, (_Bound(over, env, "item"),), env)
    if isinstance(target, nodes.Name) and method == _VALUES:
        return _Env(target.name, (_Bound(over, env, "value"),), env)

    if (
        isinstance(target, nodes.Tuple)
        and method == _ITEMS
        and len(target.items) == 2  # noqa: PLR2004
        and all(isinstance(part, nodes.Name) for part in target.items)
    ):
        # Both go over what was in force before the loop, not over the key.
        key, value = target.items
        inner = _Env(key.name, (_Bound(over, env, "item"),), env)  # type: ignore[attr-defined]
        of_key = _Bound(over, env, "value", inner)
        return _Env(value.name, (of_key,), inner)  # type: ignore[attr-defined]

    return _unknown(target, env, _LOOPED_OVER)


def _added_to_by_do(node: nodes.Node, env: _Env | None) -> _Env | None:
    """Return the names in force after `{% do lamps.append('light.x') %}`.

    The list now holds what was added too. Home Assistant's sandbox refuses
    to change a list, so this fails when it runs; it is read all the same,
    as the plan rules, since whoever wrote it meant that entity.
    """
    if not (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Getattr)
        and isinstance(node.node.node, nodes.Name)
        and len(node.args) == 1
    ):
        return env

    name = node.node.node.name
    method = node.node.attr
    if method in _APPENDING_METHODS:
        added = _Bound(nodes.List([node.args[0]]), env)
    elif method in _EXTENDING_METHODS:
        added = _Bound(node.args[0], env)
    else:
        return env
    before = _in_force(name, env)
    return _Env(
        name,
        (*(before.bound if before else ()), added),
        env,
        unknown=before.unknown if before else None,
    )


def _merged(before: _Env | None, branches: list[_Env | None]) -> _Env | None:
    """Return the names in force after branches that each may have set some.

    A name set in a branch stands for any of what it was given, and for what
    it stood for before when a branch did not set it. Where it had no value
    of the template's before, it may still have none: then it is `open`.

    A namespace attribute stands for what `ns.attr` reads after each
    branch: what the branch set, or else what the namespace held before,
    its initializer too. Those go on top, so a later read finds them
    before a namespace given in a branch.
    """
    if len(branches) == 1:
        return branches[0]

    changed: list[str] = []
    for after in branches:
        env = after
        while env is not None and env is not before:
            if env.name not in changed and env.name != _BRANCH:
                changed.append(env.name)
            env = env.parent
    changed.sort(key=lambda name: "." in name)

    merged = before
    for name in changed:
        bound: list[_Bound] = []
        for after in branches:
            for each in _after_branch(name, after):
                if each not in bound:
                    bound.append(each)
        records = [_in_force(name, after) for after in branches]
        unbound = "." not in name and any(
            record is None or record.open for record in records
        )
        unknown = next(
            (record.unknown for record in records if record and record.unknown), None
        )
        merged = _Env(name, tuple(bound), merged, open=unbound, unknown=unknown)
    return merged


def _after_branch(name: str, after: _Env | None) -> tuple[_Bound, ...]:
    """Return what a name stands for after one branch."""
    container, dot, attribute = name.partition(".")
    if not dot:
        return _bound_to(name, after) or ()

    read = nodes.Getattr(nodes.Name(container, "load"), attribute, "load")
    return (_Bound(read, after),)


def _carried_out(before: _Env | None, after: _Env | None) -> _Env | None:
    """Return the names in force after a scope: those before, and its namespace sets.

    A loop, a macro, a `with` and a block keep the names they give to
    themselves. What they set on a namespace from outside is the one thing
    that holds after them: carrying a value out of a loop is what a
    namespace is for. A namespace given inside is the scope's own, and so
    is what is set on it.
    """
    inside: list[_Env] = []
    env = after
    while env is not None and env is not before:
        inside.append(env)
        env = env.parent

    carried = before
    own: set[str] = set()
    for each in reversed(inside):
        container, dot, _attribute = each.name.partition(".")
        if not dot:
            own.add(each.name)
        elif container not in own:
            carried = _Env(
                each.name, each.bound, carried, open=each.open, unknown=each.unknown
            )
    return carried


def _namespace_named(name: str, env: _Env | None) -> str:
    """Return the name a namespace was given under, through names given it since.

    `{% set alias = ns %}` hands on the namespace itself, not a copy, so
    `alias.lamp` and `ns.lamp` are one attribute. Only while `ns` still
    names that namespace.
    """
    for _ in range(_FOLLOWING_LIMIT):
        bound = _bound_to(name, env)
        if (
            bound is None
            or len(bound) != 1
            or bound[0].each is not None
            or not isinstance(bound[0].node, nodes.Name)
        ):
            return name

        given = bound[0].node.name
        if _in_force(given, env) is not _in_force(given, bound[0].env):
            return name
        name = given
    return name


def _set_on_namespace(name: str, attribute: str, env: _Env | None) -> _Env | None:
    """Return the record of what `{% set ns.attr = %}` gave last, where it holds.

    `None` when nothing set it since the namespace was given: then the
    namespace holds what it was given with.
    """
    dotted = f"{name}.{attribute}"
    while env is not None:
        if env.name == dotted:
            return env
        if env.name == name:
            return None
        env = env.parent
    return None


def _branches(node: nodes.CondExpr) -> list[nodes.Node]:
    """Return the branches of a ternary it may take."""
    truth = _constant_truth(node.test)
    return [
        branch
        for branch, taken in ((node.expr1, True), (node.expr2, False))
        if branch is not None and truth in (None, taken)
    ]


def _operands(node: nodes.And | nodes.Or) -> list[nodes.Node]:
    """Return the operands of a chain of `and` and `or` its value may be, in order.

    Jinja hands back one side as it is: `or` the first that holds, `and` the
    first that does not, or else the last. A side that is one constant says
    whether it does: `'a' or 'b' or 'c'` is `'a'`, `false and 'a'` is
    `false`, `false or 'a'` is `'a'`. A side nobody can tell about may be
    the value, and so may every side after it.
    """
    operands: list[nodes.Node] = []
    stack: list[nodes.Node] = [node]
    while stack:
        part = stack.pop()
        if not isinstance(part, (nodes.And, nodes.Or)):
            operands.append(part)
            continue

        # `a or b or c` is `(a or b) or c`: its sides, in the order written.
        operator = type(part)
        chain = [part.right]
        while isinstance(part.left, operator):
            part = part.left
            chain.append(part.right)
        chain.append(part.left)
        chain.reverse()

        stack.extend(reversed(_maybe_the_value(chain, deciding=operator is nodes.Or)))
    return operands


def _maybe_the_value(chain: list[nodes.Node], *, deciding: bool) -> list[nodes.Node]:
    """Return the sides of one `or` chain, or one `and` chain, its value may be.

    `deciding` is what a side holds to end it: `true` for `or`, `false` for
    `and`. A side that is one constant and does not end it is never the
    value, unless it is the last.
    """
    sides: list[nodes.Node] = []
    for index, side in enumerate(chain):
        truth = _one_constant(side)
        if truth is deciding:
            sides.append(side)
            return sides
        if truth is None or index == len(chain) - 1:
            sides.append(side)
    return sides


def _is_name(node: nodes.Node, name: str) -> bool:
    """Return whether a node is the name `name`, read."""
    return isinstance(node, nodes.Name) and node.name == name


def _state_member(node: nodes.Node) -> tuple[StateLookup, str, bool] | None:
    """Return the entity of `states.sensor.x.state` or `states['sensor.x'].state`.

    The state of an entity in the state machine is text. Of one that is not
    there it is undefined, and that raises against a number all the same.
    Only with the entity ID written out: `states[x]` without a dot in `x`
    is a whole domain, and its `.state` an entity of that domain.
    """
    if not isinstance(node, (nodes.Getattr, nodes.Getitem)) or (
        _member_name(node) != _STATE
    ):
        return None

    holder = node.node
    if not isinstance(holder, (nodes.Getattr, nodes.Getitem)):
        return None
    if (entity_id := _spelled_out_entity_id(holder)) is not None:
        return StateLookup.MEMBER, entity_id, True
    if (
        isinstance(holder, nodes.Getitem)
        and _is_name(holder.node, _STATES)
        and (entity_id := _string(holder.arg)) is not None
        and "." in entity_id
    ):
        return StateLookup.SUBSCRIPT, entity_id, True
    return None


def _number(node: nodes.Node) -> str | None:
    """Return a number literal as Python writes it, sign and all, or `None`.

    `20`, `-20`, `21.5`. Not `true` and `false`: Python counts those as
    numbers, nobody writing a template does.
    """
    # Jinja reads `-20` as `20` with a `-` in front.
    sign = ""
    if isinstance(node, (nodes.Neg, nodes.Pos)):
        sign = "-" if isinstance(node, nodes.Neg) else "+"
        node = node.node
    if (
        isinstance(node, nodes.Const)
        and isinstance(node.value, (int, float))
        and not isinstance(node.value, bool)
    ):
        return f"{sign}{node.value!r}"
    return None


def _number_or_boolean(node: nodes.Node) -> str | None:
    """Return a number or a boolean written out, in short, or `None`.

    `5`, `-5`, `21.5`, `true`, `false`. Jinja reads `True` as `true`.
    """
    if isinstance(node, nodes.Const) and isinstance(node.value, bool):
        return "true" if node.value else "false"
    return _number(node)


def _listed_numbers(node: nodes.Node) -> str | None:
    """Return a list or a tuple of only numbers and booleans, in short, or `None`.

    `[1, 2]`, `(true, false)`. Not an empty one, nor one with anything else
    in it: a state may well be one of those.
    """
    if not isinstance(node, (nodes.List, nodes.Tuple)) or not node.items:
        return None

    items = [_number_or_boolean(item) for item in node.items]
    if any(item is None for item in items):
        return None

    listed = ", ".join(item for item in items if item is not None)
    if isinstance(node, nodes.List):
        return f"[{listed}]"
    return f"({listed},)" if len(items) == 1 else f"({listed})"


def _handed_entity(node: nodes.Node | None) -> tuple[str, bool]:
    """Return what is handed to `states` to write it in short, and whether it is literal.

    The entity ID written out, the name it is handed in, or `...`.
    """
    if (entity_id := _string(node)) is not None:
        return entity_id, True
    if isinstance(node, nodes.Name):
        return node.name, False
    return "...", False


def _is_empty(node: nodes.Node) -> bool:
    """Return whether an expression is a list or a mapping written here with nothing in it."""
    return isinstance(node, (nodes.List, nodes.Tuple, nodes.Dict)) and not node.items


def _is_literal(node: nodes.Node) -> bool:
    """Return whether an expression is made of literals alone."""
    return not any(
        isinstance(part, (nodes.Name, nodes.Call, nodes.Filter, nodes.Getattr))
        for part in every_node(node)
    )


def _spelled_out_entity_id(node: nodes.Getattr | nodes.Getitem) -> str | None:
    """Return the entity ID of `states.light.kitchen`, spelled out as names.

    None when the node is not the object ID on a domain on `states`, or the
    domain is none Home Assistant would take.
    """
    domain_part = node.node
    if not isinstance(domain_part, (nodes.Getattr, nodes.Getitem)) or not _is_name(
        domain_part.node, _STATES
    ):
        return None

    domain = _member_name(domain_part)
    object_id = _member_name(node)
    if domain is None or object_id is None:
        return None
    if "." in domain or not valid_domain(domain):
        return None

    return f"{domain}.{object_id}"


# The lookups of Home Assistant that hand back the things they look up, by
# what they are handed: written out, those are known as far as that is.
_HANDS_BACK_THINGS = frozenset(
    {
        "area_devices",
        "area_entities",
        "area_id",
        "device_entities",
        "device_id",
        "expand",
        "floor_areas",
        "floor_entities",
        "floor_id",
        "integration_entities",
        "label_areas",
        "label_devices",
        "label_entities",
        "label_id",
        "labels",
    }
)


# The filters that hand back some of what they are handed, or in another
# order, or the entity ID of each (`_picks_or_orders`).
_PICKS_OR_ORDERS = frozenset(
    {
        "first",
        "last",
        "list",
        "map",
        "reject",
        "rejectattr",
        "reverse",
        "select",
        "selectattr",
        "sort",
        "unique",
    }
)


def _picks_or_orders(node: nodes.Filter) -> bool:
    """Return whether a filter hands back some of what it is handed, or in another order.

    `map` only for the entity ID of each: `map(attribute='state')` hands
    back what each holds, which can name any entity.
    """
    if node.name not in _PICKS_OR_ORDERS:
        return False
    if node.name != "map":
        return True
    return not node.args and [
        (
            keyword.key,
            keyword.value.value if isinstance(keyword.value, nodes.Const) else None,
        )
        for keyword in node.kwargs
    ] == [("attribute", _ENTITY_ID_KEY)]


def _construct_of(node: nodes.Node) -> str:
    """Return what a part is, as a doubt names it: `| lower`, `now()`, `Mod`."""
    if isinstance(node, nodes.Filter):
        return f"| {node.name}"
    if isinstance(node, nodes.Test):
        return f"is {node.name}"
    if isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
        return f"{node.node.name}()"
    if isinstance(node, nodes.Call) and isinstance(node.node, nodes.Getattr):
        return f".{node.node.attr}()"
    return type(node).__name__


def _hands_back_things(node: nodes.Node) -> bool:
    """Return whether an expression is a lookup that hands back things, or `states`.

    `area_entities('Kitchen')`, `'Kitchen' | area_entities`, `states.light`,
    and those through filters that only pick or order what they hand back:
    `expand('group.x') | map(attribute='entity_id') | list`.
    """
    while isinstance(node, nodes.Filter) and _picks_or_orders(node):
        node = node.node
    if isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
        return node.node.name in _HANDS_BACK_THINGS
    if isinstance(node, nodes.Filter):
        return node.name in _HANDS_BACK_THINGS
    while isinstance(node, (nodes.Getattr, nodes.Getitem)):
        node = node.node
    return _is_name(node, _STATES)


def _is_worked_out_on_a_domain(node: nodes.Getattr | nodes.Getitem) -> bool:
    """Return whether this is `states.light[room]`: an object ID only rendering tells."""
    domain_part = node.node
    return (
        isinstance(node, nodes.Getitem)
        and isinstance(domain_part, (nodes.Getattr, nodes.Getitem))
        and _is_name(domain_part.node, _STATES)
        and _member_name(node) is None
    )


def _is_user_id_path(root: str, keys: tuple[str | None, ...]) -> bool:
    """Return whether a lookup from this root reads the user behind a context.

    Only where Home Assistant puts a context itself: on what the trigger
    hands over, the run, `this` and any state. The same names further down
    a payload are someone else's. On `states`, a key worked out when it
    renders is an entity all the same, whichever.
    """
    match root, keys:
        case ("trigger", (holder, "context", "user_id")) | (
            "wait",
            ("trigger", holder, "context", "user_id"),
        ):
            return holder in _CONTEXT_HOLDERS
        case ("context", ("user_id",)) | ("this", ("context", "user_id")):
            return True
        # `states.light.kitchen` and `states['light.kitchen']` are the same.
        case "states", (entity_id, "context", "user_id"):
            return entity_id is None or "." in entity_id
        case "states", (domain, _object_id, "context", "user_id"):
            return domain is None or ("." not in domain and valid_domain(domain))
    return False


def _state_object_of_user_id(node: nodes.Node) -> nodes.Node | None:
    """Return the state object of `x.attributes.user_id`, `['user_id']`, `.get('user_id')`.

    `None` for anything else. A method on the attributes, like `.items`, is
    no attribute. The key is read the way the attribute pairs read it:
    `['user_' ~ 'id']` is `user_id` too.
    """
    if isinstance(node, nodes.Getattr):
        if node.attr != _USER_ID:
            return None
        attributes = node.node
    elif isinstance(node, nodes.Getitem):
        if _text(node.arg) != _USER_ID:
            return None
        attributes = node.node
    elif isinstance(node, nodes.Call) and _is_got(node, _USER_ID):
        attributes = node.node.node  # type: ignore[attr-defined]
    else:
        return None

    if not _is_member(attributes, _ATTRIBUTES):
        return None
    return attributes.node  # type: ignore[attr-defined]


def _is_got(node: nodes.Call, key: str) -> bool:
    """Return whether a call is `.get(key)` or `.get(key, default)`, nothing spread."""
    if node.kwargs or _spread(node) or not 1 <= len(node.args) <= 2:  # noqa: PLR2004
        return False
    return (
        isinstance(node.node, nodes.Getattr)
        and node.node.attr == "get"
        and _text(node.args[0]) == key
    )


def _text(node: nodes.Node) -> str | None:
    """Return the text of a literal, or of literals joined with `~` or `+`."""
    return text if (text := _string(node)) is not None else _folded(node)


def _is_person(value: str, *, any_case: bool) -> bool:
    """Return whether a value is the entity ID of a person, as it is looked up."""
    return any(
        entity_id.partition(".")[0] == _PERSON
        for entity_id in _entity_ids(value, any_case=any_case)
    )


def _step_written(node: nodes.Getattr | nodes.Getitem) -> str:
    """Return one step of reading a member, written in short: `.x`, `['x']`, `[...]`."""
    if isinstance(node, nodes.Getattr):
        return f".{node.attr}"
    if (key := _string(node.arg)) is not None:
        return f"['{key}']"
    return "[...]"


def _member_name(node: nodes.Getattr | nodes.Getitem) -> str | None:
    """Return the name or literal key after a dot or in brackets."""
    if isinstance(node, nodes.Getattr):
        return node.attr
    return _string(node.arg)


def _folded(node: nodes.Node) -> str | None:
    """Return the text literals joined with `~` or `+` make, or `None`."""
    if not isinstance(node, (nodes.Concat, nodes.Add)):
        return None
    parts = list(every_node(node))
    if not all(
        isinstance(part, (nodes.Concat, nodes.Add, nodes.Const)) for part in parts
    ):
        return None
    if not all(
        isinstance(part.value, str) for part in parts if isinstance(part, nodes.Const)
    ):
        return None
    try:
        value = node.as_const()
    except nodes.Impossible:
        return None
    return value if isinstance(value, str) else None


def _member_of(
    node: nodes.Node,
) -> tuple[nodes.Node, _Key, nodes.Node | None] | None:
    """Return what is looked into, by which key, and the default of `.get()`.

    `x.key`, `x['key']`, `x[0]`, `x[room]` and `x.get('key', default)`;
    `None` for anything else.
    """
    if isinstance(node, nodes.Getattr):
        return node.node, _Key(node.attr), None

    if isinstance(node, nodes.Getitem):
        return node.node, _Key(_literal_key(node.arg)), None

    if (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Getattr)
        and node.node.attr == "get"
        and 1 <= len(node.args) <= 2  # noqa: PLR2004
    ):
        default = node.args[1] if len(node.args) == 2 else None  # noqa: PLR2004
        return node.node.node, _Key(_literal_key(node.args[0])), default

    return None


def _combined_from(
    handed: list[nodes.Node], step: _Step, node: nodes.Filter | nodes.Call
) -> list[nodes.Node]:
    """Return the mappings `combine` may take the member at one key from.

    Each mapping goes over the ones before it (`combine`,
    extensions/functional.py), so a mapping written here that surely holds
    the key is the last one that counts. With `recursive`, that only holds
    for a value that is no mapping itself: two mappings under the key are
    merged, so then they all count.
    """
    if not isinstance(step, _Key):
        return handed

    merges = _keyword(node.kwargs, "recursive") is not None
    for position in range(len(handed) - 1, -1, -1):
        value = _value_at_key(handed[position], step)
        if value is None:
            continue

        if merges and not isinstance(value, (nodes.Const, nodes.List, nodes.Tuple)):
            return handed
        return handed[position:]

    return handed


def _value_at_key(container: nodes.Node, key: _Key) -> nodes.Node | None:
    """Return what a mapping written here holds at a key, if it surely does.

    The last one, where the key is written twice. None where the key is
    worked out when it renders, or the mapping is not written here.
    """
    if not isinstance(container, nodes.Dict) or key.key is None:
        return None

    for pair in reversed(container.items):
        if isinstance(pair.key, nodes.Const) and pair.key.value == key.key:
            return pair.value
    return None


def _has_key(container: nodes.Node, key: _Key) -> bool:
    """Return whether a mapping written here surely holds a key.

    Then `.get()` never hands on its default. Where the key is worked out
    when it renders, or the mapping is not written here, nobody can tell.
    """
    return _value_at_key(container, key) is not None


def _literal_key(node: nodes.Node) -> str | int | None:
    """Return a key written as a literal, or `None` for one nobody can tell."""
    if isinstance(node, nodes.Const) and isinstance(node.value, (str, int)):
        return node.value

    # Jinja reads `x[-1]` as the negative of 1, not as the constant -1.
    if (
        isinstance(node, nodes.Neg)
        and isinstance(node.node, nodes.Const)
        and isinstance(node.node.value, int)
    ):
        return -node.node.value
    return None


def _parts_at(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
    container: nodes.Node, step: _Step
) -> list[nodes.Node] | None:
    """Return what a container written here holds at one step.

    `None` when the node is no container: a list, a mapping, or a
    `namespace` or `dict` made of keywords.
    """
    if isinstance(container, (nodes.List, nodes.Tuple)):
        return _items_at(container.items, step)

    if isinstance(container, nodes.Dict):
        pairs = _kept_pairs(container)
        keys = [pair.key for pair in pairs]
        values = [pair.value for pair in pairs]
        if step is _Pick.VALUE:
            return values
        if isinstance(step, _Key) and step.key is None:
            return [
                pair.value
                for pair in pairs
                if not isinstance(pair.key, nodes.Const)
                or pair.key.value not in step.besides
            ]
        if isinstance(step, _Key):
            return [
                pair.value
                for pair in pairs
                if (
                    pair.key.value == step.key
                    if isinstance(pair.key, nodes.Const)
                    else step.told
                )
            ]
        return _items_at(keys, step)

    if isinstance(container, nodes.Call) and any(
        _is_name(container.node, name) for name in _CONTAINER_FUNCTIONS
    ):
        # A `dict` is a mapping like one written here; a namespace has no
        # values to go over.
        if step is _Pick.VALUE and _is_name(container.node, _DICT):
            return [keyword.value for keyword in container.kwargs]
        if not isinstance(step, _Key):
            return []
        return [
            keyword.value
            for keyword in container.kwargs
            if keyword.key == step.key
            or (step.key is None and keyword.key not in step.besides)
        ]

    return None


def _is_text(node: nodes.Node) -> bool:
    """Return whether a value is text written here: `'light.a'` or `'light.' ~ 'a'`."""
    return (isinstance(node, nodes.Const) and isinstance(node.value, str)) or _folded(
        node
    ) is not None


def _hides_parts(container: nodes.Node, step: _Step) -> str | None:
    """Return what makes a container hold more at a step than `_parts_at` gives.

    A key worked out when it renders, like `{'i' ~ 'n': x}`, may be any
    key. A `dict()` or `namespace()` handed a mapping or a spread holds
    what that holds too.
    """
    if isinstance(container, nodes.Dict):
        if isinstance(step, _Key) and any(
            not isinstance(pair.key, nodes.Const) for pair in container.items
        ):
            return "a key worked out"
        return None

    if (
        isinstance(container, nodes.Call)
        and isinstance(container.node, nodes.Name)
        and container.node.name in _CONTAINER_FUNCTIONS
        and (container.args or _spread(container))
    ):
        return f"{container.node.name}() handed a mapping"
    return None


def _kept_pairs(container: nodes.Dict) -> list[nodes.Pair]:
    """Return the pairs a mapping written here keeps.

    A key written twice keeps the place of the first and the value of the
    last, like Python's. A key worked out when it renders is kept as its own.
    """
    kept: dict[Any, nodes.Pair] = {}
    for pair in container.items:
        key = pair.key.value if isinstance(pair.key, nodes.Const) else id(pair)
        kept[key] = pair
    return list(kept.values())


def _names_a_file(key: nodes.Node) -> bool:
    """Return whether what a mapping holds at a key is the name of a file."""
    return isinstance(key, nodes.Const) and key.value in KEYS_NAMING_A_FILE


def _items_at(items: list[nodes.Node], step: _Step) -> list[nodes.Node]:
    """Return the items of a list a step takes, or a mapping's keys."""
    if step is _Pick.FIRST:
        return items[:1]
    if step is _Pick.LAST:
        return items[-1:]
    if step is _Pick.ANY:
        return list(items)
    if isinstance(step, _Key) and step.key is None:
        return list(items)
    if (
        isinstance(step, _Key)
        and isinstance(step.key, int)
        and -len(items) <= step.key < len(items)
    ):
        return [items[step.key]]
    return []


def _as_items(
    node: nodes.Node, use: _Use, pick: _Pick
) -> list[tuple[nodes.Node, _Use]]:
    """Return how a value is used whose items go into a list.

    `lamps | sort`, `lamps + more`, `lamps[1:]`: the list holds the items
    of `lamps`, in an order nobody can tell from here, so what is used of
    the list is any one item of `lamps`, or each of them where the list is
    taken whole. A list has no member by name. Handed to a lookup of one
    value, a list is no value it finds.
    """
    if use.path:
        step = use.path[0]
        if isinstance(step, _Key) and isinstance(step.key, str):
            return []
        return [(node, replace(use, path=(pick, *use.path[1:])))]

    if use.many:
        return [(node, replace(use, path=(pick,), whole=False))]
    return []


def _handed(hands: Hands, part: nodes.Node, use: _Use) -> list[tuple[nodes.Node, _Use]]:
    """Return how a part handed to a filter or function is used, by what it hands on."""
    if hands is Hands.VALUE:
        return [(part, use)]
    if hands is Hands.ITEMS:
        return _as_items(part, use, _Pick.ANY)
    if hands is Hands.VALUES:
        return _as_items(part, use, _Pick.VALUE)
    return [(part, _with_step(use, _PICKS[hands]))]


_PICKS = {Hands.FIRST: _Pick.FIRST, Hands.LAST: _Pick.LAST, Hands.ANY: _Pick.ANY}
# The place of the item they pick in a list; any for `ANY`.
_PLACE_PICKED: dict[Hands, int | None] = {
    Hands.FIRST: 0,
    Hands.LAST: -1,
    Hands.ANY: None,
}


def _bound_for(
    entry: HandingOn, positional: list[nodes.Node], keywords: list[nodes.Keyword]
) -> list[nodes.Node]:
    """Return what a filter or function that hands a value on is handed.

    By its parameters, the way Python binds them. With `*args`, every
    positional argument; a function that takes its values one by one
    (`spread`) takes several as the items of one list, unless the first is
    a list already.
    """
    if entry.handed == (_EVERY,):
        if not entry.spread:
            return positional
        if len(positional) > 1 and not isinstance(
            positional[0], (nodes.List, nodes.Tuple)
        ):
            return [nodes.List(positional)]
        return positional[:1]

    bound = dict(zip(entry.parameters, positional, strict=False))
    for keyword in keywords:
        if keyword.key in entry.parameters:
            bound.setdefault(keyword.key, keyword.value)
    return [bound[name] for name in entry.handed if name in bound]


# What the output holds so far, since its start or since the last comma.
_NOTHING, _TEXT, _VALUE = "nothing", "text", "value"


def _output_of(body: list[nodes.Node]) -> Output:
    """Return how what the top of a template writes out makes up its output."""
    if not _OutputWalk(split=False).joins(body):
        return Output.WHOLE
    if not _OutputWalk(split=True).joins(body):
        return Output.ITEMS
    return Output.JOINED


class _OutputWalk:  # pylint: disable=too-few-public-methods
    """A walk over what a template writes, along every way it may go.

    Not what it writes, only whether a value ever lands next to text or
    another value: in the same item when `split`, in the output otherwise.
    Each step takes the states the output may be in, and returns them.
    """

    def __init__(self, *, split: bool) -> None:
        """Walk for whole items of comma separated text, or for the whole."""
        self._split = split
        self._joined = False
        # What each loop leaves the output in, by the states it starts from.
        # A loop is walked more than once to see what a second run adds, so
        # loops inside loops would be walked twice as often with every one
        # around them. The same loop from the same states ends the same.
        self._loops: dict[tuple[int, frozenset[str]], frozenset[str]] = {}

    def joins(self, body: list[nodes.Node]) -> bool:
        """Return whether a value is ever written next to something else."""
        self._statements(body, frozenset({_NOTHING}))
        return self._joined

    def _statements(
        self, body: list[nodes.Node], states: frozenset[str]
    ) -> frozenset[str]:
        for node in body:
            states = self._statement(node, states)
        return states

    def _statement(self, node: nodes.Node, states: frozenset[str]) -> frozenset[str]:
        if isinstance(node, nodes.Output):
            for part in node.nodes:
                if isinstance(part, nodes.TemplateData):
                    states = self._text(part.data, states)
                else:
                    states = self._value(states)
            return states

        if isinstance(node, nodes.If):
            _tests, branches = _live_branches(node)
            return frozenset().union(
                *(self._statements(body, states) for body in branches)
            )

        if isinstance(node, nodes.For):
            return self._loop(node, states)

        if isinstance(node, (nodes.With, nodes.Scope, nodes.ScopedEvalContextModifier)):
            return self._statements(node.body, states)

        if isinstance(node, (nodes.CallBlock, nodes.FilterBlock, nodes.Include)):
            # Writes what nobody can tell from here.
            return self._value(states)

        # A macro or a block `set` writes into something else.
        return states

    def _loop(self, node: nodes.For, states: frozenset[str]) -> frozenset[str]:
        walked = (id(node), states)
        if (after := self._loops.get(walked)) is None:
            after = self._loops[walked] = self._loop_once(node, states)
        return after

    def _loop_once(self, node: nodes.For, states: frozenset[str]) -> frozenset[str]:
        count = _known_count(node)
        if count is not None:
            # Over a list written here, the body runs once per item. Twice
            # shows all there is: the second run starts where the first ended.
            for _ in range(min(count, 2)):
                states = self._statements(node.body, states)
            return states if count else self._statements(node.else_, states)

        # The `else` instead, or the body any number of times from where the
        # loop starts. Never both: the `else` runs only when the body never
        # does, so what it writes is not where the body starts.
        instead = self._statements(node.else_, states)
        reached = self._statements(node.body, states)
        while (more := reached | self._statements(node.body, reached)) != reached:
            reached = more
        return reached | instead

    def _value(self, states: frozenset[str]) -> frozenset[str]:
        if states - {_NOTHING}:
            self._joined = True
        return frozenset({_VALUE})

    def _text(self, text: str, states: frozenset[str]) -> frozenset[str]:
        pieces = text.split(",") if self._split else [text]
        for number, piece in enumerate(pieces):
            if number:
                states = frozenset({_NOTHING})
            if piece.strip():
                if _VALUE in states:
                    self._joined = True
                states = frozenset({_TEXT})
        return states


def _known_count(node: nodes.For) -> int | None:
    """Return how often a loop runs, when it goes over a list written here."""
    if node.test is not None or node.recursive:
        return None
    if isinstance(node.iter, (nodes.List, nodes.Tuple)):
        return len(node.iter.items)
    if not isinstance(node.iter, nodes.Dict):
        return None

    # A mapping holds each key once, however often it is written. A key
    # worked out when it renders may be one written next to it.
    if not all(isinstance(pair.key, nodes.Const) for pair in node.iter.items):
        return None
    return len(_kept_pairs(node.iter))


def read_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> TemplateReading:
    """Read one template for everything it names.

    `shadowed` holds the names the configuration around the template gives
    a meaning of its own, as `reference_extraction.names_given_to_templates`
    finds them: a call by one of those is not Home Assistant's lookup.

    Never raises. A template that cannot be read says why in `unread`.
    Not cached: what to keep, and for how long, is the caller's to decide.
    """
    try:
        tree, spans, raw_texts = _parse(template)
        return _Reader(tree, spans, shadowed, raw_texts).read()
    except _CouldNotRead as error:
        _say_once(template, error.unread, str(error))
        return TemplateReading(unread=error.unread)
    except RecursionError:
        _say_once(template, Unread.TOO_DEEP, "nested too deep")
        return TemplateReading(unread=Unread.TOO_DEEP)
    except TemplateError as error:
        _say_once(template, Unread.SYNTAX, str(error))
        return TemplateReading(unread=Unread.SYNTAX)


def template_tree(template: str) -> nodes.Template | None:
    """Return the syntax tree of a template, parsed the way the reader parses it.

    For whoever looks at the shape of a template, like what it works out,
    rather than at what it names. None for one that cannot be read: one an
    extension rewrites first, one too deep, or one that does not parse.
    """
    environment = _environment()
    try:
        if environment.preprocess(template) != template:
            return None
        return environment.parse(template)
    # The lexer turns a number into an int, which Python refuses past 4300
    # digits. Home Assistant cannot compile that template either.
    except RecursionError, TemplateError, ValueError:
        return None


def names_defined_where_true_in_template(template: str) -> frozenset[str]:
    """Return the names a template only renders true with, given a value.

    `{{ x is defined }}`, `{{ x is not undefined }}`, `{{ x }}` or
    `{{ x is number }}`, alone or joined with `and`, and nothing but
    whitespace around it: Home Assistant strips that off the result. Read
    as a template condition reads it: where it holds, each of those names
    was given a value.
    """
    if (tree := template_tree(template)) is None or len(tree.body) != 1:
        return frozenset()

    output = tree.body[0]
    if not isinstance(output, nodes.Output):
        return frozenset()

    parts = [
        node
        for node in output.nodes
        if not (isinstance(node, nodes.TemplateData) and not node.data.strip())
    ]
    if len(parts) != 1:
        return frozenset()
    try:
        return _holding_a_value(parts[0], undefined_too=True)
    except RecursionError:
        return frozenset()


@dataclass(frozen=True, slots=True)
class Token:
    """One token of a template, and where it sits in the template."""

    # Jinja's name for the kind of token, like `name`, `string` or `dot`.
    kind: str
    # As written: a string with its quotes.
    value: str
    start: int
    end: int


def tokens_in_template(template: str) -> list[Token] | None:
    """Return the tokens of a template, each with where it sits.

    Lexed the way the reader lexes, so the places are those of the spans:
    in code points of the template as the configuration holds it. Without
    whitespace, comments and the text around the tags: what is left is the
    code. For whoever has to point at a name, which the syntax tree only
    places by its line. None for a template that does not lex, or one an
    extension rewrites first.
    """
    environment = _environment()
    try:
        if environment.preprocess(template) != template:
            return None
        line_map = _LineMap(
            template, keep_trailing_newline=environment.keep_trailing_newline
        )
        raw_tokens = list(environment.lex(template))
        starts = _token_starts(line_map.lexed, raw_tokens)
    except _CouldNotRead, RecursionError, TemplateError, ValueError:
        return None

    return [
        Token(
            kind,
            value,
            line_map(start),
            line_map(start + len(value)),
        )
        for (_line, kind, value), start in zip(raw_tokens, starts, strict=True)
        if kind not in _NOT_CODE
    ]


# The tokens `tokens_in_template` leaves out: no code.
_NOT_CODE = frozenset(
    {"whitespace", "data", "comment", "comment_begin", "comment_end", "linecomment"}
    | {"linecomment_begin", "linecomment_end", "raw_begin", "raw_end"}
)


def _say_once(template: str, unread: Unread, detail: str) -> None:
    """Log at debug that a template could not be read, once per template."""
    key = hash(template)
    if key in _said or len(_said) >= _SAY_ONCE_LIMIT:
        return

    _said.add(key)
    LOGGER.debug(
        "Could not read the template '%s...' (%s): %s", template[:50], unread, detail
    )


def whole_literal_lookups(reading: TemplateReading) -> TemplateReading:
    """Return a reading with only what it looks up by a literal written whole.

    For a template read where nothing around it gives its names a value or
    takes its output as a reference, like the markdown card on a dashboard.
    What is left is what the template is sure to look up, as typed:
    `states('sensor.gone')`, a literal a `set` hands on, each item of a list
    handed to `expand`, and `states.sensor.gone` spelled out as names.

    Not a value worked out while it renders, `'sensor.' ~ 'gone'`, nor one
    Jinja folds from several, `'sensor.' 'gone'`: neither is typed anywhere
    as it is looked up. Nor the text of a `raw` block, which nothing on a
    dashboard renders again. Nor what is compared, handed on or written out:
    only a lookup is sure to find nothing. And no names: nothing gives them
    a value.

    The attributes and states it pairs with such an entity stay, when they
    are written whole too (`_is_pair_written_whole`). A state only where it
    is held to be that one state, `is_state('light.porch', 'on')`: a guard
    like `!= 'none'`, or a list, works fine naming a state that never
    happens.

    The views read the result the way they read any other reading.
    """
    # The pairs of one comparison share its list. Asked once per list, not
    # once per pair, or a guard of a thousand states is gone through a
    # thousand times.
    one_state_lists: dict[int, bool] = {}
    return TemplateReading(
        findings=tuple(
            finding for finding in reading.findings if _is_looked_up_whole(finding)
        ),
        attributes=tuple(
            pair for pair in reading.attributes if _is_pair_written_whole(pair)
        ),
        states=tuple(
            pair
            for pair in reading.states
            if _is_pair_written_whole(pair)
            and not pair.negative
            and _names_one_state(pair.listed, one_state_lists)
        ),
        unread=reading.unread,
    )


def _is_looked_up_whole(finding: Finding) -> bool:
    """Return whether a finding is a lookup of a literal written whole."""
    return (
        finding.how is How.LOOKED_UP
        and not finding.in_raw
        and _is_written_whole(finding)
    )


def _names_one_state(listed: tuple[str, ...], asked: dict[int, bool]) -> bool:
    """Return whether a comparison names one state, asked once per list."""
    if (answer := asked.get(id(listed))) is None:
        answer = asked[id(listed)] = len(set(listed)) == 1
    return answer


def _is_pair_written_whole(pair: Pair) -> bool:
    """Return whether both halves of a pair are written whole.

    The entity as a lookup of a literal. The other half as one literal, or
    spelled out as a name after an entity that is too:
    `states.climate.hall.attributes.temperature`. Without a span after any
    other entity it may as well be worked out, `'temp' ~ 'erature'`, and
    the reading does not say which.
    """
    if pair.named or not _is_looked_up_whole(pair.entity):
        return False
    if pair.span is None:
        return pair.entity.lookup == _STATES_OBJECT.lookup
    return not pair.span.folded


def _is_written_whole(finding: Finding) -> bool:
    """Return whether a finding is one literal, typed as it is looked up.

    Without a span it is either spelled out after `states.`, which is the
    entity ID written out as names, or worked out from several pieces.
    """
    if finding.span is None:
        return finding.lookup == _STATES_OBJECT.lookup
    return not finding.span.folded


def entity_ids_in_reading(
    reading: TemplateReading,
    *,
    written_is_reference: bool = False,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the entity IDs a template reading names.

    The literals that may be an entity ID and are one: lower cased where
    Home Assistant lower cases them, and never one of the placeholders
    (`NEVER_AN_ENTITY_PREFIXES`). What the template writes out counts when its
    output is a reference (`written_is_reference`, see
    `templates_in_configuration`): then comma separated text is split, like
    `cv.comp_entity_ids` does.

    `given` holds the values the configuration gives names the template
    leaves open, like a plain `variables:` value, as
    `values_given_to_templates` hands them over. The part of each the
    template uses is taken from it: an item of a list, a member of a
    mapping. A name not in it, or a part that is no text, finds nothing.

    A value written next to other text is not what is looked up, so what is
    written out only counts where each value is an item of the output.
    """
    given = given or {}
    entity_ids: set[str] = set()
    written_counts = written_is_reference and reading.output is not Output.JOINED

    for finding in reading.findings:
        if Kind.ENTITY_ID in finding.kinds:
            entity_ids.update(_entity_ids(finding.value, any_case=finding.any_case))

    if written_counts:
        for finding in reading.written:
            entity_ids.update(_entity_ids(finding.value, any_case=True, split=True))

    for finding in reading.names:
        if finding.how is How.WRITTEN and not written_counts:
            continue
        if Kind.ENTITY_ID not in finding.kinds:
            continue
        for value in given.get(finding.value, ()):
            for text in _given_text(value, finding):
                entity_ids.update(
                    _entity_ids(
                        text,
                        any_case=finding.any_case,
                        split=finding.how is How.WRITTEN,
                    )
                )

    return frozenset(entity_ids)


def _given_text(value: Any, finding: Finding) -> list[str]:
    """Return the text a value the configuration gives is, where a template uses it.

    Taken step by step: a pick of a list, a member of a mapping. A step on
    text takes a character, which is nothing. What is left at the end is
    read like a list or a mapping written in the template would be.
    """
    held = [value]
    for step in finding.path:
        held = [part for each in held for part in _given_parts(each, step)]

    found = [part for each in held for part in _given_whole(each, finding)]
    return [
        text for text in found if isinstance(text, str) and not is_template_string(text)
    ]


def _given_whole(value: Any, finding: Finding) -> list[Any]:
    """Return what a value the configuration gives holds, used as a whole.

    The same rule `_Reader._container` has for a literal: a list counts
    only for a use that takes several, a mapping by its keys there, and by
    its values too where all of it goes.
    """
    if isinstance(value, list):
        if not finding.many:
            return []
        return [part for item in value for part in _given_whole(item, finding)]

    if isinstance(value, dict):
        found: list[Any] = []
        for key, held in value.items():
            if finding.many:
                found.extend(_given_whole(key, finding))
            if finding.whole and key not in KEYS_NAMING_A_FILE:
                found.extend(_given_whole(held, finding))
        return found

    return [value]


def _given_parts(value: Any, step: _Step) -> list[Any]:
    """Return what a list or a mapping the configuration gives holds at one step."""
    if isinstance(value, list):
        return _items_at(value, step)
    if not isinstance(value, dict):
        return []

    if step is _Pick.VALUE:
        return list(value.values())
    if isinstance(step, _Key) and step.key is None:
        return [held for key, held in value.items() if key not in step.besides]
    if isinstance(step, _Key):
        return [value[step.key]] if step.key in value else []
    return _items_at(list(value), step)


def _entity_ids(value: str, *, any_case: bool, split: bool = False) -> list[str]:
    """Return the entity IDs one value is, as Home Assistant would look it up."""
    values = [part.strip() for part in value.split(",")] if split else [value]
    found = []
    for candidate in values:
        entity_id = candidate.lower() if any_case else candidate
        if entity_id.startswith(NEVER_AN_ENTITY_PREFIXES):
            continue
        if valid_entity_id(entity_id):
            found.append(entity_id)
    return found


def entity_ids_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    written_is_reference: bool = False,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the entity IDs a template names.

    Action names included: which names are actions is the caller's to know,
    not the template's.
    """
    return entity_ids_in_reading(
        read_template(template, shadowed),
        written_is_reference=written_is_reference,
        given=given,
    )


# The lookups of the state machine that take what they are handed as entity
# IDs and nothing else. Handed text that is no entity ID, `states`,
# `is_state`, `state_attr` and the rest find nothing, and the two translated
# ones raise. So does `states['cover.blind.position']`: with a dot in it, the
# subscript is an entity ID or the template fails. `expand` too: it takes a
# list, a group or a state as well, but text it only takes as one entity ID,
# commas and all. Not `closest` and `distance`, which take a place as text too.
_ONE_ENTITY_LOOKUPS = frozenset(
    {"expand", "has_value", "is_state", "is_state_attr", "state_attr"}
    | {"state_attr_translated", "state_translated", "states"}
    | {_STATES_SUBSCRIPT.lookup}
)


def not_entity_ids_in_reading(reading: TemplateReading) -> frozenset[str]:
    """Return the literals a template reading looks up as an entity that are no entity ID.

    `states('cover.blind.current_position')` finds nothing, whatever the
    house looks like. As written, and only a literal: a value built from
    pieces, or one a name holds, is whatever it is when it renders.
    `states.cover.blind` is names, not a literal. What
    `entity_filtering.is_not_an_entity_id` lets go is let go here too.
    """
    return frozenset(
        finding.value
        for finding in reading.findings
        if finding.how is How.LOOKED_UP
        and finding.lookup in _ONE_ENTITY_LOOKUPS
        and finding.span is not None
        and is_not_an_entity_id(finding.value)
    )


def not_entity_ids_in_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the literals a template looks up as an entity that are no entity ID."""
    return not_entity_ids_in_reading(read_template(template, shadowed))


@dataclass(frozen=True, slots=True)
class ProbedAttribute:
    """An attribute read only to find out whether the entity has it.

    `state_attr(lamp, 'off_brightness') is not none`: only some lights have
    it, and the template asks so it can leave the others alone. That works
    fine on an entity that never had it. That is how a guard is written,
    the way `not_to: unavailable` is for a state. So the attribute checker
    judges these by a rule of its own, and needs to know.

    An attribute read for what it holds is no `ProbedAttribute`, only the
    text.
    """

    attribute: str


def attribute_pairs_in_reading(
    reading: TemplateReading,
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
    fixed: Mapping[str, frozenset[str]] | None = None,
) -> frozenset[tuple[str, str | ProbedAttribute]]:
    """Return the (entity ID, attribute) pairs a template reading names.

    The entity the way `entity_ids_in_reading` takes it, `given` too; the
    attribute as written. An attribute only asked about is a
    `ProbedAttribute`, unless it is read outright too.

    `fixed` holds the variables known to hold only the text listed, see
    `reference_extraction.fixed_variables`. An attribute read only where a
    branch holds one to text it never holds is never read: it is left out.
    """
    given = _held_to_go_through_again(given)
    return read_outright_wins(
        (entity_id, ProbedAttribute(pair.value) if pair.probed else pair.value)
        for pair in reading.attributes
        if not fixed or not _ruled_out(pair, fixed)
        for entity_id in _paired_entity_ids(pair, given)
    )


def _ruled_out(pair: Pair, fixed: Mapping[str, frozenset[str]]) -> bool:
    """Return whether a branch around a pair holds a variable to what it never is."""
    return any(
        variable in fixed and fixed[variable].isdisjoint(keys)
        for variable, keys in pair.guards
    )


def read_outright_wins(
    pairs: Iterable[tuple[str, str | ProbedAttribute]],
) -> frozenset[tuple[str, str | ProbedAttribute]]:
    """Return the pairs without a probe of an attribute also read outright.

    Read outright, it has to be there, whatever the probe asks. Kept, the
    probe would only be reported a second time, as the same line. For the
    pairs of one owner only, like one automation: another owner that only
    asks is judged on its own.
    """
    pairs = frozenset(pairs)
    return frozenset(
        (entity_id, named)
        for entity_id, named in pairs
        if not isinstance(named, ProbedAttribute)
        or (entity_id, named.attribute) not in pairs
    )


@dataclass(frozen=True, slots=True)
class ComparedState:
    """A state named in a comparison that says more than the state alone.

    Held to be one of a list, `in ['on', 'home']`, or held to not be it,
    `!= 'none'`, `not in [...]` or `not_to: unavailable`. Both work fine
    while naming a state the entity is never in: the list as long as one of
    its other states can happen, the negative one always. That is how a
    guard is written. So the state checker judges these by rules of their
    own, and needs to know how the state was named.

    A state held to be that one state is no `ComparedState`, only the text.
    """

    state: str
    # Named as what the state must not be.
    negative: bool
    # Every state the comparison names, this one too.
    listed: frozenset[str]


def compared_states(
    states: Iterable[str], *, negative: bool = False
) -> list[str | ComparedState]:
    """Return the states one comparison names, each with how it was named.

    One state, held to be just that, is only the text.
    """
    listed = frozenset(states)
    if not negative and len(listed) == 1:
        return [*listed]
    return [ComparedState(state, negative=negative, listed=listed) for state in listed]


def state_pairs_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[tuple[str, str | ComparedState]]:
    """Return the (entity ID, state) pairs a template reading names.

    A state held to be one of a list, or held to not be it, is a
    `ComparedState`, named the way `compared_states` names it.
    """
    given = _held_to_go_through_again(given)
    found: set[tuple[str, str | ComparedState]] = set()

    # The pairs of one comparison share the list of states it names. Named
    # once per list, not once per pair, or a list of a thousand states is
    # gone through a thousand times.
    named_per_list: dict[tuple[int, bool], dict[str, str | ComparedState]] = {}
    for pair in reading.states:
        key = (id(pair.listed), pair.negative)
        if (named := named_per_list.get(key)) is None:
            named = named_per_list[key] = {
                state if isinstance(state, str) else state.state: state
                for state in compared_states(pair.listed, negative=pair.negative)
            }

        found.update(
            (entity_id, named[pair.value])
            for entity_id in _paired_entity_ids(pair, given)
        )
    return frozenset(found)


def _held_to_go_through_again(
    given: Mapping[str, Iterable[Any]] | None,
) -> dict[str, tuple[Any, ...]]:
    """Return the values given to names, held so every pair can go through them.

    Several pairs may name the same entity, and an iterable that is gone
    through once would be empty for the second.
    """
    return {name: tuple(values) for name, values in (given or {}).items()}


def _paired_entity_ids(pair: Pair, given: Mapping[str, Iterable[Any]]) -> list[str]:
    """Return the entity IDs the entity of a pair is, a name filled in from `given`."""
    entity = pair.entity
    if not pair.named:
        return _entity_ids(entity.value, any_case=entity.any_case)

    return [
        entity_id
        for value in given.get(entity.value, ())
        for text in _given_text(value, entity)
        for entity_id in _entity_ids(text, any_case=entity.any_case)
    ]


def attribute_pairs_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
    fixed: Mapping[str, frozenset[str]] | None = None,
) -> frozenset[tuple[str, str | ProbedAttribute]]:
    """Return the (entity ID, attribute) pairs a template names."""
    return attribute_pairs_in_reading(
        read_template(template, shadowed), given=given, fixed=fixed
    )


def state_pairs_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[tuple[str, str | ComparedState]]:
    """Return the (entity ID, state) pairs a template names."""
    return state_pairs_in_reading(read_template(template, shadowed), given=given)


def _looked_up(
    reading: TemplateReading, given: Mapping[str, Iterable[Any]] | None
) -> Iterator[tuple[Finding, str]]:
    """Yield each value a template reading hands a lookup, with what it was found as.

    A literal as written. A name left to whoever renders the template is
    filled in from `given` the way `entity_ids_in_reading` fills it in.
    Compared, handed on or written out is no lookup of a registry. Nor is
    empty text: nothing has an empty ID or name, so it is what a variable
    holds when there is nothing to look up, like `default('')`.
    """
    for finding in reading.findings:
        if finding.how is How.LOOKED_UP and finding.value.strip():
            yield finding, finding.value

    given = _held_to_go_through_again(given)
    for finding in reading.names:
        if finding.how is not How.LOOKED_UP:
            continue
        for value in given.get(finding.value, ()):
            for text in _given_text(value, finding):
                if text.strip():
                    yield finding, text


# `device_attr` and `is_device_attr` take a value with a dot the way
# `device_id` does, and one without as a device ID (`LOOKUPS`).
_BY_THE_DOT = frozenset({"device_attr", "is_device_attr"})


def _kinds(finding: Finding, value: str) -> tuple[Kind, ...]:
    """Return what one value handed to a lookup may be, in the order tried."""
    if finding.lookup not in _BY_THE_DOT:
        return finding.kinds
    if "." in value:
        return tuple(kind for kind in finding.kinds if kind is not Kind.DEVICE_ID)
    return (Kind.DEVICE_ID,)


def device_ids_in_reading(
    reading: TemplateReading,
    kind: str = "any",
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the device IDs a template reading looks up.

    Every value a lookup may take as a device ID. Where that is all it
    takes (`device_entities`, `device_attr` without a dot), as written.
    Where it takes something else too, only a value shaped like the IDs
    Home Assistant hands out: a device ID has one shape, and anything else
    is one of the other kinds.

    An area made before Home Assistant named areas after themselves has
    that shape too. `area_name` and `labels` take an area by its ID as
    well, so what they are handed is a device only when no area has it.
    Which areas there are is for the caller to ask. `kind` is `devices` for
    what the other lookups are handed, `devices_or_areas` for what those
    two are, and `any` for both.
    """
    found: set[str] = set()
    for finding, value in _looked_up(reading, given):
        kinds = _kinds(finding, value)
        if Kind.DEVICE_ID not in kinds:
            continue
        tries_an_area = Kind.AREA_ID in kinds
        if kind == "devices" and tries_an_area:
            continue
        if kind == "devices_or_areas" and not tries_an_area:
            continue
        if kinds == (Kind.DEVICE_ID,) or is_device_id_shaped(value):
            found.add(value)
    return frozenset(found)


def device_ids_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the device IDs a template looks up.

    Also where a lookup of an area, a floor or a label falls back to a
    device: Home Assistant looks a device ID up there too.
    """
    return device_ids_in_reading(read_template(template, shadowed), given=given)


# The lookups the area, floor and label repairs read, by how what they are
# handed is resolved: those that take an ID, a name or an alias of that
# registry, and anything else only in a shape of its own.
# `labels()` takes an entity, a device or an area by ID and hands back
# their labels. What has neither shape can only be an area, so it is read
# with the area lookups.
# `floor_id()` and `floor_name()` take an area's name too, to give the
# floor it is on, and an area's name looks no different from a floor's name
# or ID. They are read apart, as `floors_or_areas`: wrong only when neither
# a floor nor an area has it. `floor_areas()` and `floor_entities()` are
# not: handed an area's name they find nothing
# (`FloorExtension._floor_id_or_name`).
_REGISTRY_LOOKUPS: dict[str, frozenset[str]] = {
    "areas": frozenset(
        {"area_devices", "area_entities", "area_id", "area_name", "labels"}
    ),
    "floors": frozenset({"floor_areas", "floor_entities"}),
    "floors_or_areas": frozenset({"floor_id", "floor_name"}),
    "labels": frozenset(
        {
            "label_areas",
            "label_description",
            "label_devices",
            "label_entities",
            "label_id",
            "label_name",
        }
    ),
    # The lookups that take a name or an alias, never an ID: what they are
    # handed is a name, even when it is spelled like the ID.
    "areas_by_name": frozenset({"area_id"}),
    "floors_by_name": frozenset({"floor_id"}),
    "labels_by_name": frozenset({"label_id"}),
    # The two that take an area's name, but only once no floor has what
    # they are handed. `floor_name` tries a floor ID first, `floor_id` a
    # floor's name and aliases. An area ID neither ever takes. Which floors
    # there are is for the caller to ask: that changes, what a template says
    # does not.
    "floor_ids_first": frozenset({"floor_name"}),
    "floor_names_first": frozenset({"floor_id"}),
}


def registry_lookups_in_reading(
    reading: TemplateReading,
    kind: str,
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return what a template reading hands the lookups by area, floor or label.

    `kind` is `areas`, `floors`, `floors_or_areas` or `labels`, see
    `_REGISTRY_LOOKUPS`. What is found is as written: an ID, a name, an
    alias or anything else. A lookup that also takes an entity ID or a
    device ID takes a value shaped like one as that, so it is the entity's
    or the device's, not this registry's.
    """
    lookups = _REGISTRY_LOOKUPS[kind]
    found: set[str] = set()
    for finding, value in _looked_up(reading, given):
        if finding.lookup not in lookups:
            continue
        if Kind.ENTITY_ID in finding.kinds and valid_entity_id(value):
            continue
        if Kind.DEVICE_ID in finding.kinds and is_device_id_shaped(value):
            continue
        found.add(value)
    return frozenset(found)


def registry_lookups_in_template(
    template: str,
    kind: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return what a template hands the lookups by area, floor or label.

    See `registry_lookups_in_reading`.
    """
    return registry_lookups_in_reading(
        read_template(template, shadowed), kind, given=given
    )


# The lookups whose values are named with every kind they may be: those the
# ruling on lookups that take more than one kind covers (Frenck,
# 2026-11-29). Home Assistant tries the kinds in order, so a value is wrong
# only when none of them has it.
_NAMED_WITH_THEIR_KINDS = frozenset(
    {"area_devices", "area_entities", "area_id", "area_name", "device_attr"}
    | {"device_id", "device_name", "floor_areas", "floor_entities", "floor_id"}
    | {"floor_name", "is_device_attr", "label_areas", "label_description"}
    | {"label_devices", "label_entities", "label_id", "label_name", "labels"}
)


def lookups_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[tuple[str, str]]:
    """Return what a template reading hands the registry lookups, and what it may be.

    `(value, "kind, kind")`: the value as written, and every kind it may
    be in the order Home Assistant tries them, like `("kitchen", "entity
    ID, device ID, area ID")` for `labels('kitchen')`.
    """
    return frozenset(
        (value, ", ".join(_kinds(finding, value)))
        for finding, value in _looked_up(reading, given)
        if finding.lookup in _NAMED_WITH_THEIR_KINDS
    )


def lookups_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[tuple[str, str]]:
    """Return what a template hands the registry lookups, and what it may be."""
    return lookups_in_reading(read_template(template, shadowed), given=given)


def config_entry_ids_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[str]:
    """Return the config entry IDs a template reading looks up, as written."""
    return frozenset(
        value
        for finding, value in _looked_up(reading, given)
        if Kind.CONFIG_ENTRY_ID in finding.kinds
    )


def config_entry_ids_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the config entry IDs a template looks up, as written."""
    return config_entry_ids_in_reading(read_template(template, shadowed), given=given)


def integrations_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[str]:
    """Return what a template reading hands `integration_entities`, as written.

    The title of a config entry, and failing that the domain of an
    integration (`ConfigEntryExtension.integration_entities`).
    """
    return frozenset(
        value
        for finding, value in _looked_up(reading, given)
        if Kind.INTEGRATION in finding.kinds
    )


def integrations_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return what a template hands `integration_entities`, as written."""
    return integrations_in_reading(read_template(template, shadowed), given=given)


def _held_against(
    reading: TemplateReading, kind: Kind, given: Mapping[str, Iterable[Any]] | None
) -> frozenset[str]:
    """Return the literals a template reading holds one kind of ID against, as written.

    A name left to whoever renders the template is filled in from `given`
    the way `entity_ids_in_reading` fills it in. So is a person that is a
    name: what is held against its user counts only where it is given one.
    """
    given = _held_to_go_through_again(given)

    # Whether each name a person is left to is given one, worked out once
    # per name and part, however many comparisons hold its user.
    given_a_person: dict[Finding | None, bool] = {}

    def _counts(finding: Finding) -> bool:
        if (known := given_a_person.get(finding.person)) is None:
            known = given_a_person[finding.person] = _is_given_a_person(
                finding.person, given
            )
        return known

    found = {
        finding.value
        for finding in reading.findings
        if kind in finding.kinds and _counts(finding)
    }

    for finding in reading.names:
        if kind not in finding.kinds or not _counts(finding):
            continue
        for value in given.get(finding.value, ()):
            found.update(_given_text(value, finding))
    return frozenset(found)


def _is_given_a_person(
    person: Finding | None, given: Mapping[str, Iterable[Any]]
) -> bool:
    """Return whether a name a person is left to is given one, or there is no such name."""
    if person is None:
        return True

    return any(
        _is_person(text, any_case=person.any_case)
        for value in given.get(person.value, ())
        for text in _given_text(value, person)
    )


def trigger_ids_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[str]:
    """Return the literals a template reading holds `trigger.id` against, as written."""
    return _held_against(reading, Kind.TRIGGER_ID, given)


def trigger_ids_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the literals a template holds `trigger.id` against, as written.

    A `trigger` the configuration gives a value is still the run's, see
    `_Reader._is_the_runs_trigger`.
    """
    return trigger_ids_in_reading(read_template(template, shadowed), given=given)


def user_ids_in_reading(
    reading: TemplateReading, *, given: Mapping[str, Iterable[Any]] | None = None
) -> frozenset[str]:
    """Return the literals a template reading holds the ID of a user against, as written."""
    return _held_against(reading, Kind.USER_ID, given)


def user_ids_in_template(
    template: str,
    shadowed: frozenset[str] = frozenset(),
    *,
    given: Mapping[str, Iterable[Any]] | None = None,
) -> frozenset[str]:
    """Return the literals a template holds the ID of a user against, as written.

    The user behind a context, and the user of a person. Whatever the
    literal is: telling a user ID apart from anything else is up to the
    caller.
    """
    return user_ids_in_reading(read_template(template, shadowed), given=given)


def called_names_in_reading(reading: TemplateReading, **_given: Any) -> frozenset[str]:
    """Return the bare names a template reading calls without giving them a value.

    A value the configuration gives a name is data, never something to
    call, so what it holds says nothing here.
    """
    return frozenset(reading.called)


def called_names_in_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the bare names a template calls without giving them a value.

    A name in `shadowed` is the configuration's, and so never counted.
    """
    return called_names_in_reading(read_template(template, shadowed))


def read_names_in_reading(reading: TemplateReading, **_given: Any) -> frozenset[str]:
    """Return the bare names a template reading reads without giving them a value.

    Not those it calls: see `called_names_in_reading`.
    """
    return frozenset(reading.read)


def read_names_in_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the bare names a template reads without giving them a value.

    A name in `shadowed` is the configuration's, and so never counted.
    """
    return read_names_in_reading(read_template(template, shadowed))


class FunctionUse(StrEnum):
    """How a template uses one of the functions of its environment."""

    # `states('sensor.x')`
    CALLED = "called"
    # `'sensor.x' | states`
    FILTER = "filter"
    # `'sensor.x' is has_value`
    TEST = "test"
    # `states.sensor.x`, read two steps deep
    READ_DEEP = "read deep"


def functions_used_in_reading(
    reading: TemplateReading, **_given: Any
) -> frozenset[tuple[FunctionUse, str]]:
    """Return what a template reading calls, filters and tests with, each by how.

    The calls of names it gives no value, like `called_names_in_reading`,
    every filter and test, which no name of the template's hides, and the
    names it gives no value read two steps deep, as written.
    """
    return frozenset(
        [
            *((FunctionUse.CALLED, name) for name in reading.called),
            *((FunctionUse.FILTER, name) for name in reading.filtered),
            *((FunctionUse.TEST, name) for name in reading.tested),
            *((FunctionUse.READ_DEEP, read) for read in reading.read_deep),
        ]
    )


def states_used_as_numbers_in_reading(
    reading: TemplateReading, **_given: Any
) -> frozenset[StateAsNumber]:
    """Return the states a template reading uses as a number, as they are.

    What the configuration gives a name says nothing here: a state handed
    in a name is not one as it is, the name may hold anything.
    """
    return frozenset(reading.used_as_numbers)


def states_used_as_numbers_in_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[StateAsNumber]:
    """Return the states a template uses as a number, as they are.

    With `states` in `shadowed`, the configuration gives it a value of its
    own, and nothing is counted.
    """
    return states_used_as_numbers_in_reading(read_template(template, shadowed))


def states_compared_with_numbers_in_reading(
    reading: TemplateReading, **_given: Any
) -> frozenset[StateComparedWithNumber]:
    """Return the states a template reading holds equal to a number or a boolean.

    What the configuration gives a name says nothing here, like for the
    states used as numbers: the name may hold anything.
    """
    return frozenset(reading.compared_with_numbers)


def states_compared_with_numbers_in_template(
    template: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[StateComparedWithNumber]:
    """Return the states a template holds equal to a number or a boolean.

    With `states` or `is_state` in `shadowed`, the configuration gives it a
    value of its own, and nothing by it is counted.
    """
    return states_compared_with_numbers_in_reading(read_template(template, shadowed))


def is_template_string(value: str) -> bool:
    """Check if a string looks like a Jinja2 template.

    All three of Jinja's delimiters, comments included. A comment on its own
    is a template as far as Home Assistant is concerned, and it will take one
    as a shorthand condition, so anything that does not know that reads it as
    the name of an integration instead. #1520.

    Stricter than `homeassistant.helpers.template.is_template_string`, which
    is happy with an opening delimiter and no closing one. That is deliberate
    and tested: a half-written template is not something to go extracting
    references out of.
    """
    if not isinstance(value, str):
        return False
    return (
        ("{{" in value and "}}" in value)
        or ("{%" in value and "%}" in value)
        or ("{#" in value and "#}" in value)
    )


# Where Home Assistant takes text and never renders it: the states a state
# trigger, Spook's own included, waits for, and the ones a state condition
# passes on. `helpers/event.py` `process_state_match` and the state condition
# compare the text itself with the state, or the attribute. Only these: other
# triggers and conditions with a key of the same name are not this, and the
# `for` next to them is rendered.
_STATE_TRIGGER_KEYS = ("from", "not_from", "to", "not_to")
_STATE_CONDITION_KEYS = ("state",)
_SPOOK_STATE_CHANGED = "spook.state_changed"


def _compared_as_text(
    config: dict[str, Any],
) -> tuple[dict[str, Any], tuple[str, ...]] | None:
    """Return where a trigger or condition keeps what it compares as text.

    The mapping that holds those values, and their keys: the trigger or
    condition itself, or the `options` of Spook's own state trigger.
    """
    if config.get("condition") == "state":
        return config, _STATE_CONDITION_KEYS

    # `trigger` is also the list of triggers itself, in old style configs.
    kind = config.get("trigger", config.get("platform"))
    if "condition" in config or not isinstance(kind, str):
        return None
    if kind == "state":
        return config, _STATE_TRIGGER_KEYS
    if kind == _SPOOK_STATE_CHANGED and isinstance(
        options := config.get("options"), dict
    ):
        return options, _STATE_TRIGGER_KEYS
    return None


def values_compared_as_text(config: Any) -> list[tuple[str, Any]]:
    """Return what a trigger or condition compares as text, by its key.

    One for every item of a list. Home Assistant never renders any of it,
    so a template in there is never one: it is text nothing ever is.
    """
    if not isinstance(config, dict) or (found := _compared_as_text(config)) is None:
        return []

    holder, keys = found
    return [
        (key, value)
        for key in keys
        if key in holder
        for value in (holder[key] if isinstance(holder[key], list) else [holder[key]])
    ]


def without_values_compared_as_text(config: dict[str, Any]) -> dict[str, Any]:
    """Return a trigger or condition without what it compares as text.

    The very same mapping when there is nothing of that in it. Only for a
    trigger, a condition or a step: under a payload, a key like `to` or
    `state` is somebody's own data.
    """
    if (found := _compared_as_text(config)) is None:
        return config

    holder, keys = found
    if not any(key in holder for key in keys):
        return config

    kept = {key: value for key, value in holder.items() if key not in keys}
    if holder is config:
        return kept
    return {**config, "options": kept}


# Where a configuration gives its templates a value, and where it does not:
# what is handed to an action, or fired with an event, belongs to whatever
# gets it.
_VARIABLE_BLOCKS = frozenset({"trigger_variables", "variables"})
_PAYLOAD_KEYS = frozenset(
    {"data", "data_template", "event_data", "event_data_template", "service_data"}
)

# Where Home Assistant takes what a template writes out as entity IDs.
_ENTITY_ID_KEY = "entity_id"
# Where it takes what a template writes out as other things to act on. Not
# entities for the readers of entity IDs, but a target all the same.
_THING_ID_KEYS = frozenset({"area_id", "device_id", "floor_id", "label_id"})
# What holds a target of an action, where those keys are one. Not the data
# of an event, nor a variable that happens to be called `area_id`.
_TARGET_HOLDERS = frozenset({"target", "data", "data_template", "service_data"})
# A repeat, the items it goes over, and the name each item gets: `repeat.item`
# (`_async_do_step_repeat`, helpers/script.py). Its steps, and its `while` and
# `until`, are run with the `repeat` of the loop; its `for_each` and `count`
# are rendered before that.
_REPEAT = "repeat"
_FOR_EACH = "for_each"
_ITEM = "item"
_IN_LOOP = frozenset({"sequence", "until", "while"})
# `stop` with `response_variable` hands that variable to whoever called the
# script (`_async_step_stop`, helpers/script.py). What it holds is used out
# of sight, like what is handed to a macro.
_STOP = "stop"
_RESPONSE_VARIABLE = "response_variable"
# The keys of a template entity whose own keys are somebody's choice: the
# `attributes`, each one a template named as the user likes. A legacy
# `attribute_templates` is validated into these, and its `variables` are a
# variable block already. An attribute called `state` next to one called
# `condition` is still only an attribute.
TEMPLATE_ENTITY_DATA_KEYS = frozenset({"attributes"})

# Keys that hold somebody's own values, all the way down: data, variables,
# the items a repeat goes over, and the attributes of a template entity.
# Never a trigger or a condition.
_DATA_KEYS = _PAYLOAD_KEYS | _VARIABLE_BLOCKS | TEMPLATE_ENTITY_DATA_KEYS | {_FOR_EACH}


@per_configuration
def templates_in_configuration(config: Any) -> list[tuple[str, bool]]:
    """Return each template of a configuration, and whether its output is a reference.

    In the order the configuration holds them, every time one comes back.
    A templated key of data counts too, before its value. The output is a
    reference under `entity_id`, and anywhere in a variable a script hands
    out as its response.

    Remembered per configuration (`per_configuration`): what is handed out
    is shared, so whoever gets it reads it and never changes it.
    """
    return [
        (template, reference)
        for template, reference, _ in _templates_in_loops(config).found
    ]


@dataclass(frozen=True, slots=True)
class _TemplatesInLoops:
    """Each template of a configuration, with the loop it sits in.

    `found` is the template, whether its output is a reference, and the
    loop: an index into `loops`, or `None` outside of any. A loop is the
    items its `for_each` lists, empty for any other repeat, and `around`
    holds the loop each one sits in, by the same index.

    `handed_on` are the variables a step in a loop sets from a template:
    the loop, the name, and the template. One that is `repeat.item` and
    nothing else holds the items of that loop (`_handed_on_in_loop`).

    `targets` are the templates written out as an area, device, floor or
    label to act on, with their loop, for what only running tells.
    """

    found: list[tuple[str, bool, int | None]] = field(default_factory=list)
    loops: list[tuple[Any, ...]] = field(default_factory=list)
    around: list[int | None] = field(default_factory=list)
    handed_on: list[tuple[int, str, str]] = field(default_factory=list)
    targets: set[tuple[str, int | None]] = field(default_factory=set)


@per_configuration
def _templates_in_loops(config: Any) -> _TemplatesInLoops:
    """Return each template of a configuration, with the loop it sits in.

    Remembered per configuration, like `templates_in_configuration`.
    """
    responses: set[str] = set()
    _collect_responses(config, responses)
    found = _TemplatesInLoops()
    _collect_templates(config, None, _Collecting(frozenset(responses), found))
    return found


def _collect_responses(node: Any, responses: set[str]) -> None:
    """Collect the variables a configuration hands out as a script's response.

    Only from a step. Under a payload or a variable block, `stop` and
    `response_variable` are keys of somebody's own data.
    """
    if isinstance(node, list):
        for item in node:
            _collect_responses(item, responses)
        return
    if not isinstance(node, dict):
        return

    if _STOP in node and isinstance(name := node.get(_RESPONSE_VARIABLE), str):
        responses.add(name)
    for key, value in node.items():
        if key not in _PAYLOAD_KEYS and key not in _VARIABLE_BLOCKS:
            _collect_responses(value, responses)


@dataclass(frozen=True, slots=True)
class _Collecting:  # pylint: disable=too-many-instance-attributes
    """What the walk over a configuration collects into, and where it is."""

    responses: frozenset[str]
    into: _TemplatesInLoops
    in_variables: bool = False
    # Under the data of an action or an event, which is somebody's own: a
    # `variables` in there holds no variables.
    in_payload: bool = False
    # Inside a variable a script hands out as its response.
    handed_out: bool = False
    # Anywhere under data, a variable block or the items a repeat goes over,
    # however deep: somebody's own values, never a trigger or a condition.
    in_data: bool = False
    # The repeat whose loop this runs in, as an index into its `loops`.
    loop: int | None = None
    # Directly in what holds the target of an action (`_TARGET_HOLDERS`).
    in_target: bool = False


def _collect_template(value: str, key: Any, collecting: _Collecting) -> None:
    """Collect one value when it is a template, and whether it writes out a reference."""
    if not is_template_string(value):
        return

    reference = key == _ENTITY_ID_KEY or collecting.handed_out
    collecting.into.found.append((value, reference, collecting.loop))
    if key in _THING_ID_KEYS and collecting.in_target:
        collecting.into.targets.add((value, collecting.loop))


def _collect_templates(node: Any, key: Any, collecting: _Collecting) -> None:
    """Collect the templates of a part of a configuration, and what their key says.

    Everything in a variable a script hands out as its response is handed
    out, however deep in it.
    """
    if collecting.in_variables and key in collecting.responses:
        collecting = replace(collecting, handed_out=True)

    if isinstance(node, str):
        _collect_template(node, key, collecting)
    elif isinstance(node, dict):
        in_data = collecting.in_data or key in _DATA_KEYS

        # Never rendered, so no template, whatever it looks like. Only in a
        # trigger, a condition or a step: in somebody's data, `to` and
        # `state` are that somebody's own.
        if not in_data:
            node = without_values_compared_as_text(node)

        # Home Assistant renders the keys of data too, at any depth
        # (`template_complex`). Not the names of a variable block, nor those
        # of the attributes of a template entity: those are plain text.
        keys_rendered = collecting.in_data or key in _PAYLOAD_KEYS or key == _FOR_EACH

        # The values of a variable block are the variables, by name.
        inside = replace(
            collecting,
            in_variables=key in _VARIABLE_BLOCKS and not collecting.in_payload,
            in_payload=collecting.in_payload or key in _PAYLOAD_KEYS,
            in_data=in_data,
            in_target=key in _TARGET_HOLDERS and not collecting.in_data,
        )
        in_loop = _in_loop(node, key, inside)
        _collect_handed_on(node, collecting, inside)
        for name, value in node.items():
            if keys_rendered and isinstance(name, str) and is_template_string(name):
                collecting.into.found.append((name, inside.handed_out, inside.loop))
            _collect_templates(value, name, in_loop if name in _IN_LOOP else inside)
    elif isinstance(node, (list, tuple)):
        for item in node:
            _collect_templates(item, key, collecting)


def _in_loop(node: dict[Any, Any], key: Any, inside: _Collecting) -> _Collecting:
    """Return where what a repeat runs in its loop is, like its `sequence`.

    A repeat gives `repeat.item` to its own loop only, never to its
    `for_each`, which is rendered before the loop starts. In somebody's
    data, a `repeat` is that somebody's own.
    """
    if key != _REPEAT or inside.in_data:
        return inside

    loops = inside.into.loops
    loops.append(_loop_items(node.get(_FOR_EACH)))
    inside.into.around.append(inside.loop)
    return replace(inside, loop=len(loops) - 1)


def _collect_handed_on(
    node: dict[Any, Any], around: _Collecting, inside: _Collecting
) -> None:
    """Collect the variables a variable block in a loop sets from a template.

    Only those set to a template as a whole: one inside a list or a mapping
    is part of a value, not the value. Never one called `repeat`: every
    repeat inside sets a `repeat` of its own (`_given_in_loop`).

    `around` is where the block itself sits: in somebody's data, like the
    value of a variable, a `variables` key is part of that data.
    """
    if not inside.in_variables or around.in_data or inside.loop is None:
        return

    inside.into.handed_on.extend(
        (inside.loop, name, value)
        for name, value in node.items()
        if isinstance(name, str)
        and name != _REPEAT
        and isinstance(value, str)
        and is_template_string(value)
    )


def _loop_items(for_each: Any) -> tuple[Any, ...]:
    """Return the items a repeat goes over, as far as the configuration says.

    Only a list written out. A template, or a blueprint input, is whatever
    it renders to; a repeat that counts or waits has no items at all.
    Either way the loop still has a `repeat` of its own, with no item
    anybody can tell. A template in the list is kept as it is written: the
    literals next to it are known all the same (`_rendered_item`).
    """
    if isinstance(for_each, list):
        return tuple(for_each)
    return ()


def _rendered_item(finding: Finding, given: Mapping[str, Iterable[Any]]) -> bool:
    """Return whether `repeat.item` may be an item of the loop rendered before it runs.

    Like `for_each: ["light.kitchen", "{{ states('input_text.lamp') }}"]`:
    the kitchen is known, the other one only running tells.
    """
    return bool(
        finding.value == _REPEAT
        # A key nobody can tell from here, like `repeat['it' ~ 'em']`, may
        # be the item too, unless an `if` around it says it is not.
        and finding.path
        and isinstance(step := finding.path[0], _Key)
        and (step.key == _ITEM or (step.key is None and _ITEM not in step.besides))
        and any(
            isinstance(repeat, dict) and _holds_a_template(repeat.get(_ITEM))
            for repeat in given.get(_REPEAT, ())
        )
    )


def _holds_a_template(value: Any) -> bool:
    """Return whether a value has a template in it anywhere, rendered before it is used."""
    if isinstance(value, str):
        return is_template_string(value)
    if isinstance(value, dict):
        return any(_holds_a_template(item) for item in (*value, *value.values()))
    if isinstance(value, (list, tuple)):
        return any(_holds_a_template(item) for item in value)
    return False


def _given_in_loop(
    given: Mapping[str, tuple[Any, ...]],
    items: tuple[Any, ...],
    handed_on: Mapping[str, tuple[Any, ...]],
) -> dict[str, tuple[Any, ...]]:
    """Return what the templates a repeat runs in its loop are given.

    What the configuration gives, with `repeat` its own: each item as
    `repeat.item`. A repeat sets `repeat` for its loop, whatever the
    configuration calls `repeat` itself, and a repeat inside another sets
    it again, so the items of the one around it never reach in there.

    `handed_on` is what the variables set from `repeat.item` hold here, on
    top of what the configuration gives them anywhere else.
    """
    in_loop = {name: values for name, values in given.items() if name != _REPEAT}
    if items:
        in_loop[_REPEAT] = tuple({_ITEM: item} for item in items)
    for name, values in handed_on.items():
        in_loop[name] = in_loop.get(name, ()) + values
    return in_loop


def _handed_on_in_loop(
    in_loops: _TemplatesInLoops,
) -> list[dict[str, tuple[Any, ...]]]:
    """Return what the variables set from `repeat.item` hold, by the loop they are in.

    Only a variable whose template is `repeat.item`, or one key of it, and
    nothing else: `{{ repeat.item }}` or `{{ repeat.item.entity }}`. Then
    it holds what the loop it is set in goes over, as written. A filter,
    text around it, or a branch, and it is whatever that makes of it.

    A variable step sets its variables for what comes after it in the
    sequence it is in, and in the blocks in there, loops inside included.
    So the variable holds in its own loop, and in every loop inside that
    one; never outside, and never in a loop next to it.
    """
    handed_on: list[defaultdict[str, list[Any]]] = [
        defaultdict(list) for _ in in_loops.loops
    ]
    for loop, name, template in in_loops.handed_on:
        if not (path := _item_path(template)):
            continue
        # Step by step, like a template that picks the same off `repeat`.
        values = [{_ITEM: item} for item in in_loops.loops[loop]]
        for step in path:
            values = [part for each in values for part in _given_parts(each, step)]
        # The variable holds what the template renders, and Home Assistant
        # strips that. A list in there keeps its members as they are.
        values = [
            value.strip() if isinstance(value, str) else value for value in values
        ]
        if not values:
            continue

        # Into each loop inside this one too, wherever it is.
        for inner, items in enumerate(handed_on):
            if _is_within(in_loops.around, inner, loop):
                items[name].extend(values)

    return [{name: tuple(held) for name, held in each.items()} for each in handed_on]


def _is_within(around: list[int | None], loop: int, outer: int) -> bool:
    """Return whether a loop is the outer one, or sits inside it at any depth."""
    current: int | None = loop
    while current is not None:
        if current == outer:
            return True
        current = around[current]
    return False


def _item_path(template: str) -> tuple[_Step, ...]:
    """Return the path of `repeat.item` in a template that writes it out and nothing else.

    `(item,)` for `{{ repeat.item }}`, `(item, entity)` for
    `{{ repeat.item.entity }}` or `{{ repeat.item['entity'] }}`. Empty for
    anything else: a filter, text around it, another value next to it, or
    an `if`. The reading alone tells none of those from the bare name, so
    the tree has to be one name with members picked off it, and nothing
    more. The reading then says which name, and which members.
    """
    if not _is_one_name_written_out(template):
        return ()

    reading = _remembered_reading(template, frozenset())
    if len(reading.names) != 1:
        return ()

    # A member of `repeat` other than `item` is no member of the
    # `{"item": ...}` the path is walked from, so it holds nothing.
    name = reading.names[0]
    if (
        name.value != _REPEAT
        or not 1 <= len(name.path) <= 2  # noqa: PLR2004 - the item, and one key of it
        or not all(
            isinstance(step, _Key) and isinstance(step.key, str) for step in name.path
        )
    ):
        return ()
    return name.path


def _is_one_name_written_out(template: str) -> bool:
    """Return whether a template is one expression: a name, with members picked off it."""
    tree = template_tree(template)
    if tree is None or len(tree.body) != 1:
        return False
    if not isinstance(output := tree.body[0], nodes.Output):
        return False

    # Home Assistant strips the whitespace around what it renders.
    expressions = [
        node
        for node in output.nodes
        if not (isinstance(node, nodes.TemplateData) and not node.data.strip())
    ]
    if len(expressions) != 1:
        return False

    node = expressions[0]
    while isinstance(node, (nodes.Getattr, nodes.Getitem)):
        node = node.node
    return isinstance(node, nodes.Name)


def values_given_to_templates(config: Any) -> dict[str, tuple[Any, ...]]:
    """Return the values each variable of a configuration may hold.

    A plain value is what it says: text, or a list or a mapping as written,
    so a template that picks an item or a member of it is read for that
    part. A templated one is the text its template writes out, when that is
    a literal and all of the output. A template inside a list or a mapping
    is no text anybody can tell, so it finds nothing. A name given in
    several places may hold any of what it is given.

    Remembered per configuration, like `templates_in_configuration`.
    """
    return _given(config).values_of(config)


class _Given:  # pylint: disable=too-few-public-methods
    """What a configuration gives its templates, read as far as it was asked.

    The variables that are a template are found first and read later, so
    whoever reads them can take turns in between, see `_read_one_by_one`.
    What they hold is put together once, after that.
    """

    __slots__ = ("templated", "values")

    def __init__(self, templated: tuple[str, ...]) -> None:
        """Start with the templated variables found, and nothing read."""
        self.templated = templated
        self.values: dict[str, tuple[Any, ...]] | None = None

    def values_of(self, config: Any) -> dict[str, tuple[Any, ...]]:
        """Return what each variable may hold, put together the first time."""
        if self.values is None:
            values: defaultdict[str, list[Any]] = defaultdict(list)
            _collect_values(config, values, _held)
            self.values = {name: tuple(held) for name, held in values.items()}
        return self.values


@per_configuration
def _given(config: Any) -> _Given:
    """Return what a configuration gives its templates, remembered with it.

    One lookup per round, whatever has been read of it already.
    """
    templates: defaultdict[str, list[Any]] = defaultdict(list)
    _collect_values(
        config, templates, lambda held: [held] if is_template_string(held) else []
    )
    return _Given(tuple(each for held in templates.values() for each in held))


def _collect_values(
    node: Any,
    values: defaultdict[str, list[Any]],
    held: Callable[[Any], list[Any]],
) -> None:
    """Collect the variables a part of a configuration gives its templates.

    `held` says what a variable may hold, by how it is given.
    """
    if isinstance(node, list):
        for item in node:
            _collect_values(item, values, held)
        return
    if not isinstance(node, dict):
        return

    for key, value in node.items():
        if key in _VARIABLE_BLOCKS and isinstance(value, dict):
            for name, given in value.items():
                if isinstance(name, str):
                    # Two mappings that compare equal can still go in another
                    # order, and `first` takes another key. Only text goes once.
                    values[name].extend(
                        each
                        for each in held(given)
                        if isinstance(each, (list, dict)) or each not in values[name]
                    )
        # Under data, the items a repeat goes over, the value of a variable
        # or the attributes of a template entity, a `variables` key is that
        # somebody's own, not a block of variables.
        elif key not in _DATA_KEYS:
            _collect_values(value, values, held)


def _held(value: Any) -> list[Any]:
    """Return the values a variable may hold, by how it is given."""
    if not isinstance(value, str) or not is_template_string(value):
        return [value]

    # Remembered with the readings of the templates themselves: the same
    # variable comes back in every round, and after every reload.
    reading = _remembered_reading(value, frozenset())
    if reading.output is not Output.WHOLE:
        return []
    return [finding.value for finding in reading.written]


# What each template the repairs read was found to name, by the template and
# the names the configuration around it gives. A round goes through the same
# templates every time, and Home Assistant hands in the same text until a
# configuration changes. The one record per template every view, and every
# variable that is a template, reads from; bounded by `CACHE_SIZE`.
_remembered_reading = lru_cache(maxsize=CACHE_SIZE)(read_template)


# One view of a reading: what it finds in it, handed whether the output of
# the template is a reference where it sits, and what the configuration
# gives the names the template leaves open.
type _View[Found] = Callable[
    [TemplateReading, bool, Mapping[str, Iterable[Any]]], Iterable[Found]
]


def _read_one_by_one[T](
    config: Any,
    shadowed: frozenset[str],
    view: _View[T],
    found: set[T],
    *,
    targets_are_references: bool = False,
) -> Iterator[None]:
    """Read each template of a configuration, and add what a view finds to `found`.

    The walk over the configuration, what it gives its templates, and the
    readings themselves are remembered, so every view of the same
    configuration shares one walk and one reading of each template. Only
    the view is worked out again.

    Yields before each templated variable, and before each template: a
    point where the one going through it may hand the event loop back, see
    `async_entity_ids_in_configuration`.

    With `targets_are_references`, what a template writes out as an area,
    device, floor or label to act on is a reference too.
    """
    # A templated variable is read before the templates that use it, one
    # at a time like them, so that is a point to hand the loop back too.
    configuration_gives = _given(config)
    if configuration_gives.values is None:
        for template in configuration_gives.templated:
            yield
            _remembered_reading(template, frozenset())
    in_loops, given, given_in_loop = _given_per_loop(config)

    read: set[tuple[str, bool, int | None]] = set()
    for template, reference, loop in in_loops.found:
        written_is_reference = reference or (
            targets_are_references and (template, loop) in in_loops.targets
        )
        # The same template under the same kind of key, in the same loop,
        # says the same, and a large configuration repeats itself a lot.
        if (template, written_is_reference, loop) in read:
            continue
        read.add((template, written_is_reference, loop))

        yield

        # The reader never raises on purpose. Should it all the same, one
        # template does not take the repair reading it down with it.
        try:
            found.update(
                view(
                    _remembered_reading(template, shadowed),
                    written_is_reference,
                    given if loop is None else given_in_loop[loop],
                )
            )
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001 - one template, not the whole round
            LOGGER.debug(
                "Failed to read the template '%s...'", template[:50], exc_info=True
            )


def _given_per_loop(
    config: Any,
) -> tuple[
    _TemplatesInLoops, Mapping[str, Iterable[Any]], list[Mapping[str, Iterable[Any]]]
]:
    """Return the templates of a configuration, and what it gives them.

    What it gives outside of a loop, and in each loop: `repeat.item`, and
    what a variable set from it holds, in that loop and the ones inside.
    What the variables hold is put together from what is remembered, so
    a templated variable is read before.
    """
    given = _given(config).values_of(config)
    in_loops = _templates_in_loops(config)
    given_in_loop = [
        _given_in_loop(given, items, handed_on)
        for items, handed_on in zip(
            in_loops.loops, _handed_on_in_loop(in_loops), strict=True
        )
    ]
    return in_loops, given, given_in_loop


def values_given_to_each_template(
    config: Any,
) -> list[tuple[str, Mapping[str, Iterable[Any]]]]:
    """Return each template of a configuration with the values it is given.

    What `async_entity_ids_in_configuration` hands its view as `given`, for
    each template the configuration holds: the very text, for a caller that
    knows where it read it, like the code editor.
    """
    in_loops, given, given_in_loop = _given_per_loop(config)
    return [
        (template, given if loop is None else given_in_loop[loop])
        for template, _reference, loop in in_loops.found
    ]


@per_configuration
def _found_in(_config: Any) -> dict[tuple[Any, ...], frozenset[Any]]:
    """Return what the views have found in a configuration, to look up and add to.

    By the view, and the names the configuration gives its templates.
    Remembered per configuration like the walk over it, and kept with the
    same owner, so it goes when the configuration goes. Read once
    (`configuration_cache.read_once`), it is a new one every time.
    """
    return {}


def _in_configuration[T](
    config: Any,
    shadowed: frozenset[str],
    view: Callable[..., Iterable[T]],
    *view_with: Any,
) -> frozenset[T]:
    """Return what a view finds in the templates of a configuration, in one go.

    For the readers that are not async, and never were: they hold the
    event loop for as long as the reading takes, as they did before.

    `view` is one of the views of a reading above, handed the reading,
    `view_with` after it, like the kind of registry, and `given`. What a
    template writes out is no reference to any of them.

    What it found is remembered: a round goes through the same
    configurations every time, and going through each of their readings
    again costs more than looking the answer up. With the configuration, or
    for a template on its own, by its text.
    """
    if not config:
        return frozenset()

    if isinstance(config, str):
        return _in_template(config, shadowed, view, view_with)

    found_in = _found_in(config)
    key = (view, view_with, shadowed)
    if (known := found_in.get(key)) is None:
        known = found_in[key] = _walked(config, shadowed, view, view_with)
    return known


@lru_cache(maxsize=CACHE_SIZE)
def _in_template[T](
    template: str,
    shadowed: frozenset[str],
    view: Callable[..., Iterable[T]],
    view_with: tuple[Any, ...],
) -> frozenset[T]:
    """Return what a view finds in a template on its own, remembered by its text.

    Remembered apart from its reading: a view goes through all of what one
    reading found, which takes many times as long as looking the answer up,
    and the repairs ask again every round.
    """
    return _walked(template, shadowed, view, view_with)


def _walked[T](
    config: Any,
    shadowed: frozenset[str],
    view: Callable[..., Iterable[T]],
    view_with: tuple[Any, ...],
) -> frozenset[T]:
    """Return what a view finds in the templates of a configuration, read now."""
    found: set[T] = set()
    for _ in _read_one_by_one(
        config,
        shadowed,
        lambda reading, _written_is_reference, given: view(
            reading, *view_with, given=given
        ),
        found,
    ):
        pass
    return frozenset(found)


async def async_entity_ids_in_configuration(
    config: Any,
    shadowed: frozenset[str] = frozenset(),
    *,
    known_services: Collection[str] = frozenset(),
) -> set[str]:
    """Return the entity IDs the templates of a configuration name.

    Each template is read with what the configuration around it says:
    whether its output is a reference where it sits, and the values the
    configuration gives the names it leaves open. A template on its own is
    a configuration too, one whose output is text.

    `shadowed` holds the names the whole configuration gives its templates,
    as `reference_extraction.names_given_to_templates` finds them. The
    caller hands them in, so a part of a configuration, or a copy without
    its disabled steps, is read with the names all of it gives.

    A name in `known_services` is an action, not an entity, whatever a
    template does with it.

    The other views of a configuration below are read the same way, and
    from the same readings, but all at once: their callers are not async.
    """
    entity_ids: set[str] = set()
    if not config:
        return entity_ids

    slice_started = time.monotonic()
    for _ in _read_one_by_one(
        config,
        shadowed,
        lambda reading, written_is_reference, given: entity_ids_in_reading(
            reading, written_is_reference=written_is_reference, given=given
        ),
        entity_ids,
    ):
        # Reading a template is CPU-bound and never waits for anything, so
        # without this the event loop is held until every template of the
        # configuration has been read. A large script has hundreds. #2005.
        if time.monotonic() - slice_started > YIELD_AFTER:
            await asyncio.sleep(0)
            slice_started = time.monotonic()

    return entity_ids.difference(known_services)


def _not_entity_ids_view(reading: TemplateReading, **_given: Any) -> frozenset[str]:
    """Return what is no entity ID: only a literal counts, so no name is filled in."""
    return not_entity_ids_in_reading(reading)


def not_entity_ids_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the literals the templates of a configuration look up as an entity that are no entity ID.

    See `not_entity_ids_in_reading`. `shadowed` is what
    `async_entity_ids_in_configuration` takes, and so it is for the rest.
    What is handed out is shared, so whoever gets it reads it and never
    changes it.
    """
    return _in_configuration(config, shadowed, _not_entity_ids_view)


def attribute_pairs_in_configuration(
    config: Any,
    shadowed: frozenset[str] = frozenset(),
    fixed: Mapping[str, frozenset[str]] | None = None,
) -> frozenset[tuple[str, str | ProbedAttribute]]:
    """Return the (entity ID, attribute) pairs the templates of a configuration name.

    An attribute one template reads outright and another only asks about
    is read outright, see `attribute_pairs_in_reading`. What `fixed` rules
    out is left out, see there too.
    """
    if not fixed:
        return read_outright_wins(
            _in_configuration(config, shadowed, attribute_pairs_in_reading)
        )
    # Handed on as part of the key the answer is remembered by.
    held = frozenset(fixed.items())
    return read_outright_wins(
        _in_configuration(config, shadowed, _attribute_pairs_ruled_out_by, held)
    )


def _attribute_pairs_ruled_out_by(
    reading: TemplateReading,
    fixed: frozenset[tuple[str, frozenset[str]]],
    *,
    given: Mapping[str, Iterable[Any]],
) -> frozenset[tuple[str, str | ProbedAttribute]]:
    """Return the attribute pairs of a reading, with what `fixed` rules out left out."""
    return attribute_pairs_in_reading(reading, given=given, fixed=dict(fixed))


def variable_values(config: Any) -> dict[str, tuple[Any, ...]]:
    """Return every value a configuration gives each of its variables, as written.

    From every block of variables, wherever it is, like the values its
    templates are given. Each text once.
    """
    values: defaultdict[str, list[Any]] = defaultdict(list)
    _collect_values(config, values, lambda value: [value])
    return {name: tuple(held) for name, held in values.items()}


def state_pairs_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[tuple[str, str | ComparedState]]:
    """Return the (entity ID, state) pairs the templates of a configuration name."""
    return _in_configuration(config, shadowed, state_pairs_in_reading)


def device_ids_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset(), kind: str = "any"
) -> frozenset[str]:
    """Return the device IDs the templates of a configuration look up.

    `kind` is `any`, `devices` or `devices_or_areas`, see
    `device_ids_in_reading`.
    """
    return _in_configuration(config, shadowed, device_ids_in_reading, kind)


def registry_lookups_in_configuration(
    config: Any, kind: str, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return what the templates of a configuration hand the lookups by area, floor or label.

    `kind` is `areas`, `floors`, `floors_or_areas` or `labels`, see
    `registry_lookups_in_reading`.
    """
    return _in_configuration(config, shadowed, registry_lookups_in_reading, kind)


def trigger_ids_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the literals the templates of a configuration hold `trigger.id` against."""
    return _in_configuration(config, shadowed, trigger_ids_in_reading)


def user_ids_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the literals the templates of a configuration hold the ID of a user against.

    Whatever the literal is: telling a user ID apart is up to the caller.
    """
    return _in_configuration(config, shadowed, user_ids_in_reading)


def called_names_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the bare names the templates of a configuration call without giving them a value.

    Whether Home Assistant's environment has them is for the caller to
    ask: that changes while it runs, what a template says does not.
    """
    return _in_configuration(config, shadowed, called_names_in_reading)


def read_names_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[str]:
    """Return the bare names the templates of a configuration read without giving them a value.

    Whether Home Assistant's environment has them is for the caller to
    ask, like for `called_names_in_configuration`.
    """
    return _in_configuration(config, shadowed, read_names_in_reading)


def functions_used_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[tuple[FunctionUse, str]]:
    """Return what the templates of a configuration call, filter and test with.

    A call of a name in `shadowed` is the configuration's, and never counted.
    """
    return _in_configuration(config, shadowed, functions_used_in_reading)


def states_used_as_numbers_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[StateAsNumber]:
    """Return the states the templates of a configuration use as a number, as they are."""
    return _in_configuration(config, shadowed, states_used_as_numbers_in_reading)


def states_compared_with_numbers_in_configuration(
    config: Any, shadowed: frozenset[str] = frozenset()
) -> frozenset[StateComparedWithNumber]:
    """Return the states the templates of a configuration hold equal to a number or a boolean."""
    return _in_configuration(config, shadowed, states_compared_with_numbers_in_reading)


# What a lookup of things can be handed: a template that hands one of these
# a name it leaves open looks up something only running tells.
_KINDS_OF_THINGS: frozenset[Kind] = frozenset(
    {
        Kind.ENTITY_ID,
        Kind.DEVICE_ID,
        Kind.DEVICE_NAME,
        Kind.AREA_ID,
        Kind.AREA_NAME,
        Kind.AREA_ALIAS,
        Kind.FLOOR_ID,
        Kind.FLOOR_NAME,
        Kind.FLOOR_ALIAS,
        Kind.LABEL_ID,
        Kind.LABEL_NAME,
    }
)
# Whatever a part may look up that nobody can tell from here.
_ANY_THING = tuple(sorted(_KINDS_OF_THINGS))

"""Spook - Your homie. Templates read by Jinja's own syntax tree.

`template_extraction.py` finds references with patterns over the source, and
then vetoes what a pattern took that is no reference. This reads a template
the way Home Assistant does: Jinja parses it, with Home Assistant's own
environment, and each string literal is judged by where it sits in the tree.
A literal handed to a lookup is a reference; one only written out in a
message is not. Nothing has to be vetoed, because nothing is taken that the
tree does not hand over.

Every literal found keeps where it sits in the template as the configuration
holds it, so a later fix can rewrite that one literal and leave every other
character alone.

What a template is read for is in one record, `TemplateReading`. The entity
answer is one view of it; the other readers (attributes, states, devices,
areas, floors, labels, users, trigger IDs) are views still to come.

Built next to the old reader, not in its place. Nothing calls this yet.
"""

from __future__ import annotations

import bisect
from collections import defaultdict
from dataclasses import dataclass
from enum import StrEnum
from functools import cache
import re
from typing import TYPE_CHECKING, Any

from jinja2 import TemplateError, nodes
from jinja2.lexer import TokenStream
from jinja2.parser import Parser

from homeassistant.core import valid_domain, valid_entity_id
from homeassistant.helpers.template import TemplateEnvironment

from .const import LOGGER
from .entity_filtering import NEVER_AN_ENTITY_PREFIXES
from .template_extraction import is_template_string

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Mapping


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
    """What a value handed to a lookup may be."""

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


class How(StrEnum):
    """How a template uses a value it names."""

    # Handed to one of Home Assistant's lookups, or spelled out after
    # `states.`.
    LOOKED_UP = "looked up"
    # Held against something that holds entity IDs: `trigger.entity_id ==`.
    COMPARED = "compared"
    # Handed to a macro, or to a call of the configuration's own. What that
    # does with it is out of sight, so it counts as a reference.
    HANDED_ON = "handed on"
    # Written out. A reference only where Home Assistant takes the output of
    # the template as one, under `entity_id`.
    WRITTEN = "written"


@dataclass(frozen=True, slots=True)
class Finding:
    """One value a template names, how it uses it, and where it is written."""

    # The value as written: no case changed, no commas split.
    value: str
    # What it may be, in the order Home Assistant tries them.
    kinds: tuple[Kind, ...]
    how: How
    # The Home Assistant function, filter or test it is handed to, `states.`
    # for the states object, or the name it is handed on to.
    lookup: str
    # `None` when there is no one literal to point at: spelled out as names
    # (`states.light.kitchen`), or built from several (`'light.' ~ 'x'`).
    span: Span | None
    # Looked up in the state machine, which tries the entity ID in lower
    # case too (`StateMachine.get`, core.py). The registries do not.
    any_case: bool = False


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
class TemplateReading:
    """Everything one template names, read once.

    `findings` are references wherever the template sits. `written` is what
    it writes out, a reference only where its output is taken as one, and
    then only as far as `output` says it is that output.
    `names` are the names it uses the same ways without the template giving
    them a value: those are for whoever renders it to fill in. For those,
    `value` is the name.

    Read or not is in `unread`: a template that could not be read has
    nothing in it, and says why, so it is not mistaken for one that names
    nothing.
    """

    findings: tuple[Finding, ...] = ()
    written: tuple[Finding, ...] = ()
    names: tuple[Finding, ...] = ()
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
    # extensions/devices.py, `DeviceExtension`. `device_attr` takes an entity
    # ID when the value has a dot in it, a device ID when it has none.
    "device_attr": Lookup(
        "extensions/devices.py DeviceExtension.device_attr",
        {"device_or_entity_id": (Kind.ENTITY_ID, Kind.DEVICE_ID)},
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
        {"device_or_entity_id": (Kind.ENTITY_ID, Kind.DEVICE_ID)},
        ("device_or_entity_id", "attr_name", "attr_value"),
        3,
        as_test=True,
    ),
    # extensions/areas.py, `AreaExtension`. `area_entities` and
    # `area_devices` try the value as an area ID, then as `area_id` would.
    "area_devices": Lookup(
        "extensions/areas.py AreaExtension.area_devices",
        {"area_id_or_name": (Kind.AREA_ID, *_AREA_LOOKUP)},
        ("area_id_or_name",),
        1,
        as_filter=True,
    ),
    "area_entities": Lookup(
        "extensions/areas.py AreaExtension.area_entities",
        {"area_id_or_name": (Kind.AREA_ID, *_AREA_LOOKUP)},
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
    # extensions/floors.py, `FloorExtension`.
    "floor_areas": Lookup(
        "extensions/floors.py FloorExtension.floor_areas",
        {"floor_id_or_name": (Kind.FLOOR_ID, *_FLOOR_LOOKUP)},
        ("floor_id_or_name",),
        1,
        as_filter=True,
    ),
    "floor_entities": Lookup(
        "extensions/floors.py FloorExtension.floor_entities",
        {"floor_id_or_name": (Kind.FLOOR_ID, *_FLOOR_LOOKUP)},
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

# The name everything in Home Assistant's state machine hangs off.
_STATES = "states"

# Filters that hand on the value in front of them, or a part of it,
# unchanged. Jinja's own, and `default` hands on its argument too.
_HANDING_ON_FILTERS = frozenset(
    {"d", "default", "first", "last", "list", "random", "reject", "reverse"}
    | {"select", "sort", "unique"}
)
_DEFAULTS = frozenset({"d", "default"})

# `iif(value, if_true, if_false, if_none)` hands on one of the last three
# (extensions/functional.py). As a filter, the value is in front.
_IIF = "iif"
_IIF_CHOICES = ("if_true", "if_false", "if_none")

# The tests that hold one value against another: Jinja's own, and
# Home Assistant's `contains` (extensions/functional.py).
_EQUALITY_TESTS = frozenset({"==", "eq", "equalto", "!=", "ne"})
_MEMBERSHIP_TESTS = frozenset({"in"})
_COMPARING_TESTS = _EQUALITY_TESTS | _MEMBERSHIP_TESTS
_CONTAINS_TEST = "contains"
_COMPARING_OPERATORS = frozenset({"eq", "ne", "in", "notin"})

# `select` and `reject` run a test on each item, `map` a filter.
_SELECTING_FILTERS = frozenset({"reject", "select"})
_MAPPING_FILTER = "map"
_SELECTING_BY_ATTRIBUTE = frozenset({"rejectattr", "selectattr"})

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
    nodes.Not,
    nodes.Operand,
    nodes.Or,
)

# The line breaks Jinja's lexer knows (`Lexer.tokeniter`). It turns each into
# `\n` before it lexes, so its text is not the template's when the template
# has `\r\n` or `\r`.
_LINE_BREAK = re.compile(r"(\r\n|\r|\n)")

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


def _parse(template: str) -> tuple[nodes.Template, dict[int, Span]]:
    """Parse a template, and place every string literal in it.

    Returns the tree and the span of each string constant, by the
    constant's `id`. Raises `_CouldNotRead` for anything that cannot be
    read, including spans that do not add up.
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
    return tree, spans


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
    for token in environment.lexer.wrap(_feed()):
        wrapped.append(token)
        raw_number_of.append(handed_in[0])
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
    for node in _every_node(tree):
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


def _every_node(tree: nodes.Node) -> Iterator[nodes.Node]:
    """Yield every node of a tree, without recursion.

    `Node.find_all` recurses, and a chain of 2000 `or` is 2000 levels deep.
    """
    stack = [tree]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(node.iter_child_nodes())


@dataclass(frozen=True, slots=True)
class _Use:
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


# A name the template gives a value: the expression, the bindings in force
# where it was given, and whether the name stands for the value itself, for
# each item of it (`item`), or for each value of a mapping (`value`).
@dataclass(frozen=True, slots=True)
class _Bound:
    node: nodes.Node
    env: _Env | None
    each: str | None = None


# The names in force at one point of a template, newest first. Never
# changed, only added to, so what was in force where a name was given
# stays as it was. A namespace attribute set with `{% set ns.x = %}` is
# kept as `ns.x`: no Jinja name holds a dot.
@dataclass(frozen=True, slots=True)
class _Env:
    name: str
    bound: tuple[_Bound, ...]
    parent: _Env | None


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
    while env is not None:
        if env.name == name:
            return env.bound
        env = env.parent
    return None


def _constant_truth(node: nodes.Node) -> bool | None:
    """Return whether a test made of constants alone holds, or `None`.

    Only `true`, `0`, `not`, `and`, `or` and comparisons of constants:
    nothing that runs a filter or a function to find out.
    """
    if not all(isinstance(part, _CONSTANT_TEST_PARTS) for part in _every_node(node)):
        return None
    try:
        return bool(node.as_const())  # type: ignore[attr-defined]
    except nodes.Impossible:
        return None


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

    def __init__(
        self, tree: nodes.Template, spans: dict[int, Span], shadowed: frozenset[str]
    ) -> None:
        """Collect what the template defines before reading it in order."""
        self._tree = tree
        self._spans = spans
        self._shadowed = shadowed
        self._findings: dict[tuple[Any, ...], Finding] = {}
        self._written: dict[tuple[Any, ...], Finding] = {}
        self._names: dict[tuple[Any, ...], Finding] = {}
        # Only the top of the template writes the output; a macro, a block
        # `set`, a filter or a call block writes into something else.
        self._writing = True
        # How many macro bodies deep the reader is.
        self._in_macro = 0

        # Every name the template gives a value anywhere. A name it leaves
        # open is for the renderer, unless the template gives it one
        # somewhere: then nobody can tell from here which it is.
        self._local: set[str] = set()
        # What a template calls that is its own: macros, imported ones, and
        # modules of macros.
        self._macros: set[str] = {"caller"}
        self._modules: set[str] = set()
        # The calls by each name, to follow a macro's parameters to what it
        # is handed.
        self._calls: defaultdict[str, list[nodes.Call]] = defaultdict(list)
        self._collect_definitions(tree)

    def read(self) -> TemplateReading:
        """Read the whole template and return what it names."""
        self._statements(self._tree.body, None)
        return TemplateReading(
            findings=_in_order(self._findings),
            written=_in_order(self._written),
            names=_in_order(self._names),
            output=_output_of(self._tree.body),
        )

    def _collect_definitions(self, tree: nodes.Template) -> None:
        """Note every name the template gives a value, and its macros."""
        for node in _every_node(tree):
            if isinstance(node, nodes.Name) and node.ctx in ("store", "param"):
                self._local.add(node.name)
            elif isinstance(node, nodes.Macro):
                self._local.add(node.name)
                self._macros.add(node.name)
            elif isinstance(node, nodes.FromImport):
                for imported in node.names:
                    name = imported if isinstance(imported, str) else imported[1]
                    self._local.add(name)
                    self._macros.add(name)
            elif isinstance(node, nodes.Import):
                self._local.add(node.target)
                self._modules.add(node.target)
            elif isinstance(node, nodes.Call) and isinstance(node.node, nodes.Name):
                self._calls[node.node.name].append(node)

    def _is_home_assistants(self, name: str, env: _Env | None) -> bool:
        """Return whether a name used here is Home Assistant's own.

        Called, Home Assistant's function of that name; `states` with a dot
        after it, the state machine. Not where the configuration gives the
        name a meaning, nor where the template gives it one in force here:
        a macro parameter, a loop name or a `with` stop at the end of their
        scope, a `set` at the top only holds from where it is given on.

        A macro sees the names where it is called, not where it is written,
        so in a macro body a name the template gives a value anywhere may be
        the template's own.
        """
        if name in self._shadowed or _bound_to(name, env) is not None:
            return False
        return not (self._in_macro and name in self._local)

    # Statements.

    def _statements(self, body: list[nodes.Node], env: _Env | None) -> _Env | None:
        """Read statements in order, and return the names in force after."""
        for statement in body:
            env = self._statement(statement, env)
        return env

    def _statement(  # noqa: C901, PLR0911, PLR0912 # pylint: disable=too-many-return-statements,too-many-branches
        self, node: nodes.Node, env: _Env | None
    ) -> _Env | None:
        """Read one statement, and return the names in force after it."""
        if isinstance(node, nodes.Output):
            for part in node.nodes:
                if isinstance(part, nodes.TemplateData):
                    continue
                if self._writing:
                    self._reference(part, env, _WRITTEN)
                else:
                    self._expression(part, env)
            return env

        if isinstance(node, nodes.Assign):
            self._expression(node.node, env)
            return _assigned(node.target, node.node, env, env)

        if isinstance(node, nodes.AssignBlock):
            # The value is the text the block writes, not a literal. Its
            # lookups count; what it writes is not followed (yet).
            env = _carried_out(env, self._quietly(node.body, env))
            if node.filter is not None:
                self._expression(node.filter, env)
            return _unknown(node.target, env)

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
            self._expression(node.call, env)
            inner = env
            for parameter in node.args:
                inner = _Env(parameter.name, (), inner)
            # The body runs as often as the macro calls `caller`: maybe never.
            after = _carried_out(env, self._quietly(node.body, inner))
            return _merged(env, [env, after])

        if isinstance(node, nodes.FilterBlock):
            self._expression(node.filter, env)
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
            return _Env(node.target, (), env)

        if isinstance(node, nodes.FromImport):
            for imported in node.names:
                name = imported if isinstance(imported, str) else imported[1]
                env = _Env(name, (), env)
            return env

        if isinstance(node, nodes.ExprStmt):
            self._expression(node.node, env)
            return _added_to_by_do(node.node, env)

        if isinstance(node, (nodes.Scope, nodes.ScopedEvalContextModifier)):
            self._statements(node.body, env)
            return env

        # `include` and `extends`: the name of a template, not a reference.
        # `break`, `continue` and the rest name nothing.
        return env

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
        for test in tests:
            self._expression(test, env)

        afterwards = [self._statements(body, env) for body in branches]
        return _merged(env, afterwards)

    def _for(self, node: nodes.For, env: _Env | None) -> _Env | None:
        """Read a loop: its name stands for each item of what it goes over.

        Returns the names in force after it: those before, and what the body
        or the `else` set on a namespace. The body may run any number of
        times, the `else` instead of it. Over a list written here that holds
        something, the body runs.
        """
        self._expression(node.iter, env)
        inner = _loop_names(node.target, node.iter, env)
        if node.test is not None:
            self._expression(node.test, inner)
        after_body = _carried_out(env, self._statements(node.body, inner))
        after_else = _carried_out(env, self._statements(node.else_, env))

        runs = (
            node.test is None
            and isinstance(node.iter, (nodes.List, nodes.Tuple, nodes.Dict))
            and bool(node.iter.items)
        )
        if runs:
            return after_body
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
        inner = env
        for position, parameter in enumerate(node.args):
            handed = [defaults[parameter.name]] if parameter.name in defaults else []
            for call in self._calls.get(node.name, []):
                if position < len(call.args):
                    handed.append(call.args[position])
                if (value := _keyword(call.kwargs, parameter.name)) is not None:
                    handed.append(value)
            literal = tuple(
                _Bound(value, None) for value in handed if _is_literal(value)
            )
            inner = _Env(parameter.name, literal, inner)

        writing, self._writing = self._writing, False
        self._in_macro += 1
        try:
            return self._statements(node.body, inner)
        finally:
            self._writing = writing
            self._in_macro -= 1

    # Expressions, read for whatever they look up.

    def _expression(self, node: nodes.Node, env: _Env | None) -> None:
        """Read an expression for its lookups, wherever they are in it.

        With a stack, not recursion: `a or b or c` 2000 times over is a
        tree 2000 levels deep.
        """
        stack = [node]
        while stack:
            stack.extend(self._look_at(stack.pop(), env))

    def _look_at(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, node: nodes.Node, env: _Env | None
    ) -> Iterable[nodes.Node]:
        """Read one part of an expression, and return the parts left to read."""
        if isinstance(node, nodes.Call):
            return self._call(node, env)

        if isinstance(node, nodes.Filter):
            return self._filter(node, env)

        if isinstance(node, nodes.Test):
            return self._test(node, env)

        if isinstance(node, nodes.Compare):
            self._compare(node, env)
            return node.iter_child_nodes()

        if isinstance(node, (nodes.Getattr, nodes.Getitem)):
            return self._states_object(node, env)

        if isinstance(node, nodes.CondExpr):
            truth = _constant_truth(node.test)
            if truth is None:
                return node.iter_child_nodes()
            branch = node.expr1 if truth else node.expr2
            return [branch] if branch is not None else []

        return node.iter_child_nodes()

    def _call(self, node: nodes.Call, env: _Env | None) -> Iterable[nodes.Node]:
        """Read a call: Home Assistant's lookup, a macro, or anything else."""
        callee = node.node
        if isinstance(callee, nodes.Name):
            name = callee.name
            if name in self._macros or not self._is_home_assistants(name, env):
                self._hand_on(name, node, env)
                return [callee]
            if (lookup := LOOKUPS.get(name)) is not None and lookup.as_function:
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
            return [callee]

        return node.iter_child_nodes()

    def _hand_on(self, name: str, node: nodes.Call, env: _Env | None) -> None:
        """Read what is handed to a call of the template's or configuration's own."""
        use = _Use(_ENTITY, How.HANDED_ON, name, many=True, whole=True)
        for argument in [*node.args, *(keyword.value for keyword in node.kwargs)]:
            self._reference(argument, env, use)
        for rest in (node.dyn_args, node.dyn_kwargs):
            if rest is not None:
                self._expression(rest, env)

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
        return node.iter_child_nodes()

    def _test(self, node: nodes.Test, env: _Env | None) -> Iterable[nodes.Node]:
        """Read a test: a lookup, a comparison, or neither."""
        name = node.name
        if (lookup := LOOKUPS.get(name)) is not None and lookup.as_test:
            return self._lookup(name, lookup, node.node, node, env)

        if node.args and name in _COMPARING_TESTS:
            self._compared(node.node, node.args[0], env)
        return node.iter_child_nodes()

    def _lookup(  # pylint: disable=too-many-arguments
        self,
        name: str,
        lookup: Lookup,
        in_front: nodes.Node | None,
        node: nodes.Call | nodes.Filter | nodes.Test,
        env: _Env | None,
    ) -> Iterable[nodes.Node]:
        """Read a lookup, and return the arguments that look nothing up.

        Bound the way Python binds them: with an argument it does not take,
        or without one it needs, the call fails before it looks anything up.
        """
        handed = self._arguments(name, lookup, in_front, node)
        rest = [
            *([in_front] if in_front is not None else []),
            *node.args,
            *(keyword.value for keyword in node.kwargs),
            *(part for part in (node.dyn_args, node.dyn_kwargs) if part is not None),
        ]
        if handed is None:
            return rest

        taken: set[int] = set()
        for argument, use in handed:
            self._reference(argument, env, use)
            taken.add(id(argument))
        return [argument for argument in rest if id(argument) not in taken]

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

    def _select(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `select` and `reject`: a test run on each item in front."""
        test = _string(node.args[0]) if node.args else None
        if test is None:
            return

        if (lookup := LOOKUPS.get(test)) is not None and lookup.as_test:
            kinds = next(iter(lookup.takes.values()))
            use = _Use(kinds, How.LOOKED_UP, test, lookup.any_case, many=True)
            self._reference(node.node, env, use, read_the_rest=False)
        elif (
            test in _COMPARING_TESTS
            and len(node.args) > 1
            and self._holds_entity_ids(node.node, env)
        ):
            self._reference(node.args[1], env, _COMPARED, read_the_rest=False)

    def _map(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `map('states')` and the like: a lookup run on each item."""
        mapped = _string(node.args[0]) if node.args else None
        if mapped is None:
            return

        if (lookup := LOOKUPS.get(mapped)) is not None and lookup.as_filter:
            kinds = next(iter(lookup.takes.values()))
            use = _Use(kinds, How.LOOKED_UP, mapped, lookup.any_case, many=True)
            self._reference(node.node, env, use, read_the_rest=False)

    def _select_by_attribute(self, node: nodes.Filter, env: _Env | None) -> None:
        """Read `selectattr('entity_id', 'eq', ...)` on anything at all.

        The attribute is the entity ID of each item, or the members of a
        group. `contains` on the entity ID itself asks for a piece of text,
        on the members whether one is among them.
        """
        if len(node.args) < 3:  # noqa: PLR2004
            return

        attribute, test = _string(node.args[0]), _string(node.args[1])
        compared = (attribute == _ENTITY_ID and test in _COMPARING_TESTS) or (
            attribute in _MEMBERS and test == _CONTAINS_TEST
        )
        if compared:
            self._reference(node.args[2], env, _COMPARED, read_the_rest=False)

    def _compare(self, node: nodes.Compare, env: _Env | None) -> None:
        """Read each `==`, `!=`, `in` and `not in` of a comparison.

        Jinja chains them like Python: `a == b == c` is `a == b and b == c`.
        """
        left = node.expr
        for operand in node.ops:
            if operand.op in _COMPARING_OPERATORS:
                self._compared(left, operand.expr, env)
            left = operand.expr

    def _compared(self, left: nodes.Node, right: nodes.Node, env: _Env | None) -> None:
        """Read two sides held against each other, either way around."""
        if self._holds_entity_ids(left, env):
            self._reference(right, env, _COMPARED, read_the_rest=False)
        if self._holds_entity_ids(right, env):
            self._reference(left, env, _COMPARED, read_the_rest=False)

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
        if name in _HANDING_ON_FILTERS | _SELECTING_BY_ATTRIBUTE:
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
            self._reference(node.arg, env, _STATES_SUBSCRIPT)
            return [node.node]

        if (
            states_is_home_assistants
            and (entity_id := _spelled_out_entity_id(node)) is not None
        ):
            self._found(entity_id, None, _STATES_OBJECT)

        return node.iter_child_nodes()

    # References: where a value is used as what the lookup looks up.

    def _reference(  # noqa: C901, PLR0911, PLR0912 # pylint: disable=too-many-return-statements,too-many-branches
        self,
        node: nodes.Node,
        env: _Env | None,
        use: _Use,
        *,
        read_the_rest: bool = True,
    ) -> None:
        """Read an expression whose value is used the way `use` says.

        The literals it can be are found, through lists, defaults,
        ternaries and names given once. Anything else in it is read for its
        own lookups, unless `read_the_rest` says that was done already.
        """
        if isinstance(node, nodes.Const):
            if isinstance(node.value, str):
                self._found(node.value, self._spans.get(id(node)), use)
            return

        if isinstance(node, (nodes.List, nodes.Tuple)):
            if use.many:
                for item in node.items:
                    self._reference(item, env, use, read_the_rest=read_the_rest)
            elif read_the_rest:
                self._expression(node, env)
            return

        if isinstance(node, nodes.Dict):
            # A lookup goes over a mapping by its keys. Written out or handed
            # on, all of it goes.
            for pair in node.items:
                if use.many:
                    self._reference(pair.key, env, use, read_the_rest=read_the_rest)
                elif read_the_rest:
                    self._expression(pair.key, env)
                if use.whole:
                    self._reference(pair.value, env, use, read_the_rest=read_the_rest)
                elif read_the_rest:
                    self._expression(pair.value, env)
            return

        if isinstance(node, nodes.CondExpr):
            truth = _constant_truth(node.test)
            if truth is None and read_the_rest:
                self._expression(node.test, env)
            for branch, taken in ((node.expr1, True), (node.expr2, False)):
                if branch is not None and truth in (None, taken):
                    self._reference(branch, env, use, read_the_rest=read_the_rest)
            return

        if isinstance(node, (nodes.And, nodes.Or)):
            # Either side can be the value. Gone over without recursion: a
            # chain of 2000 `or` is 2000 levels deep.
            for operand in _operands(node):
                self._reference(operand, env, use, read_the_rest=read_the_rest)
            return

        if isinstance(node, nodes.Name):
            self._name(node.name, env, use)
            return

        if (folded := _folded(node)) is not None:
            self._found(folded, None, use)
            return

        if self._handed_through(
            node, env, use, read_the_rest=read_the_rest
        ) or self._chosen_by_iif(node, env, use, read_the_rest=read_the_rest):
            return

        if self._member(node, env, use):
            if read_the_rest:
                self._expression(node, env)
            return

        if read_the_rest:
            self._expression(node, env)

    def _handed_through(
        self,
        node: nodes.Node,
        env: _Env | None,
        use: _Use,
        *,
        read_the_rest: bool,
    ) -> bool:
        """Read a filter that hands on what it was handed, unchanged.

        `x | default('light.kitchen')`, `[...] | list`, `| select(...)`.
        Returns whether the node was one.
        """
        if not isinstance(node, nodes.Filter) or node.name not in _HANDING_ON_FILTERS:
            return False

        if node.node is not None:
            self._reference(node.node, env, use, read_the_rest=read_the_rest)

        rest = [*node.args, *(keyword.value for keyword in node.kwargs)]
        if node.name in _DEFAULTS:
            handed = node.args[0] if node.args else None
            handed = handed or _keyword(node.kwargs, "default_value")
            if handed is not None:
                self._reference(handed, env, use, read_the_rest=read_the_rest)
                rest = [part for part in rest if part is not handed]

        if read_the_rest:
            # What `select('is_state', 'on')` looks up is its own.
            if node.name in _SELECTING_FILTERS and node.node is not None:
                self._select(node, env)
            for part in rest:
                self._expression(part, env)
        return True

    def _chosen_by_iif(
        self,
        node: nodes.Node,
        env: _Env | None,
        use: _Use,
        *,
        read_the_rest: bool,
    ) -> bool:
        """Read `iif(evening, a, b)`, which hands on one of its choices.

        Returns whether the node was one.
        """
        choices = self._iif_choices(node, env)
        if choices is None:
            return False

        # The first is the test; the block of `{% filter iif %}` has none.
        if isinstance(node, nodes.Filter):
            test = node.node
        else:
            test = node.args[0] if node.args else None  # type: ignore[attr-defined]
        if read_the_rest and test is not None:
            self._expression(test, env)

        for choice in choices:
            self._reference(choice, env, use, read_the_rest=read_the_rest)
        return True

    def _iif_choices(
        self, node: nodes.Node, env: _Env | None
    ) -> list[nodes.Node] | None:
        """Return what `iif` may hand on, or `None` when the node is no `iif`."""
        if isinstance(node, nodes.Filter) and node.name == _IIF:
            positional = [node.node, *node.args]
        elif (
            isinstance(node, nodes.Call)
            and _is_name(node.node, _IIF)
            and self._is_home_assistants(_IIF, env)
        ):
            positional = list(node.args)
        else:
            return None

        return [
            *positional[1:],
            *(
                value
                for name in _IIF_CHOICES
                if (value := _keyword(node.kwargs, name)) is not None
            ),
        ]

    def _member(self, node: nodes.Node, env: _Env | None, use: _Use) -> bool:
        """Read one value of a mapping, namespace or list the template made.

        `lamps.kitchen`, `lamps['kitchen']`, `lamps.get('kitchen')` and
        `ns.lamp`, where `lamps` and `ns` are given in the template. Returns
        whether anything was followed.
        """
        container, key = _container_and_key(node)
        if container is None or key is None:
            return False

        values = _values_at(container, key, env)
        for value, value_env in values:
            self._reference(value, value_env, use, read_the_rest=False)
        return bool(values)

    def _name(self, name: str, env: _Env | None, use: _Use) -> None:
        """Follow a name to what it stands for, or leave it to the renderer."""
        bound = _bound_to(name, env)
        if bound is None:
            if name not in self._local:
                key = (name, use)
                target = self._names
                target.setdefault(
                    key,
                    Finding(name, use.kinds, use.how, use.lookup, None, use.any_case),
                )
            return

        for each in bound:
            if each.each is None:
                self._reference(each.node, each.env, use, read_the_rest=False)
            else:
                self._items(each.node, each.env, use, each.each)

    def _items(self, node: nodes.Node, env: _Env | None, use: _Use, each: str) -> None:
        """Read what a loop name stands for: each item, key or value.

        Of whatever the loop may go over: through `default`, `or`, a
        ternary, `iif`, a name and a member, the way a lookup is followed.
        """
        for iterable, iterable_env in self._iterables(node, env):
            if isinstance(iterable, (nodes.List, nodes.Tuple)) and each == "item":
                for item in iterable.items:
                    self._reference(item, iterable_env, use, read_the_rest=False)
            elif isinstance(iterable, nodes.Dict):
                for pair in iterable.items:
                    part = pair.key if each == "item" else pair.value
                    self._reference(part, iterable_env, use, read_the_rest=False)

    def _iterables(
        self, node: nodes.Node, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return the lists and mappings written here an expression may be."""
        found: list[tuple[nodes.Node, _Env | None]] = []
        stack = [(node, env)]
        while stack:
            node, env = stack.pop()
            if isinstance(node, (nodes.List, nodes.Tuple, nodes.Dict)):
                found.append((node, env))
            else:
                stack.extend(self._may_be(node, env))
        return found

    def _may_be(  # noqa: PLR0911 # pylint: disable=too-many-return-statements
        self, node: nodes.Node, env: _Env | None
    ) -> list[tuple[nodes.Node, _Env | None]]:
        """Return what an expression may hand on as it is, and where it is read."""
        if isinstance(node, nodes.Filter) and node.name in _HANDING_ON_FILTERS:
            return [(part, env) for part in _handed_on_by(node)]

        if isinstance(node, nodes.CondExpr):
            return [(branch, env) for branch in _branches(node)]

        if isinstance(node, (nodes.And, nodes.Or)):
            return [(operand, env) for operand in _operands(node)]

        if (choices := self._iif_choices(node, env)) is not None:
            return [(choice, env) for choice in choices]

        if isinstance(node, nodes.Name):
            return [
                (bound.node, bound.env)
                for bound in _bound_to(node.name, env) or ()
                if bound.each is None
            ]

        container, key = _container_and_key(node)
        if container is None or key is None:
            return []
        return _values_at(container, key, env)

    def _found(self, value: str, span: Span | None, use: _Use) -> None:
        """Note one value a template names."""
        if use.lookup == _STATES_SUBSCRIPT.lookup and "." not in value:
            # `states['light']` is the light domain, not a lookup by itself.
            return

        finding = Finding(value, use.kinds, use.how, use.lookup, span, use.any_case)
        target = self._written if use.how is How.WRITTEN else self._findings
        target.setdefault((value, span, use.kinds, use.how, use.lookup), finding)


_COMPARED = _Use(_ENTITY, How.COMPARED, "", many=True)
# `cv.comp_entity_ids` takes a list or comma separated text, and lower cases
# (helpers/config_validation.py).
_WRITTEN = _Use(_ENTITY, How.WRITTEN, "", any_case=True, many=True, whole=True)
_STATES_OBJECT = _Use(_ENTITY, How.LOOKED_UP, f"{_STATES}.", any_case=True)
_STATES_SUBSCRIPT = _Use(_ENTITY, How.LOOKED_UP, f"{_STATES}[]", any_case=True)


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
        name = f"{target.name}.{target.attr}"
        return _Env(name, (_Bound(value, worked_out_in),), into)

    if isinstance(target, nodes.Tuple):
        items = value.items if isinstance(value, (nodes.List, nodes.Tuple)) else None
        for position, part in enumerate(target.items):
            if items is not None and len(items) == len(target.items):
                into = _assigned(part, items[position], worked_out_in, into)
            else:
                into = _unknown(part, into)
        return into

    return into


def _unknown(target: nodes.Node, env: _Env | None) -> _Env | None:
    """Return the names in force after a name gets a value nobody can tell."""
    if isinstance(target, nodes.Name):
        return _Env(target.name, (), env)
    if isinstance(target, nodes.Tuple):
        for part in target.items:
            env = _unknown(part, env)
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
        return _Env(value.name, (_Bound(over, env, "value"),), inner)  # type: ignore[attr-defined]

    return _unknown(target, env)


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
    return _Env(name, (*(_bound_to(name, env) or ()), added), env)


def _merged(before: _Env | None, branches: list[_Env | None]) -> _Env | None:
    """Return the names in force after branches that each may have set some.

    A name set in a branch stands for any of what it was given, and for what
    it stood for before when a branch did not set it.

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
            if env.name not in changed:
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
        merged = _Env(name, tuple(bound), merged)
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
            carried = _Env(each.name, each.bound, carried)
    return carried


def _set_on_namespace(
    name: str, attribute: str, env: _Env | None
) -> tuple[_Bound, ...] | None:
    """Return what `{% set ns.attr = %}` gave last, where it holds.

    `None` when nothing set it since the namespace was given: then the
    namespace holds what it was given with.
    """
    dotted = f"{name}.{attribute}"
    while env is not None:
        if env.name == dotted:
            return env.bound
        if env.name == name:
            return None
        env = env.parent
    return None


def _handed_on_by(node: nodes.Filter) -> list[nodes.Node]:
    """Return what a filter that hands on its value may hand on.

    What is in front of it, and the argument of `default`.
    """
    parts = [node.node] if node.node is not None else []
    if node.name in _DEFAULTS:
        handed = node.args[0] if node.args else None
        handed = handed or _keyword(node.kwargs, "default_value")
        if handed is not None:
            parts.append(handed)
    return parts


def _branches(node: nodes.CondExpr) -> list[nodes.Node]:
    """Return the branches of a ternary it may take."""
    truth = _constant_truth(node.test)
    return [
        branch
        for branch, taken in ((node.expr1, True), (node.expr2, False))
        if branch is not None and truth in (None, taken)
    ]


def _operands(node: nodes.And | nodes.Or) -> list[nodes.Node]:
    """Return the operands of a chain of `and` and `or`, in order."""
    operands: list[nodes.Node] = []
    stack: list[nodes.Node] = [node]
    while stack:
        part = stack.pop()
        if isinstance(part, (nodes.And, nodes.Or)):
            stack.extend((part.right, part.left))
        else:
            operands.append(part)
    return operands


def _is_name(node: nodes.Node, name: str) -> bool:
    """Return whether a node is the name `name`, read."""
    return isinstance(node, nodes.Name) and node.name == name


def _is_literal(node: nodes.Node) -> bool:
    """Return whether an expression is made of literals alone."""
    return not any(
        isinstance(part, (nodes.Name, nodes.Call, nodes.Filter, nodes.Getattr))
        for part in _every_node(node)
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


def _member_name(node: nodes.Getattr | nodes.Getitem) -> str | None:
    """Return the name or literal key after a dot or in brackets."""
    if isinstance(node, nodes.Getattr):
        return node.attr
    return _string(node.arg)


def _folded(node: nodes.Node) -> str | None:
    """Return the text literals joined with `~` or `+` make, or `None`."""
    if not isinstance(node, (nodes.Concat, nodes.Add)):
        return None
    parts = list(_every_node(node))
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


def _container_and_key(
    node: nodes.Node,
) -> tuple[nodes.Node | None, str | int | None]:
    """Return what is looked into and by which key: `x.key`, `x['key']`, `x.get('key')`."""
    if isinstance(node, nodes.Getattr):
        return node.node, node.attr
    if isinstance(node, nodes.Getitem) and isinstance(node.arg, nodes.Const):
        key = node.arg.value
        return node.node, key if isinstance(key, (str, int)) else None
    if (
        isinstance(node, nodes.Call)
        and isinstance(node.node, nodes.Getattr)
        and node.node.attr == "get"
        and node.args
    ):
        return node.node.node, _string(node.args[0])
    return None, None


def _values_at(
    container: nodes.Node, key: str | int, env: _Env | None
) -> list[tuple[nodes.Node, _Env | None]]:
    """Return what a container of the template's holds at a key, and where.

    A namespace attribute set since the namespace was given takes the place
    of what it was given with.
    """
    if not isinstance(container, nodes.Name):
        return [(value, env) for value in _members(container, key)]

    if isinstance(key, str):
        set_on = _set_on_namespace(container.name, key, env)
        if set_on is not None:
            return [(bound.node, bound.env) for bound in set_on]

    return [
        (value, bound.env)
        for bound in _bound_to(container.name, env) or ()
        if bound.each is None
        for value in _members(bound.node, key)
    ]


def _members(container: nodes.Node, key: str | int) -> list[nodes.Node]:
    """Return what a mapping, namespace or list written here holds at a key."""
    if isinstance(container, nodes.Dict):
        return [pair.value for pair in container.items if _string(pair.key) == key]

    if (
        isinstance(container, nodes.Call)
        and _is_name(container.node, "namespace")
        and isinstance(key, str)
    ):
        value = _keyword(container.kwargs, key)
        return [value] if value is not None else []

    if (
        isinstance(container, (nodes.List, nodes.Tuple))
        and isinstance(key, int)
        and -len(container.items) <= key < len(container.items)
    ):
        return [container.items[key]]

    return []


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
            # Never, the `else` instead, or any number of times.
            reached = states | self._statements(node.else_, states)
            while (more := reached | self._statements(node.body, reached)) != reached:
                reached = more
            return reached

        if isinstance(node, (nodes.With, nodes.Scope, nodes.ScopedEvalContextModifier)):
            return self._statements(node.body, states)

        if isinstance(node, (nodes.CallBlock, nodes.FilterBlock, nodes.Include)):
            # Writes what nobody can tell from here.
            return self._value(states)

        # A macro or a block `set` writes into something else.
        return states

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
        tree, spans = _parse(template)
        return _Reader(tree, spans, shadowed).read()
    except _CouldNotRead as error:
        _say_once(template, error.unread, str(error))
        return TemplateReading(unread=error.unread)
    except RecursionError:
        _say_once(template, Unread.TOO_DEEP, "nested too deep")
        return TemplateReading(unread=Unread.TOO_DEEP)
    except TemplateError as error:
        _say_once(template, Unread.SYNTAX, str(error))
        return TemplateReading(unread=Unread.SYNTAX)


def _say_once(template: str, unread: Unread, detail: str) -> None:
    """Log at debug that a template could not be read, once per template."""
    key = hash(template)
    if key in _said or len(_said) >= _SAY_ONCE_LIMIT:
        return

    _said.add(key)
    LOGGER.debug(
        "Could not read the template '%s...' (%s): %s", template[:50], unread, detail
    )


def entity_ids_in_reading(
    reading: TemplateReading,
    *,
    written_is_reference: bool = False,
    given: Mapping[str, Iterable[str]] | None = None,
) -> frozenset[str]:
    """Return the entity IDs a template reading names.

    The literals that may be an entity ID and are one: lower cased where
    Home Assistant lower cases them, and the placeholders the old reader
    lets go let go here too. What the template writes out counts when its
    output is a reference (`written_is_reference`, see
    `templates_in_configuration`): then comma separated text is split, like
    `cv.comp_entity_ids` does.

    `given` holds the values the configuration gives names the template
    leaves open, like a plain `variables:` value. A name not in it, or a
    value that is no text, finds nothing.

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
            entity_ids.update(
                _entity_ids(
                    value, any_case=finding.any_case, split=finding.how is How.WRITTEN
                )
            )

    return frozenset(entity_ids)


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
    given: Mapping[str, Iterable[str]] | None = None,
) -> frozenset[str]:
    """Return the entity IDs a template names, like the old entity reader.

    The same question `template_extraction.extract_entities_from_template_regex`
    answers, without the action names it drops: which names are actions is
    the caller's to know, not the template's.
    """
    return entity_ids_in_reading(
        read_template(template, shadowed),
        written_is_reference=written_is_reference,
        given=given,
    )


# Where a configuration gives its templates a value, and where it does not:
# what is handed to an action belongs to whatever is called.
_VARIABLE_BLOCKS = frozenset({"trigger_variables", "variables"})
_PAYLOAD_KEYS = frozenset({"data", "data_template", "service_data"})

# Where Home Assistant takes what a template writes out as entity IDs.
_ENTITY_ID_KEY = "entity_id"
# `stop` with `response_variable` hands that variable to whoever called the
# script (`_async_stop_step`, helpers/script.py). What it holds is used out
# of sight, like what is handed to a macro.
_STOP = "stop"
_RESPONSE_VARIABLE = "response_variable"


def templates_in_configuration(config: Any) -> list[tuple[str, bool]]:
    """Return each template of a configuration, and whether its output is a reference.

    The same templates, in the same order, as
    `template_extraction.extract_template_strings_from_config`. The output
    is a reference under `entity_id`, and in a variable a script hands out
    as its response.
    """
    responses: set[str] = set()
    _collect_responses(config, responses)
    found: list[tuple[str, bool]] = []
    _collect_templates(config, None, responses, found, in_variables=False)
    return found


def _collect_responses(node: Any, responses: set[str]) -> None:
    """Collect the variables a configuration hands out as a script's response."""
    if isinstance(node, list):
        for item in node:
            _collect_responses(item, responses)
        return
    if not isinstance(node, dict):
        return

    if _STOP in node and isinstance(name := node.get(_RESPONSE_VARIABLE), str):
        responses.add(name)
    for value in node.values():
        _collect_responses(value, responses)


def _collect_templates(
    node: Any,
    key: Any,
    responses: set[str],
    found: list[tuple[str, bool]],
    *,
    in_variables: bool,
) -> None:
    """Collect the templates of a part of a configuration, and what their key says."""
    if isinstance(node, str):
        if is_template_string(node):
            handed_out = in_variables and key in responses
            found.append((node, key == _ENTITY_ID_KEY or handed_out))
    elif isinstance(node, dict):
        # The values of a variable block are the variables, by name.
        is_variable_block = key in _VARIABLE_BLOCKS
        for name, value in node.items():
            _collect_templates(
                value, name, responses, found, in_variables=is_variable_block
            )
    elif isinstance(node, (list, tuple)):
        for item in node:
            _collect_templates(item, key, responses, found, in_variables=in_variables)


def values_given_to_templates(config: Any) -> dict[str, frozenset[str]]:
    """Return the text each variable of a configuration may hold.

    A plain value is what it says. A templated one is what its template
    writes out, when that is a literal and all of the output. A list of plain values is each of
    them. Anything else is left out, and a name it gives finds nothing.
    A name given in several places may hold any of what it is given.
    """
    values: defaultdict[str, set[str]] = defaultdict(set)
    _collect_values(config, values)
    return {name: frozenset(held) for name, held in values.items()}


def _collect_values(node: Any, values: defaultdict[str, set[str]]) -> None:
    """Collect the variables a part of a configuration gives its templates."""
    if isinstance(node, list):
        for item in node:
            _collect_values(item, values)
        return
    if not isinstance(node, dict):
        return

    for key, value in node.items():
        if key in _VARIABLE_BLOCKS and isinstance(value, dict):
            for name, held in value.items():
                if isinstance(name, str):
                    values[name].update(_text_held(held))
        elif key not in _PAYLOAD_KEYS:
            _collect_values(value, values)


def _text_held(value: Any) -> set[str]:
    """Return the text a variable's value may be."""
    if isinstance(value, list):
        return {
            item
            for item in value
            if isinstance(item, str) and not is_template_string(item)
        }
    if not isinstance(value, str):
        return set()
    if not is_template_string(value):
        return {value}

    reading = read_template(value)
    if reading.output is not Output.WHOLE:
        return set()
    return {finding.value for finding in reading.written}

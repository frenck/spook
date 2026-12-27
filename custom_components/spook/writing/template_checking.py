"""Spook - Your homie. Checking templates while somebody types them.

What the code editor of Home Assistant holds is a draft: not saved, and
maybe never. This asks the questions the template repairs ask, of that
draft, and says where in the text each answer goes. The same readers and
the same idea of what exists as the repairs, so what is said here is what
the repair would say once the draft is saved. Never a second copy of that
logic.

The editor holds a template on its own (`jinja2`), or YAML with templates
in it (`yaml`). In YAML each template is found back as YAML reads it, and
every place in it is mapped back into the text. A place that cannot be
mapped back exactly goes on the whole template: never on a wrong spot.

In an automation or a script, what YAML names outside of its templates is
asked of the reference repairs too: an entity, area, device, floor or
label written out, like in a target. Those repairs say what leads nowhere,
this only finds where it is written. On a dashboard the same goes for what
its repairs read off a card, a badge or a view, by their own walks.

Left out for now, on purpose: unknown variables and limited functions.
Both depend on what renders the template and on the draft around it, like
the variables of the automation being edited. Spook judges the draft, never
the saved configuration, so those wait for the editor to say more about
where it is: see `Context`.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field, replace
import re
from typing import TYPE_CHECKING, Any, Final, Literal

import yaml

from homeassistant.const import CONF_ENABLED, CONF_SCENE
from homeassistant.helpers import config_validation as cv

from ..base.configuration_cache import read_once
from ..const import LOGGER
from ..dashboards.extraction import (
    _MARKDOWN_CARD,
    _MARKDOWN_CONTENT,
    _MARKDOWN_VARIABLES,
    cards_of_type,
    extract_actions_from_dashboard_node,
    extract_areas_from_dashboard_node,
    extract_devices_from_dashboard_node,
    extract_devices_the_browser_looks_up,
    extract_entities_from_dashboard_node,
    extract_not_entity_ids_from_dashboard_node,
    extract_targeted_floors_from_dashboard_node,
    extract_targeted_labels_from_dashboard_node,
    is_whole_dashboard,
    noting_where_read,
    parts_read,
)
from ..references.attribute_checking import async_unknown_attributes, attribute_of
from ..references.entity_filtering import (
    async_filter_known_device_ids,
    async_filter_known_entity_ids,
    async_filter_known_services,
    async_get_all_area_ids,
    async_get_all_entity_ids,
    async_template_areas_not_found,
    async_template_floors_not_found,
    async_template_floors_or_areas_not_found,
    async_template_labels_not_found,
)
from ..references.extraction import (
    VALUE_KEYS,
    is_switched_off,
    numeric_threshold_values,
    state_condition_values,
    without_disabled_steps,
    without_never_rendered,
)
from ..references.state_checking import async_unknown_states
from ..templates.never_true import (
    TemplateRole,
    never_passes,
    templates_compared_as_text,
    templates_that_have_to_pass,
)
from ..templates.reading import (
    TEMPLATE_ENTITY_DATA_KEYS,
    ComparedState,
    Finding,
    Pair,
    ProbedAttribute,
    StateAsNumber,
    StateComparedWithNumber,
    StateLookup,
    TemplateReading,
    Token,
    attribute_pairs_in_reading,
    device_ids_in_reading,
    entity_ids_in_reading,
    is_template_string,
    not_entity_ids_in_reading,
    read_template,
    registry_lookups_in_reading,
    state_pairs_in_reading,
    templates_in_configuration,
    tokens_in_template,
    values_given_to_each_template,
    whole_literal_lookups,
)
from ..templates.rendered_in_full import names_given_while_running
from ..templates.unknown_functions import template_globals
from .draft_checking import (
    async_describe_unknown_entities,
    async_unknown_references,
    async_unknown_written_on_dashboard,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

    from homeassistant.core import HomeAssistant

type Mode = Literal["jinja2", "yaml"]
type Severity = Literal["error", "warning", "info"]

MODES: Final = ("jinja2", "yaml")

# Where the editor sits, as far as it can tell. A dashboard renders a
# template with nothing around it that gives its names a value, so there
# only what is sure to be looked up counts, like the dashboard repairs.
KINDS: Final = ("automation", "script", "template", "dashboard", "tools")

# What a template does where it sits, for whoever knows it.
ROLES: Final = {
    "condition": TemplateRole.CONDITION,
    "trigger": TemplateRole.TRIGGER,
    "wait": TemplateRole.WAIT,
}

# Past this, the editor holds something else than a template to check.
MAX_TEXT_LENGTH: Final = 100_000

# How many templates are read before Home Assistant gets a turn for its own work.
_PER_TURN: Final = 25


@dataclass(frozen=True, slots=True)
class Context:
    """What the editor knows about where the template is.

    The seam for the checks that depend on it. `variables` are the names
    whatever renders the template hands it, like the variables of the
    automation being edited: a lookup by one of those is not Home
    Assistant's. `role` is what a template on its own does, like the value
    template of a template condition. `kind` the page it is on.
    """

    kind: str | None = None
    role: str | None = None
    variables: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class Placed:
    """One thing to say, and where in the editor it goes."""

    start: int
    end: int
    severity: Severity
    # What it is about, like `unknown_entity`.
    kind: str
    # The string that says it, under `code_editor.check`.
    key: str
    placeholders: dict[str, str] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        """Return it the way the editor takes it."""
        return {
            "from": self.start,
            "to": self.end,
            "severity": self.severity,
            "kind": self.kind,
            "key": self.key,
            "placeholders": self.placeholders,
        }


@dataclass(slots=True)
class _Template:  # pylint: disable=too-many-instance-attributes
    """One template in the editor, and how to find its places back in the text."""

    # As Jinja reads it: for YAML, the value YAML reads.
    template: str
    # The whole template in the editor, for what has no place of its own.
    start: int
    end: int
    # Where each character of `template` sits in the editor, -1 where that
    # is not known. None when the template is all of the text: then a place
    # in one is the same place in the other.
    offsets: list[int] | None = None
    # The text of the editor, to check a mapped place against.
    text: str = ""
    # How YAML wrote the value: a quote, or nothing.
    style: str | None = None
    # What it does where it has to pass. More than one for YAML used in
    # several places, like an anchor that is a trigger and a condition.
    roles: tuple[TemplateRole, ...] = ()
    # The YAML it was read from, to find out what it does there.
    node: yaml.ScalarNode | None = None
    # What it writes out is taken as a reference, like under `entity_id`.
    reference: bool = False
    # What the configuration around it gives the names it leaves open, like
    # a plain variable.
    given: Mapping[str, Iterable[Any]] | None = None
    # Each place YAML uses it, through an alias: whether what it writes out
    # is a reference there, and what it is given there. Two loops can give
    # one alias other items, and each is checked with its own, see
    # `_each_use`.
    uses: tuple[tuple[bool, Mapping[str, Iterable[Any]] | None], ...] = ()
    # All the reader says, and what of it counts as a reference here: on a
    # dashboard only what is sure to be looked up.
    reading: TemplateReading = field(default_factory=TemplateReading)
    references: TemplateReading = field(default_factory=TemplateReading)
    tokens: list[Token] | None = None
    index: _Index | None = None

    def place(self, start: int, end: int) -> tuple[int, int]:
        """Return where a part of the template is in the editor.

        On the whole template when that part cannot be found back exactly.
        """
        if self.offsets is None:
            return start, end

        if not 0 <= start < end <= len(self.offsets):
            return self.start, self.end
        mapped = self.offsets[start:end]
        if -1 in mapped:
            return self.start, self.end

        # A quote doubled or escaped in YAML is one in the value; spaces
        # can fold. Anything else that differs is a place found wrong.
        written = self.text[mapped[0] : mapped[-1] + 1]
        if self.style == "'":
            written = written.replace("''", "'")
        elif self.style == '"':
            written = written.replace('\\"', '"').replace("\\\\", "\\")
        if written.split() != self.template[start:end].split():
            return self.start, self.end
        return mapped[0], mapped[-1] + 1


@dataclass(frozen=True, slots=True)
class _Chain:
    """A run of members from `states` on, like `states.light.kitchen.state`."""

    start: int
    # Each member as written: a name after a dot, or a string in brackets
    # without its quotes, like `states['light'].kitchen`.
    parts: tuple[str, ...]
    # How many of the parts come after a dot, before the first in brackets.
    dotted: int


# The names that look up a state. Only a template with one of them, once,
# gets a mark on a lookup.
_STATE_LOOKUPS = ("states", "is_state")


@dataclass(frozen=True, slots=True)
class _Index:
    """Where things are among the tokens of a template, found in one go.

    So placing a thousand findings looks a thousand things up, rather than
    going through every token a thousand times.
    """

    # Each run of members from `states` on, by the entity ID of its first
    # two in lower case. Not one that is a member of something else.
    chains: dict[str, list[_Chain]]
    # Where each string is, by its text in lower case, without its quotes.
    strings: dict[str, list[int]]
    # Where each name is, as written.
    names: dict[str, list[int]]
    # Where each lookup of a state is, see `_only_lookup`.
    lookups: tuple[int, ...]


def _index(template: _Template) -> _Index:
    """Return the index of the tokens of a template, made once."""
    if template.index is not None:
        return template.index

    tokens = template.tokens or []
    chains: dict[str, list[_Chain]] = {}
    strings: dict[str, list[int]] = {}
    names: dict[str, list[int]] = {}
    for at, token in enumerate(tokens):
        if token.kind == "string":
            strings.setdefault(token.value[1:-1].lower(), []).append(at)
            continue
        if token.kind != "name":
            continue

        names.setdefault(token.value, []).append(at)
        if token.value == "states" and _value(tokens, at - 1) != ".":
            chain = _chain_from(tokens, at)
            if len(chain.parts) >= 2 and "." not in chain.parts[0]:  # noqa: PLR2004
                entity_id = f"{chain.parts[0]}.{chain.parts[1]}".lower()
                chains.setdefault(entity_id, []).append(chain)

    lookups = tuple(at for name in _STATE_LOOKUPS for at in names.get(name, []))
    template.index = _Index(chains, strings, names, lookups)
    return template.index


def _chain_from(tokens: list[Token], start: int) -> _Chain:
    """Return the members taken from `states` on, after a dot or in brackets."""
    parts: list[str] = []
    dotted: int | None = None
    at = start + 1
    while at + 1 < len(tokens):
        if tokens[at].value == ".":
            parts.append(tokens[at + 1].value)
            at += 2
        elif (
            tokens[at].value == "["
            and tokens[at + 1].kind == "string"
            and _value(tokens, at + 2) == "]"
        ):
            if dotted is None:
                dotted = len(parts)
            parts.append(tokens[at + 1].value[1:-1])
            at += 3
        else:
            break
    return _Chain(start, tuple(parts), len(parts) if dotted is None else dotted)


def templates_in_jinja(text: str, context: Context) -> list[_Template]:
    """Return the template an editor in Jinja mode holds: all of it.

    Marked as a whole without the whitespace around it, but read from the
    first character on, so its places are places in the text.
    """
    start, end = _trimmed(text, 0, len(text))
    return [
        _Template(
            template=text,
            start=start,
            end=end,
            text=text,
            roles=(ROLES[context.role],) if context.role in ROLES else (),
        )
    ]


class _Loader(yaml.SafeLoader):  # pylint: disable=too-many-ancestors
    """YAML as Home Assistant writes it: a tag of its own is just a value."""

    # How deep the node being composed is.
    depth = 0

    def compose_node(self, parent: yaml.Node | None, index: Any) -> yaml.Node:
        """Compose a node, unless it is nested deeper than anything goes through.

        PyYAML composes a nested node by calling itself, and so does each
        walk of the configuration after it. A short text of brackets in
        brackets would run out of Python's stack on the way.
        """
        self.depth += 1
        try:
            if self.depth > _DEEPEST:
                raise _TooLargeError
            return super().compose_node(parent, index)
        finally:
            self.depth -= 1


class _Written(str):
    """Text read from the YAML, that knows the node it was read from.

    So a template the configuration hands back, like one that has to pass,
    is found back in the editor: by the node, as the same text can be in
    more than one place.
    """

    __slots__ = ("node",)
    node: yaml.ScalarNode


def _construct_written(loader: _Loader, node: yaml.ScalarNode) -> _Written:
    """Return text read from the YAML, with the node it was read from."""
    written = _Written(loader.construct_scalar(node))
    written.node = node
    return written


_STRING_TAG = "tag:yaml.org,2002:str"

# `!secret`, `!input`, `!include` and friends: nothing of the template.
_Loader.add_multi_constructor("!", lambda _loader, _suffix, _node: None)
_Loader.add_constructor(_STRING_TAG, _construct_written)

# Where a template has to pass, `cv.template` takes any value as its text:
# `value_template: false` is the template `False`. YAML reads that value as
# a boolean or a number, which knows no node. Under these keys it is read
# again as the text Home Assistant makes of it, with its node, for what has
# to pass only (`_RoleLoader`): everywhere else it is what YAML reads.
_TEMPLATE_KEYS = frozenset({"value_template", "wait_template"})
_READ_AS_TEXT = frozenset(
    {"tag:yaml.org,2002:bool", "tag:yaml.org,2002:int", "tag:yaml.org,2002:float"}
)


class _RoleLoader(_Loader):  # pylint: disable=too-many-ancestors
    """YAML read again, with a boolean or a number under a template key as text."""

    def __init__(self, as_text: set[int]) -> None:
        """Start with the nodes to read as text."""
        super().__init__("")
        self.as_text = as_text

    def construct_object(self, node: yaml.Node, deep: bool = False) -> Any:  # noqa: FBT001, FBT002
        """Construct a node, as text when it is one of those."""
        value = super().construct_object(node, deep=deep)
        if id(node) not in self.as_text:
            return value
        written = _Written(str(value))
        written.node = node
        return written


# The keys that name an action, in automations, scripts and cards. Only a
# value shaped like `domain.name` is one: a card also says `action: navigate`.
# Not in what an action or an event is handed, or a variable: that is a
# value of whatever gets it, and nothing is run by it.
_ACTION_KEYS = frozenset({"action", "service", "service_template", "perform_action"})
_ACTION = re.compile(r"\A[a-z0-9_]+\.[a-z0-9_]+\Z", re.IGNORECASE)
# Where what is written is a value, never a step: what an action is handed,
# the attributes of a template entity, which have names of any kind, and the
# fields of a script, whose `default` and `example` are what somebody might
# hand it. Templates in there are still taken: which ones are rendered, the
# reading of the configuration says.
_DATA_KEYS = VALUE_KEYS | TEMPLATE_ENTITY_DATA_KEYS | {"fields"}

# The keys an automation or a script names something by as it is, outside
# of a template, and what the repairs call what they name: the entity of a
# target, a trigger or a condition, the zone of a zone trigger, the entity
# a numeric state trigger takes as its threshold, and so on.
_REFERENCE_KEYS: Final = {
    "above": "entities",
    "area_id": "areas",
    "below": "entities",
    "device_id": "devices",
    "entity_id": "entities",
    "floor_id": "floors",
    "label_id": "labels",
    "zone": "entities",
}

# The pages where a reference written out is judged, by the repairs of the
# same name. A dashboard has repairs of its own, that read other keys: see
# `_async_dashboard_references`. Not the helpers page: the editor of every
# helper there says the same, and only a template helper has repairs that
# read what its YAML names.
_REFERENCE_PAGES: Final = ("automation", "script")


# Past this many nodes, with every alias written out in full, YAML is not
# read. A few anchors that each point at the one before make a short text
# that is billions of nodes for whatever goes through it as a configuration.
# Text of the longest the editor sends, written out, stays well below this.
_MOST_NODES = 200_000
# Past this many levels of nesting, YAML is not read either. Configuration
# of a house goes a few dozen deep at most.
_DEEPEST = 100


class _TooLargeError(Exception):
    """YAML that holds more than can be gone through, or itself."""


def _too_large(root: yaml.Node) -> bool:
    """Return whether YAML is too large to go through, every alias written out.

    Too many nodes, or nested too deep, or holds itself: an alias inside
    what it points at. Each node is counted once, with what it holds and
    how deep that goes, so this itself stays as small as the text.
    """
    # By node: how many nodes it is, and how deep what it holds goes.
    sizes: dict[int, tuple[int, int]] = {}
    counting: set[int] = set()

    def size(node: yaml.Node, level: int) -> tuple[int, int]:
        if (known := sizes.get(id(node))) is not None:
            # An alias deeper down holds all of it there again.
            if level + known[1] > _DEEPEST:
                raise _TooLargeError
            return known
        if level > _DEEPEST or id(node) in counting:
            raise _TooLargeError

        counting.add(id(node))
        children: list[yaml.Node] = []
        if isinstance(node, yaml.SequenceNode):
            children = node.value
        elif isinstance(node, yaml.MappingNode):
            children = [part for pair in node.value for part in pair]

        total, below = 1, 0
        for child in children:
            child_total, child_below = size(child, level + 1)
            total, below = total + child_total, max(below, child_below + 1)
            if total > _MOST_NODES:
                raise _TooLargeError

        counting.discard(id(node))
        sizes[id(node)] = (total, below)
        return total, below

    try:
        size(root, 1)
    except _TooLargeError, RecursionError:
        return True
    return False


@dataclass(slots=True)
class _InYaml:  # pylint: disable=too-many-instance-attributes
    """What a walk of the YAML finds."""

    templates: list[_Template] = field(default_factory=list)
    # The keys written as a template, if any of them is rendered.
    keys: list[_Template] = field(default_factory=list)
    actions: list[tuple[str, int, int]] = field(default_factory=list)
    # Each value written out under a key of `_REFERENCE_KEYS`, outside of
    # data, with what the repairs call what it names, like `areas`.
    references: list[tuple[str, yaml.ScalarNode]] = field(default_factory=list)
    # Each node, and whether it was gone through in a payload. An alias can
    # be data in one place and a step in another: as a step, its actions
    # count.
    seen: set[tuple[int, bool]] = field(default_factory=set)
    # The nodes already taken as a template, wherever they are used.
    templated: set[int] = field(default_factory=set)
    # A boolean or a number where a template has to pass, see `_RoleLoader`.
    as_text: set[int] = field(default_factory=set)
    # The YAML as a configuration for what has to pass: with those as text.
    roles_config: Any = None


def read_yaml(text: str) -> tuple[_InYaml, Any]:
    """Return the templates and actions in YAML, and the YAML as a configuration.

    YAML that does not read is read up to the line Home Assistant points
    out, which is where somebody is typing, more often than not. What is
    above it is checked as it is, next to Home Assistant's error. Nothing
    when that does not read either.
    """
    try:
        return _read_yaml(text)
    except yaml.MarkedYAMLError as error:
        marks = [mark for mark in (error.context_mark, error.problem_mark) if mark]
        if not marks:
            return _InYaml(), None
        line = min(mark.line for mark in marks)
        above = "".join(text.splitlines(keepends=True)[:line])
    except yaml.YAMLError:
        return _InYaml(), None

    try:
        return _read_yaml(above)
    except yaml.YAMLError:
        return _InYaml(), None


def _read_yaml(text: str) -> tuple[_InYaml, Any]:
    """Return the templates and actions in YAML, and the YAML as a configuration."""
    found = _InYaml()
    loader = _Loader(text)
    try:
        try:
            node = loader.get_single_node()
        except _TooLargeError:
            return found, None
        if node is None or _too_large(node):
            return found, None
        _merge(loader, node)
        _walk(node, text, found, in_payload=False)
        # After the walk: constructing merges `<<` keys into the nodes. A
        # value its tag cannot be, like `!!int ghost`, raises what Python
        # raises, not a YAML error: nothing is read, like YAML that does
        # not read.
        try:
            config = loader.construct_document(node)
        except KeyError, OverflowError, TypeError, ValueError:
            return _InYaml(), None
    finally:
        loader.dispose()

    found.roles_config = config
    if found.as_text:
        roles_loader = _RoleLoader(found.as_text)
        try:
            found.roles_config = roles_loader.construct_document(node)
        finally:
            roles_loader.dispose()
    return found, config


def _merge(loader: _Loader, root: yaml.Node) -> None:
    """Merge each `<<` key into its mapping, the way constructing the YAML does.

    Before the walk, so it goes through what Home Assistant gets: a step
    that takes `enabled: false` from what it merges is switched off. After
    the size is known: merging writes every merged key out again.
    """
    seen: set[int] = set()
    waiting = [root]
    while waiting:
        node = waiting.pop()
        if id(node) in seen:
            continue
        seen.add(id(node))
        if isinstance(node, yaml.MappingNode):
            loader.flatten_mapping(node)
            waiting.extend(part for pair in node.value for part in pair)
        elif isinstance(node, yaml.SequenceNode):
            waiting.extend(node.value)


def _effective(node: yaml.MappingNode) -> list[tuple[yaml.Node, yaml.Node]]:
    """Return the pairs of a mapping that count: of a key given twice, the last.

    Like a key merged in with `<<` that the mapping gives itself too: its
    own goes over the merged one, the way constructing the YAML takes it.
    """
    pairs: dict[Any, tuple[yaml.Node, yaml.Node]] = {}
    for key, value in node.value:
        name = key.value if isinstance(key, yaml.ScalarNode) else id(key)
        pairs[name] = (key, value)
    return list(pairs.values())


def _walk(
    node: yaml.Node,
    text: str,
    found: _InYaml,
    *,
    in_payload: bool,
) -> None:
    """Go through a node of YAML for its templates, and the actions it names."""
    # An alias is the node it points at, again.
    if (id(node), in_payload) in found.seen:
        return
    found.seen.add((id(node), in_payload))

    if isinstance(node, yaml.ScalarNode):
        _take_template(node, text, found.templates, found)
        return

    if isinstance(node, yaml.SequenceNode):
        for item in node.value:
            _walk(item, text, found, in_payload=in_payload)
        return

    if not isinstance(node, yaml.MappingNode):
        return
    # Switched off, a step never runs: nothing in it is judged, like the
    # repairs leave it out.
    if not in_payload and _switched_off(node):
        return

    for key, value in _effective(node):
        name = key.value if isinstance(key, yaml.ScalarNode) else None
        # A key can be a template too: Home Assistant renders those of data.
        # Which ones it renders, the reading of the configuration says.
        _take_template(key, text, found.keys, found)
        if not in_payload:
            _step_value(name, value, found)
        _walk(value, text, found, in_payload=in_payload or name in _DATA_KEYS)


def _take_template(
    node: yaml.Node, text: str, into: list[_Template], found: _InYaml
) -> None:
    """Take a node that is a template, once, wherever it is used."""
    if _is_template_node(node) and id(node) not in found.templated:
        found.templated.add(id(node))
        into.append(_template_in_yaml(node, text))


def _step_value(name: str | None, value: yaml.Node, found: _InYaml) -> None:
    """Take what a value outside of data says: an action, a reference, or a template."""
    if name in _REFERENCE_KEYS:
        label = _REFERENCE_KEYS[name]
        items = value.value if isinstance(value, yaml.SequenceNode) else [value]
        found.references.extend(
            (label, item) for item in items if _is_written_out(item)
        )

    if not isinstance(value, yaml.ScalarNode):
        return

    if name in _ACTION_KEYS and value.tag == _STRING_TAG and _ACTION.match(value.value):
        found.actions.append(
            (value.value, value.start_mark.index, value.end_mark.index)
        )
    elif name in _TEMPLATE_KEYS and value.tag in _READ_AS_TEXT:
        found.as_text.add(id(value))


def _switched_off(node: yaml.MappingNode) -> bool:
    """Return whether a step, trigger or condition in YAML says `enabled: false`."""
    return any(
        isinstance(key, yaml.ScalarNode)
        and key.value == CONF_ENABLED
        and isinstance(value, yaml.ScalarNode)
        and is_switched_off({CONF_ENABLED: value.value})
        for key, value in _effective(node)
    )


def _is_written_out(node: yaml.Node) -> bool:
    """Return whether a node of YAML is text as it is: no template, no `!input`."""
    return (
        isinstance(node, yaml.ScalarNode)
        and node.tag == _STRING_TAG
        and not is_template_string(node.value)
    )


def _is_template_node(node: yaml.Node) -> bool:
    """Return whether a node of YAML is text that is a template."""
    return (
        isinstance(node, yaml.ScalarNode)
        and node.tag == _STRING_TAG
        and is_template_string(node.value)
    )


def _roles_in_yaml(
    templates: list[_Template], config: Any, text: str
) -> list[_Template]:
    """Give each template in YAML what it does there, where it has to pass.

    Asked of the same reading the repair does, so a condition is one where
    the repair says it is: not a variable that happens to be called
    `condition`, not in what is switched off, and not a `repeat` told to
    go on `until` false. Returns, like the repair takes them, what has to
    pass without any Jinja in it, like `value_template: "on"`: Home
    Assistant takes that text as it is, and it never passes either.
    """
    roles: dict[int, list[TemplateRole]] = {}
    values: dict[int, _Written] = {}
    for role, template in templates_that_have_to_pass(config):
        if isinstance(template, _Written):
            values[id(template.node)] = template
            held = roles.setdefault(id(template.node), [])
            if role not in held:
                held.append(role)

    for template in templates:
        template.roles = tuple(roles.pop(id(template.node), ()))

    plain: list[_Template] = []
    for node_id, left in roles.items():
        template = _plain_in_yaml(values[node_id], text)
        template.roles = tuple(left)
        plain.append(template)
    return plain


def _plain_in_yaml(value: _Written, text: str) -> _Template:
    """Return text without Jinja in YAML, as Home Assistant reads it.

    `value_template: yes` is the template `True`, and that is judged. It
    is only ever marked as a whole, where it is written.
    """
    start, end = _place_in_yaml(value.node, text)
    return _Template(
        template=str(value),
        start=start,
        end=end,
        # Nothing in it is found back: anything goes on all of it.
        offsets=[],
        text=text,
        style=value.node.style,
        node=value.node,
    )


def _place_in_yaml(node: yaml.ScalarNode, text: str) -> tuple[int, int]:
    """Return where a value is in YAML, without an anchor, tag or whitespace."""
    return _trimmed(text, _value_start(node, text), node.end_mark.index)


def _compared_as_text(config: Any, text: str) -> list[Placed]:
    """Return the templates in YAML that Home Assistant compares as text.

    Like `to: "{{ 'on' }}"` of a state trigger: it is never rendered, so
    no state is ever that text. The same the repair reports.
    """
    # One alias used many times is one place, marked once.
    nodes = {
        id(template.node): template.node
        for _key, template in templates_compared_as_text(config)
        if isinstance(template, _Written)
    }
    return [
        Placed(*_place_in_yaml(node, text), "warning", "never_true", "never_rendered")
        for node in nodes.values()
    ]


def _markdown_in_yaml(found: _InYaml, config: Any) -> list[_Template]:
    """Return the templates a dashboard renders: the content of a markdown card.

    The same cards the dashboard repairs read. Anything else on a card,
    like its title, is text the frontend shows as it is.
    """
    contents = {
        id(content.node)
        for card in cards_of_type(config, _MARKDOWN_CARD)
        if isinstance(content := card.get(_MARKDOWN_CONTENT), _Written)
    }
    return [template for template in found.templates if id(template.node) in contents]


def _rendered_in_yaml(found: _InYaml, config: Any) -> list[_Template]:
    """Return the templates in YAML Home Assistant renders, and what they write out.

    Asked of the same reading the repair does: not the alias, description
    or fields of an automation or script, which are never rendered, but
    the keys of data, which are. And whether what one writes out is taken
    as a reference, like under `entity_id`.
    """
    # Like the repairs: a variable a step switched off sets is never set.
    running = without_never_rendered(without_disabled_steps(config))

    # Both lists hold each use of each template, in the same order. An
    # alias is one node used in many places, and each of them can be
    # another kind of key, in another loop: each use is kept apart, the
    # way the repairs read them one by one.
    uses: dict[int, list[tuple[bool, Mapping[str, Iterable[Any]]]]] = {}
    # The same kind of key in the same loop gives the same: once. Looked up,
    # not searched for, as an alias can be used many times. Every mapping
    # seen is kept in `uses`, so its identity is not handed to another.
    seen: set[tuple[int, bool, int]] = set()
    for (template, reference), (_same_template, values) in zip(
        templates_in_configuration(running),
        values_given_to_each_template(running),
        strict=True,
    ):
        if not isinstance(template, _Written):
            continue

        use = (id(template.node), reference, id(values))
        if use in seen:
            continue
        seen.add(use)
        uses.setdefault(id(template.node), []).append((reference, values))

    kept: list[_Template] = []
    for template in [*found.templates, *found.keys]:
        if held := uses.get(id(template.node)):
            template.reference, template.given = held[0]
            template.uses = tuple(held)
            kept.append(template)
    return kept


def templates_rendered_in_yaml(text: str) -> tuple[list[_Template], Any]:
    """Return the templates of YAML that Home Assistant renders, and the YAML read."""
    found, config = read_yaml(text)
    return _rendered_in_yaml(found, config), config


def _each_use(templates: list[_Template]) -> list[_Template]:
    """Return a template for each use of one, with what it is given there.

    An alias used in two loops is one template, looked up with the items
    of each loop: a lookup that finds nothing in one of them is marked,
    even when the other finds it. The reading is shared, it is the same
    text. What two uses both say is said once, see `_said_once`.
    """
    each: list[_Template] = []
    for template in templates:
        each.append(template)
        each.extend(
            replace(template, reference=reference, given=given)
            for reference, given in template.uses[1:]
        )
    return each


def _said_once(placed: list[Placed]) -> list[Placed]:
    """Return what is found, without what two uses of one alias both found.

    The same thing, at the same place, about the same value.
    """
    seen: set[tuple[Any, ...]] = set()
    once: list[Placed] = []
    for one in placed:
        said = (
            one.start,
            one.end,
            one.severity,
            one.kind,
            one.key,
            tuple(sorted(one.placeholders.items())),
        )
        if said not in seen:
            seen.add(said)
            once.append(one)
    return once


def _template_in_yaml(node: yaml.ScalarNode, text: str) -> _Template:
    """Return a template YAML holds, with where each of its characters is."""
    start, end = _place_in_yaml(node, text)
    return _Template(
        template=node.value,
        start=start,
        end=end,
        offsets=_offsets(node, text),
        text=text,
        style=node.style,
        node=node,
    )


def _value_start(node: yaml.ScalarNode, text: str) -> int:
    """Return where a YAML value starts, after an anchor or a tag in front of it.

    YAML has the node start there, like `&always "{{ true }}"`. Neither
    holds whitespace, and whitespace follows each.
    """
    at = node.start_mark.index
    end = node.end_mark.index
    while at < end and text[at] in "&!":
        while at < end and not text[at].isspace():
            at += 1
        while at < end and text[at].isspace():
            at += 1
    return at


def _offsets(node: yaml.ScalarNode, text: str) -> list[int]:
    r"""Return where each character of a YAML value sits in the text.

    YAML hands back the value without the marks it was written with: the
    quotes, an escape, the indentation of a block, a line folded into a
    space. So each character is looked for from where the one before it
    was, passing only over what can be such a mark. An escape that stands
    for another character, like `\x73`, is -1: it is not written as
    itself. Once a character is not where it can be, the rest is -1 too,
    and `_Template.place` checks every place against the text.
    """
    at = _value_start(node, text)
    end = node.end_mark.index
    if node.style in ("'", '"'):
        at += 1
    elif node.style in ("|", ">"):
        # The value starts on the line after the `|` or `>`.
        at = text.find("\n", at, end) + 1 or end

    offsets: list[int] = []
    for character in node.value:
        if (where := _written_at(character, text, at, end, node.style)) is None:
            break
        offset, at = where
        offsets.append(offset)

    return offsets + [-1] * (len(node.value) - len(offsets))


# Escapes in double quotes that stand for the character after the backslash.
_ESCAPED_AS_ITSELF = frozenset({'"', "\\", "/", " ", "\t"})

# How long an escape for a character by its number is, the backslash too.
_NUMBERED_ESCAPES = {"x": 4, "u": 6, "U": 10}


def _written_at(
    character: str, text: str, at: int, end: int, style: str | None
) -> tuple[int, int] | None:
    """Return where a character of a value is written, and where the next one can be.

    None when it is not where it can be.
    """
    while at < end:
        written = text[at]
        if style == '"' and written == "\\":
            escaped = text[at + 1 : at + 2]
            if escaped in ("\n", "\r"):
                # A line break escaped: nothing of the value.
                at += 2
                continue
            if escaped in _ESCAPED_AS_ITSELF:
                return (at + 1, at + 2) if escaped == character else None
            return -1, at + _NUMBERED_ESCAPES.get(escaped, 2)

        if _same(character, written):
            return at, at + 1

        # Indentation, a folded line, the second quote of a doubled one.
        if written.isspace() or (style == "'" and written == "'"):
            at += 1
            continue
        return None
    return None


def _same(character: str, written: str) -> bool:
    """Return whether a character of a value can be the one written."""
    return character == written or (character.isspace() and written.isspace())


def _trimmed(text: str, start: int, end: int) -> tuple[int, int]:
    """Return a range of the text without the whitespace around it."""
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


async def async_check_text(
    hass: HomeAssistant, text: str, mode: Mode, context: Context
) -> list[Placed]:
    """Return what the template repairs would say about the text of an editor."""
    actions: list[tuple[str, int, int]] = []
    never_rendered: list[Placed] = []
    written_out: list[Placed] = []
    shadowed = context.variables
    if mode == "yaml":
        # Every pause in the typing reads it all again, and a long automation
        # takes a while. It only needs the text, so it can go off the event loop.
        found, config = await hass.async_add_executor_job(read_yaml, text)
        templates, actions = found.templates, found.actions
        # Read once: every round of typing is a new configuration, and
        # nobody hands this one in again.
        with read_once():
            # A dashboard hands a markdown card none of these: a card's own
            # `variables` are its own. A page not known gives them, as a
            # name taken for one finds nothing rather than something wrong.
            if context.kind != "dashboard" and isinstance(config, (dict, list)):
                shadowed |= names_given_while_running(config)
            if context.kind == "dashboard":
                templates = _markdown_in_yaml(found, config)
                # The actions a dashboard performs are the ones its repair
                # reads, not whatever sits under a key of that name.
                actions = []
                written_out = await _async_dashboard_references(hass, config, text)
            else:
                templates = _rendered_in_yaml(found, config)
                templates += _roles_in_yaml(templates, found.roles_config, text)
                never_rendered = _compared_as_text(config, text)
            if context.kind in _REFERENCE_PAGES:
                written_out = await _async_references(
                    hass, context.kind, found, config, text
                )
    else:
        templates = templates_in_jinja(text, context)

    if context.kind == "dashboard":
        shadowed |= _MARKDOWN_VARIABLES

    # This only reads them. What they look up is held against the home below.
    for number, template in enumerate(templates, 1):
        if number % _PER_TURN == 0:
            await asyncio.sleep(0)
        template.reading = read_template(template.template, shadowed)
        template.references = (
            whole_literal_lookups(template.reading)
            if context.kind == "dashboard"
            else template.reading
        )
        template.tokens = tokens_in_template(template.template) or []

    # What a template looks up can hang on where it is used; the rest is
    # the same text, read the same, wherever it is.
    each_use = _each_use(templates)
    placed = [
        *await _async_entities(hass, each_use),
        *_registry_lookups(hass, each_use),
        *await _async_attributes(hass, each_use),
        *await _async_states(hass, each_use),
        *_functions(hass, templates, shadowed),
        *_numbers(templates, shadowed),
        *_never_true(hass, templates),
        *never_rendered,
        *_actions(hass, actions),
        *written_out,
    ]
    return sorted(_said_once(placed), key=lambda one: (one.start, one.end, one.key))


def _unquoted(template: _Template, start: int, end: int) -> tuple[int, int]:
    """Return a literal's place without its quotes, so the value is marked."""
    if end - start >= 2 and template.template[start] in "'\"":  # noqa: PLR2004
        return start + 1, end - 1
    return start, end


def _finding_place(template: _Template, finding: Finding) -> tuple[int, int]:
    """Return where a value a template names is: the literal, or the names."""
    if finding.span is not None:
        start, end = finding.span.start, finding.span.end
        if not finding.span.folded:
            start, end = _unquoted(template, start, end)
        return template.place(start, end)

    # Spelled out after `states.`: the domain and the object ID.
    if finding.lookup == "states.":
        chain = _only_chain(template, finding.value)
        if chain is not None and chain.dotted >= 2:  # noqa: PLR2004
            tokens = template.tokens or []
            return template.place(
                tokens[chain.start + 2].start, tokens[chain.start + 4].end
            )
    return template.start, template.end


def _only_lookup(template: _Template) -> int | None:
    """Return the token of the one lookup of a state in a template, None if not one.

    Any `states` or `is_state`, of any entity, written any way. With more
    than one, the reader does not say which one it found: one can be where
    the template never gets, or written another way that finds the same,
    like `states('light.' 'kitchen')`. Then the whole template is marked:
    less precise, where a mark in the wrong place is wrong.
    """
    lookups = _index(template).lookups
    return lookups[0] if len(lookups) == 1 else None


def _only_chain(template: _Template, entity_id: str) -> _Chain | None:
    """Return the chain of an entity after `states`, when it is the one lookup."""
    if (at := _only_lookup(template)) is None:
        return None
    for chain in _index(template).chains.get(entity_id.lower(), []):
        if chain.start == at:
            return chain
    return None


def _value(tokens: list[Token], at: int) -> str | None:
    """Return the value of a token, or None past either end."""
    return tokens[at].value if 0 <= at < len(tokens) else None


def _named_entities(template: _Template) -> frozenset[str]:
    """Return the entities a template looks up by a name the configuration gives.

    Like `states(lamp)`, with `lamp: light.kitchen` under `variables`, the
    way the repair follows it. Not where it is written: that is the value
    of the variable, so the whole template is marked.
    """
    if not template.given:
        return frozenset()
    with_names = entity_ids_in_reading(
        template.references,
        written_is_reference=template.reference,
        given=template.given,
    )
    return with_names - entity_ids_in_reading(
        template.references, written_is_reference=template.reference
    )


def _written_entities(
    templates: list[_Template],
) -> dict[str, list[tuple[_Template, Finding | None]]]:
    """Return the entities templates write out where that is taken as one.

    Like under `entity_id`. Like the repair, only when each value is an
    item of what is written out, not part of a sentence. And those looked
    up by a name the configuration gives, without a finding of their own.
    """
    where: dict[str, list[tuple[_Template, Finding | None]]] = {}
    for template in templates:
        for entity_id in _named_entities(template):
            where.setdefault(entity_id, []).append((template, None))
        if not template.reference:
            continue

        for finding in template.references.written:
            written = TemplateReading(
                written=(finding,), output=template.references.output
            )
            for entity_id in entity_ids_in_reading(written, written_is_reference=True):
                where.setdefault(entity_id, []).append((template, finding))
    return where


async def _async_entities(
    hass: HomeAssistant, templates: list[_Template]
) -> list[Placed]:
    """Return the entities the templates look up that do not exist.

    Each finding read on its own by the view the repairs read all of them
    by, so the entity ID is the one the repair would name. And what is
    looked up as an entity that is no entity ID at all.
    """
    where = _written_entities(templates)

    placed: list[Placed] = []
    for template in templates:
        for finding in template.references.findings:
            alone = TemplateReading(findings=(finding,))
            for entity_id in entity_ids_in_reading(alone):
                where.setdefault(entity_id, []).append((template, finding))
            for value in not_entity_ids_in_reading(alone):
                start, end = _finding_place(template, finding)
                placed.append(
                    Placed(
                        start,
                        end,
                        "warning",
                        "not_entity_id",
                        "not_entity_id",
                        {"value": value},
                    )
                )

    unknown = async_filter_known_entity_ids(
        hass, where, async_get_all_entity_ids(hass, include_all_none=True)
    )
    if not unknown:
        return placed

    for described in await async_describe_unknown_entities(hass, sorted(unknown)):
        key = _unknown_entity_key(described)
        for template, finding in where[described["entity_id"]]:
            start, end = _place_of(template, finding)
            placed.append(
                Placed(start, end, "warning", "unknown_entity", key, described)
            )
    return placed


def _unknown_entity_key(described: Mapping[str, str]) -> str:
    """Return the string that says an entity does not exist, with what is known."""
    if "renamed_to" in described:
        return "unknown_entity_renamed_to"
    if "deleted_on" in described:
        return "unknown_entity_deleted"
    if "did_you_mean" in described:
        return "unknown_entity_renamed"
    return "unknown_entity"


# What the registry lookups are handed, by kind, and how the repairs find
# what has no area, floor or label (`references.extraction`).
_REGISTRY_LOOKUPS: Final[
    tuple[tuple[str, str, Callable[[HomeAssistant, set[str]], set[str]]], ...]
] = (
    ("areas", "unknown_area", async_template_areas_not_found),
    ("floors", "unknown_floor", async_template_floors_not_found),
    ("floors_or_areas", "unknown_floor", async_template_floors_or_areas_not_found),
    ("labels", "unknown_label", async_template_labels_not_found),
)


def _registry_lookups(hass: HomeAssistant, templates: list[_Template]) -> list[Placed]:
    """Return the areas, floors, labels and devices the templates find nothing for."""
    placed: list[Placed] = []
    for kind, label, not_found in _REGISTRY_LOOKUPS:
        where = _per_value(
            templates,
            lambda alone, given, kind=kind: registry_lookups_in_reading(
                alone, kind, given=given
            ),
        )
        for value in not_found(hass, set(where)):
            placed.extend(
                Placed(
                    *_place_of(template, finding),
                    "warning",
                    label,
                    label,
                    {"value": value},
                )
                for template, finding in where[value]
            )

    where = _per_value(
        templates,
        lambda alone, given: device_ids_in_reading(alone, "devices", given=given),
    )

    # `area_name` and `labels` take an area by its ID, before or after a
    # device: what an area has is that area.
    area_ids = async_get_all_area_ids(hass)
    for device_id, found in _per_value(
        templates,
        lambda alone, given: device_ids_in_reading(
            alone, "devices_or_areas", given=given
        ),
    ).items():
        if device_id not in area_ids:
            where.setdefault(device_id, []).extend(found)

    for device_id in async_filter_known_device_ids(hass, device_ids=set(where)):
        placed.extend(
            Placed(
                *_place_of(template, finding),
                "warning",
                "unknown_device",
                "unknown_device",
                {"value": device_id},
            )
            for template, finding in where[device_id]
        )
    return placed


type _View = Callable[
    [TemplateReading, Mapping[str, Iterable[Any]] | None], frozenset[str]
]


def _per_value(
    templates: list[_Template], view: _View
) -> dict[str, list[tuple[_Template, Finding | None]]]:
    """Return what a view of the readings finds, and in which finding.

    Also what a name the configuration gives is looked up as, the way the
    repairs read it: that has no finding of its own, the value is written
    where the variable is.
    """
    where: dict[str, list[tuple[_Template, Finding | None]]] = {}
    for template in templates:
        for finding in template.references.findings:
            for value in view(TemplateReading(findings=(finding,)), None):
                where.setdefault(value, []).append((template, finding))
        if template.given:
            names = TemplateReading(names=template.references.names)
            for value in view(names, template.given):
                where.setdefault(value, []).append((template, None))
    return where


def _place_of(template: _Template, finding: Finding | None) -> tuple[int, int]:
    """Return where a finding is, and the whole template for one without."""
    if finding is None:
        return template.start, template.end
    return _finding_place(template, finding)


def _pair_place(template: _Template, pair: Pair, last: str) -> tuple[int, int]:
    """Return where the attribute or state of a pair is written.

    Spelled out as a name, it is the last of
    `states.climate.hall.attributes.<name>`.
    """
    if pair.span is not None:
        start, end = pair.span.start, pair.span.end
        if not pair.span.folded:
            start, end = _unquoted(template, start, end)
        return template.place(start, end)

    if not pair.named and pair.entity.lookup == "states.":
        chain = _only_chain(template, pair.entity.value)
        if (
            chain is not None
            and chain.dotted >= 4  # noqa: PLR2004
            and chain.parts[2:4] == ("attributes", last)
        ):
            tokens = template.tokens or []
            return template.place(
                tokens[chain.start + 8].start, tokens[chain.start + 8].end
            )
    return template.start, template.end


async def _async_attributes(
    hass: HomeAssistant, templates: list[_Template]
) -> list[Placed]:
    """Return the attributes the templates read that their entity does not have."""
    where: dict[tuple[str, str | ProbedAttribute], list[tuple[_Template, Pair]]] = {}
    for template in templates:
        for pair in template.references.attributes:
            for named in attribute_pairs_in_reading(
                TemplateReading(attributes=(pair,)), given=template.given
            ):
                where.setdefault(named, []).append((template, pair))
    if not where:
        return []

    placed: list[Placed] = []
    for unknown in await async_unknown_attributes(hass, where):
        attribute = attribute_of(unknown.attribute)
        placeholders = {"entity_id": unknown.entity_id, "attribute": attribute}
        key = "unknown_attribute"
        if unknown.suggestion:
            placeholders["suggestion"] = unknown.suggestion
            key = "unknown_attribute_suggestion"
        placed.extend(
            Placed(
                *_pair_place(template, pair, attribute),
                "warning",
                "unknown_attribute",
                key,
                placeholders,
            )
            for template, pair in where[unknown.entity_id, unknown.attribute]
        )
    return placed


async def _async_states(
    hass: HomeAssistant, templates: list[_Template]
) -> list[Placed]:
    """Return the states the templates hold an entity to that it is never in."""
    where = _states_per_pair(templates)
    if not where:
        return []

    placed: list[Placed] = []
    for unknown in await async_unknown_states(hass, where):
        state = _state_text(unknown.state)
        placeholders = {"entity_id": unknown.entity_id, "state": state}
        key = "unknown_state"
        if unknown.suggestion:
            placeholders["suggestion"] = unknown.suggestion
            key = "unknown_state_suggestion"
        elif unknown.always_a_number:
            key = "unknown_state_always_a_number"
        placed.extend(
            Placed(
                *_pair_place(template, pair, state),
                "warning",
                "unknown_state",
                key,
                placeholders,
            )
            for template, pair in where[unknown.entity_id, unknown.state]
        )
    return placed


def _states_per_pair(
    templates: list[_Template],
) -> dict[tuple[str, str | ComparedState], list[tuple[_Template, Pair]]]:
    """Return each (entity ID, state) the templates name, and in which pair.

    The pairs of one comparison share the list of states it names, and
    naming them goes through all of that list. So the list is named once,
    by one reading of all its pairs, and each pair finds its own state in
    that. One pair at a time, a list of thousands is named thousands of
    times over, all before anything is awaited.
    """
    where: dict[tuple[str, str | ComparedState], list[tuple[_Template, Pair]]] = {}
    for template in templates:
        comparisons: dict[tuple[int, bool], list[Pair]] = {}
        for pair in template.references.states:
            comparisons.setdefault((id(pair.listed), pair.negative), []).append(pair)

        for pairs in comparisons.values():
            named = {
                (entity_id, _state_text(state)): (entity_id, state)
                for entity_id, state in state_pairs_in_reading(
                    TemplateReading(states=tuple(pairs)), given=template.given
                )
            }
            for pair in pairs:
                for entity_id in _entity_ids_of(pair, template.given):
                    where.setdefault(named[entity_id, pair.value], []).append(
                        (template, pair)
                    )
    return where


def _state_text(state: str | ComparedState) -> str:
    """Return the state a named state is about, as text."""
    return state.state if isinstance(state, ComparedState) else state


def _entity_ids_of(pair: Pair, given: Mapping[str, Iterable[Any]] | None) -> set[str]:
    """Return the entity IDs of a pair, the way the reader finds them.

    Asked with the pair holding the entity to only its own state, so no
    list is named for it.
    """
    alone = replace(pair, listed=(pair.value,), negative=False)
    return {
        entity_id
        for entity_id, _state in state_pairs_in_reading(
            TemplateReading(states=(alone,)), given=given
        )
    }


def _functions(
    hass: HomeAssistant, templates: list[_Template], shadowed: frozenset[str]
) -> list[Placed]:
    """Return the calls of functions Home Assistant does not have.

    What the template calls without giving it a value, as the reader says,
    less what Home Assistant's environment has and what the page hands the
    template. The call is marked when the name is written once, see
    `_only_call`. Otherwise the whole template is.
    """
    known = template_globals(hass) | shadowed
    placed: list[Placed] = []
    for template in templates:
        for name in sorted(set(template.reading.called) - known):
            call = _only_call(template, name)
            start, end = (
                template.place(call.start, call.end)
                if call is not None
                else (template.start, template.end)
            )
            placed.append(
                Placed(
                    start,
                    end,
                    "error",
                    "unknown_function",
                    "unknown_function",
                    {"name": name},
                )
            )
    return placed


def _only_call(template: _Template, name: str) -> Token | None:
    """Return the token that calls a name, when the name is written once.

    As itself, that is: a method, filter or test of that name is something
    else. Written more than once, the reader does not say which one it
    calls: one can be where the template never gets, a macro's own
    parameter, or a call written another way, like `(name)(1)`.
    """
    tokens = template.tokens or []
    written = [
        at for at in _index(template).names.get(name, []) if _is_bare(tokens, at)
    ]
    if len(written) != 1 or _value(tokens, written[0] + 1) != "(":
        return None
    return tokens[written[0]]


def _is_bare(tokens: list[Token], at: int) -> bool:
    """Return whether a name is used as itself: not a member, filter or test."""
    before = _value(tokens, at - 1)
    return before not in (".", "|", "is") and not (
        before == "not" and _value(tokens, at - 2) == "is"
    )


def _numbers(templates: list[_Template], shadowed: frozenset[str]) -> list[Placed]:
    """Return the states used as a number, or held equal to one, as they are."""
    placed: list[Placed] = []
    for template in templates:
        places = _number_places(
            template,
            [
                *template.reading.used_as_numbers,
                *template.reading.compared_with_numbers,
            ],
            shadowed,
        )
        placed.extend(
            Placed(
                *places[used],
                "error",
                "state_used_as_number",
                "state_used_as_number",
                {"comparison": str(used)},
            )
            for used in sorted(template.reading.used_as_numbers, key=str)
        )
        placed.extend(
            Placed(
                *places[compared],
                "warning",
                "state_compared_with_number",
                "state_compared_with_number",
                {"comparison": str(compared)},
            )
            for compared in sorted(template.reading.compared_with_numbers, key=str)
        )
    return placed


type _Numeric = StateAsNumber | StateComparedWithNumber


def _number_places(
    template: _Template, findings: list[_Numeric], shadowed: frozenset[str]
) -> dict[_Numeric, tuple[int, int]]:
    """Return where each state used as a number is written.

    The lookup of the state, the operator next to it on the side the reader
    says, and what it is held to. That place is read again on its own and
    kept only when the reader finds the same in it: the lookup held to text
    is not marked. Each place is read once. Only for an entity written out,
    once, the plain way, see `_lookup_of`. Anything else goes on the whole
    template.
    """
    tokens = template.tokens or []
    read: dict[tuple[int, int], frozenset[_Numeric]] = {}
    places: dict[_Numeric, tuple[int, int]] = {}
    for found in findings:
        places[found] = (template.start, template.end)
        if (lookup := _lookup_of(template, found)) is None:
            continue
        if (comparison := _comparison(tokens, found, *lookup)) is None:
            continue

        start, end = tokens[comparison[0]].start, tokens[comparison[1]].end
        if (start, end) not in read:
            read[start, end] = _read_alone(template.template[start:end], shadowed)
        if found in read[start, end]:
            places[found] = template.place(start, end)
    return places


# How each way of getting the state is written plainly, as the tokens it
# takes. A `None` stands for the entity, as a string.
_LOOKUP_TOKENS: Final[dict[StateLookup, tuple[str | None, ...]]] = {
    StateLookup.CALLED: ("states", "(", None, ")"),
    StateLookup.FILTERED: (None, "|", "states"),
    StateLookup.SUBSCRIPT: ("states", "[", None, "]", ".", "state"),
    StateLookup.IS_STATE: ("is_state", "(", None, ","),
    StateLookup.IS_STATE_TESTED: (None, "is", "is_state"),
}


def _lookup_of(template: _Template, found: _Numeric) -> tuple[int, int] | None:
    """Return the first and last token of the lookup of a state.

    Only for the one lookup of the template, see `_only_lookup`, written
    the plain way, like `states('sensor.x')`, with the entity written out.
    """
    if not found.literal or (at := _only_lookup(template)) is None:
        return None

    if found.lookup is StateLookup.MEMBER:
        # `states.sensor.x.state`
        chain = _only_chain(template, found.entity)
        if (
            chain is None
            or chain.dotted < 3  # noqa: PLR2004
            or chain.parts[2:3] != ("state",)
        ):
            return None
        return chain.start, chain.start + 6

    return _plain_lookup(template.tokens or [], at, found)


def _plain_lookup(
    tokens: list[Token], at: int, found: _Numeric
) -> tuple[int, int] | None:
    """Return the lookup around its name, when it is written the plain way."""
    pattern = _LOOKUP_TOKENS.get(found.lookup, ())
    if tokens[at].value not in pattern:
        return None

    start = at - pattern.index(tokens[at].value)
    end = start + len(pattern)
    if start < 0 or end > len(tokens):
        return None
    if not all(
        _is_entity(token, found.entity) if wanted is None else token.value == wanted
        for token, wanted in zip(tokens[start:end], pattern, strict=True)
    ):
        return None
    if pattern[0] is not None and not _is_bare(tokens, start):
        return None

    # `is_state('sensor.x', 20)` holds the state to what it is handed
    # itself: all of the call is the comparison.
    if found.lookup is StateLookup.IS_STATE:
        return start, _closing(tokens, start + 1)
    return start, end - 1


def _is_entity(token: Token, entity_id: str) -> bool:
    """Return whether a token is a string of an entity ID, in any case."""
    return token.kind == "string" and token.value[1:-1].lower() == entity_id.lower()


def _comparison(
    tokens: list[Token],
    found: StateAsNumber | StateComparedWithNumber,
    first: int,
    last: int,
) -> tuple[int, int] | None:
    """Return the first and last token of a lookup with what it is held to.

    The operator on the side the reader says, and the number, list or
    arguments on the other side of it. None when that is not written there.
    """
    # `not in` is two tokens.
    operator = found.operator.split()
    if operator and _number_first(found):
        if _values(tokens, first - len(operator), first) != operator:
            return None
        start = _operand_start(tokens, first - len(operator))
        if start is None or _value(tokens, start - 1) in _BINDS_BEFORE:
            return None
        return start, last

    end: int | None = last
    if operator:
        if _values(tokens, last + 1, last + 1 + len(operator)) != operator:
            return None
        end = _operand_end(tokens, last + len(operator))
    elif found.lookup is StateLookup.IS_STATE_TESTED:
        # `'sensor.x' is is_state(20)`: what it is held to comes after.
        end = _operand_end(tokens, last)

    # `== 5 | string` holds the state to text: the number is not all of it.
    if end is None or (end != last and _value(tokens, end + 1) in _BINDS_ON):
        return None
    return first, end


def _read_alone(expression: str, shadowed: frozenset[str]) -> frozenset[_Numeric]:
    """Return the states used as a number an expression holds, read on its own."""
    reading = read_template(f"{{{{ {expression} }}}}", shadowed)
    return frozenset((*reading.used_as_numbers, *reading.compared_with_numbers))


def _values(tokens: list[Token], start: int, end: int) -> list[str]:
    """Return the values of a run of tokens, empty when it runs past either end."""
    if start < 0 or end > len(tokens):
        return []
    return [token.value for token in tokens[start:end]]


# What a number, `true` or `false` written out is, as one token.
_OPERAND_KINDS = frozenset({"integer", "float", "name"})

# What, right next to a number, makes it part of something more: a filter,
# a member, a call, an index, or arithmetic, which goes before comparing.
_BINDS_ON = frozenset({"|", ".", "(", "[", "+", "-", "*", "/", "//", "%", "**", "~"})
# The same, in front of it. A bracket there only opens what it is in.
_BINDS_BEFORE = _BINDS_ON - {"(", "["}


def _operand_start(tokens: list[Token], operator: int) -> int | None:
    """Return where the number before an operator starts, or None."""
    before = operator - 1
    if before < 0 or tokens[before].kind not in _OPERAND_KINDS:
        return None
    if _value(tokens, before - 1) != "-":
        return before

    # A minus after a value takes it away from that value: `x - 5`.
    ahead = before - 2
    if ahead >= 0 and (
        tokens[ahead].kind in _OPERAND_KINDS or tokens[ahead].value in (")", "]", "}")
    ):
        return None
    return before - 1


def _operand_end(tokens: list[Token], operator: int) -> int | None:
    """Return where what comes after an operator ends, or None.

    A number, or a list or arguments in brackets, like `in [1, 2]`.
    """
    after = operator + 1
    if _value(tokens, after) in ("(", "["):
        return _closing(tokens, after)
    if _value(tokens, after) == "-":
        after += 1
    if after < len(tokens) and tokens[after].kind in _OPERAND_KINDS:
        return after
    return None


def _number_first(found: StateAsNumber | StateComparedWithNumber) -> bool:
    """Return whether the number is written before the state."""
    if isinstance(found, StateAsNumber):
        return found.number_first
    return found.value_first


def _closing(tokens: list[Token], opening: int) -> int:
    """Return the token that closes a bracket, or the last one there is."""
    depth = 0
    for at in range(opening, len(tokens)):
        if tokens[at].value in "([{":
            depth += 1
        elif tokens[at].value in ")]}":
            depth -= 1
            if depth == 0:
                return at
    return len(tokens) - 1


def _never_true(hass: HomeAssistant, templates: list[_Template]) -> list[Placed]:
    """Return the templates that can never pass where they have to.

    Only where it is known that they have to: see `Context.role`, and the
    YAML around them. A trigger is said apart: one that always renders true
    never fires either, as it never changes into true. Said once per kind,
    for YAML that is a template in more than one place.
    """
    placed: list[Placed] = []
    for template in templates:
        keys = {
            "never_fires" if role is TemplateRole.TRIGGER else "never_true"
            for role in template.roles
            if never_passes(hass, role, template.template)
        }
        placed.extend(
            Placed(template.start, template.end, "warning", "never_true", key)
            for key in sorted(keys)
        )
    return placed


def _actions(hass: HomeAssistant, actions: list[tuple[str, int, int]]) -> list[Placed]:
    """Return the actions the YAML names that Home Assistant does not have."""
    if not actions:
        return []
    unknown = async_filter_known_services(
        hass, services={action for action, _start, _end in actions}
    )
    return [
        Placed(
            start,
            end,
            "warning",
            "unknown_action",
            "unknown_action",
            {"action": action},
        )
        for action, start, end in actions
        if action.lower() in unknown
    ]


# What the repairs say of something other than an entity, by what they call
# it: the kind of finding, and the string that says it. Written out, an
# area, floor or label is an ID: only a template looks one up by its name.
_UNKNOWN_IDS: Final = {
    "areas": ("unknown_area", "unknown_area_id"),
    "devices": ("unknown_device", "unknown_device"),
    "floors": ("unknown_floor", "unknown_floor_id"),
    "labels": ("unknown_label", "unknown_label_id"),
}


async def _async_references(
    hass: HomeAssistant, kind: str, found: _InYaml, config: Any, text: str
) -> list[Placed]:
    """Return the references written out in YAML that lead nowhere.

    The repairs of the automation or script decide, asked about the draft,
    or about the automation or script the part in the editor goes into.
    Here only where each one is written is found: the values under the keys
    they read, outside of data, and not in what is switched off. A value
    the repairs say nothing about is never marked. One they only read
    somewhere else, like in action data, is missed rather than marked in a
    place that might not be one.

    What is no entity ID at all, written out where one goes, Home Assistant
    refuses itself when it loads the draft: the repairs only say that of
    action data and templates, so it is not marked here.
    """
    references = [*found.references, *_compared_references(config)]
    if not references or (draft := _draft_of(kind, config)) is None:
        return []

    if not (unknown := await _async_unknown_in_draft(hass, kind, draft)):
        return []

    placed: list[Placed] = []
    entities: dict[str, list[tuple[int, int]]] = {}
    # An alias is the node it points at: written once, marked once for each
    # kind of reference it is used as, like an area and a label.
    for label, node in {
        (label, id(node)): (label, node) for label, node in references
    }.values():
        if label == "entities":
            for entity_id, place in _entity_items(node, text):
                if entity_id in unknown.get("entities", ()):
                    entities.setdefault(entity_id, []).append(place)
        elif node.value in unknown.get(label, ()):
            placed.append(_unknown_id(node, text, label))

    for described in await async_describe_unknown_entities(hass, sorted(entities)):
        placed.extend(
            Placed(
                start,
                end,
                "warning",
                "unknown_entity",
                _unknown_entity_key(described),
                described,
            )
            for start, end in entities[described["entity_id"]]
        )
    return placed


async def _async_unknown_in_draft(
    hass: HomeAssistant, kind: str, draft: dict[str, Any]
) -> dict[str, list[str]]:
    """Return what the reference repairs find unknown in a draft, by label.

    A draft being typed can hold any shape, and the repairs read saved
    configuration that Home Assistant took. One a reader still trips over
    gets nothing said of its references, and its templates checked all
    the same.
    """
    try:
        return await async_unknown_references(hass, kind, draft)
    except (AttributeError, KeyError, TypeError, ValueError) as err:
        LOGGER.debug("Spook could not check the references of a draft: %s", err)
        return {}


def _compared_references(config: Any) -> list[tuple[str, yaml.ScalarNode]]:
    """Return the entities named by what a part is, not by the key they are under.

    The entity of a threshold, like `options.threshold.value.entity` of a
    brightness trigger, the input helper a state condition compares with,
    and the scene a `scene` step turns on. Taken from the YAML as a
    configuration, by the repairs' own readers of each, or Home Assistant's
    own idea of a step. Not in what is switched off, the part in the editor
    itself included, and not in data, like the repairs read them.
    """
    found: list[tuple[str, yaml.ScalarNode]] = []
    _collect_compared(config, found)
    return found


def _collect_compared(config: Any, found: list[tuple[str, yaml.ScalarNode]]) -> None:
    """Collect what a part of a configuration names by what it is."""
    if isinstance(config, list):
        for item in config:
            _collect_compared(item, found)
        return
    # Switched off, a step, trigger or condition never runs: nothing in it
    # is judged, the same rule `without_disabled_steps` leaves one out by.
    if not isinstance(config, dict) or is_switched_off(config):
        return

    named = [*numeric_threshold_values(config), *state_condition_values(config)]
    # Only a step that turns a scene on: Home Assistant lists that scene as
    # an entity the script references.
    if (
        CONF_SCENE in config
        and cv.determine_script_action(config) == cv.SCRIPT_ACTION_ACTIVATE_SCENE
    ):
        named.append(config[CONF_SCENE])
    found.extend(
        ("entities", value.node) for value in named if isinstance(value, _Written)
    )

    for key, value in config.items():
        if key not in _DATA_KEYS:
            _collect_compared(value, found)


def _unknown_id(node: yaml.ScalarNode, text: str, label: str) -> Placed:
    """Return the finding for an area, device, floor or label that leads nowhere."""
    kind, key = _UNKNOWN_IDS[label]
    return Placed(
        *_template_in_yaml(node, text).place(0, len(node.value)),
        "warning",
        kind,
        key,
        {"value": node.value},
    )


def _entity_items(
    node: yaml.ScalarNode, text: str
) -> list[tuple[str, tuple[int, int]]]:
    """Return each entity a value written out names, and where it is.

    Home Assistant takes text with commas as a list of entities, and an
    entity ID in any case: each item on its own, in lower case. Each place
    is found back like a part of a template, on the whole value when it
    cannot be found back exactly. Where each character sits is worked out
    once for the value, not once for every item.
    """
    written = _template_in_yaml(node, text)
    return [
        (node.value[start:end].lower(), written.place(start, end))
        for start, end in _items(node.value)
    ]


# The keys of a whole automation that hold its parts. With a list or a
# mapping under one, the editor holds all of it. With text, it holds one
# part, like a step that says `action: light.turn_on`.
_AUTOMATION_PARTS = (
    "action",
    "actions",
    "condition",
    "conditions",
    "trigger",
    "triggers",
)


def _draft_of(kind: str, config: Any) -> dict[str, Any] | None:
    """Return the automation or script the YAML is, or the one its part goes into.

    The editor holds all of it, or one trigger, condition or step, or a
    list of those. A part is judged in an automation or script of its own,
    the way it is once saved in one. None for one made from a blueprint:
    its inputs are values, and what they go into is the blueprint's.
    """
    if isinstance(config, list):
        return _draft_around(kind, config)
    if not isinstance(config, dict) or "use_blueprint" in config:
        return None

    if kind == "script" and "sequence" in config:
        return config
    if kind == "automation" and any(
        isinstance(config.get(key), (dict, list)) for key in _AUTOMATION_PARTS
    ):
        return config
    return _draft_around(kind, [config])


def _draft_around(kind: str, parts: list[Any]) -> dict[str, Any]:
    """Return an automation or script of its own around triggers, conditions or steps.

    Each part is told apart by what it says it is: `triggers` is a group of
    them, written in a list of triggers. A condition is a step in a
    script, and a script waits for a trigger in one.
    """
    triggers: list[dict[str, Any]] = []
    conditions: list[dict[str, Any]] = []
    steps: list[dict[str, Any]] = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        if part.keys() & {"trigger", "triggers", "platform"}:
            triggers.append(part)
        elif kind == "automation" and "condition" in part:
            conditions.append(part)
        else:
            steps.append(part)

    if kind == "script":
        if triggers:
            steps.append({"wait_for_trigger": triggers})
        return {"sequence": steps}
    return {"triggers": triggers, "conditions": conditions, "actions": steps}


# An item of text with commas: anything but a comma.
_ITEM = re.compile(r"[^,]+")


def _items(value: str) -> list[tuple[int, int]]:
    """Return where each item of text with commas is, the way Home Assistant splits it.

    Without the spaces around it, and none that is only spaces. Text
    without a comma is one item.
    """
    return [
        _trimmed(value, match.start(), match.end())
        for match in _ITEM.finditer(value)
        if match.group().strip()
    ]


# The walks of the dashboard repairs that read references written out, by
# what the repairs call what they read, and whether the repair reads the
# strategy of a whole dashboard too. The action repair reads only its views.
_DASHBOARD_WALKS: Final[tuple[tuple[str, Callable[[Any], set[str]], bool], ...]] = (
    ("entities", extract_entities_from_dashboard_node, True),
    ("areas", extract_areas_from_dashboard_node, True),
    ("devices", extract_devices_from_dashboard_node, True),
    ("floors", extract_targeted_floors_from_dashboard_node, True),
    ("labels", extract_targeted_labels_from_dashboard_node, True),
    ("services", extract_actions_from_dashboard_node, False),
)


def _dashboard_parts(config: Any, *, with_strategy: bool) -> list[Any]:
    """Return the parts of the YAML the dashboard repairs walk, one by one.

    Of a whole dashboard its views, and the strategy that makes them, like
    the repairs: a card kept at the root for another card to fill in is
    only drawn where a view uses it, and read there. A view or a card is a
    part of a view, and read whole. See `parts_read`.
    """
    if with_strategy or not is_whole_dashboard(config):
        return parts_read(config)

    views = config.get("views")
    return list(views) if isinstance(views, list) else []


def _read_on_dashboard(config: Any) -> dict[str, dict[str, list[str]]]:
    """Return what the walks of the dashboard repairs take from YAML, and from where.

    By what the repairs call it, each reference with the strings of the
    YAML it was taken from. Walked by the repairs' own walks, so a key a
    custom card has of its own, or what a `filter` picks by, is only read
    where the repairs read it.
    """
    read: dict[str, dict[str, list[str]]] = {}
    for label, walk, with_strategy in _DASHBOARD_WALKS:
        with noting_where_read() as where:
            for part in _dashboard_parts(config, with_strategy=with_strategy):
                walk(part)
        read[label] = where

    # This one the repair reads off all of it, and tells a dashboard, a view
    # and a card apart itself.
    with noting_where_read() as where:
        extract_not_entity_ids_from_dashboard_node(config)
    read["not_entity_ids"] = where

    # The devices the browser looks up itself, in the parts the device
    # repair reads: like the rest, not in a card kept at the root.

    with noting_where_read() as where:
        for part in _dashboard_parts(config, with_strategy=True):
            extract_devices_the_browser_looks_up(part)
    read["devices_the_browser_looks_up"] = where

    return read


async def _async_dashboard_references(
    hass: HomeAssistant, config: Any, text: str
) -> list[Placed]:
    """Return the references written out on a dashboard that lead nowhere.

    The YAML is a whole dashboard, a view or a card. What leads nowhere is
    judged the way the dashboard repairs judge it; here only where each one
    is written is found, by the repairs' own walks. A value they do not
    read, like a key a custom card has of its own, is never marked.
    """
    if not isinstance(config, (dict, list)):
        return []

    try:
        read = _read_on_dashboard(config)
        unknown = async_unknown_written_on_dashboard(hass, config, read)
    except (AttributeError, KeyError, TypeError, ValueError) as err:
        LOGGER.debug("Spook could not check the references of a dashboard: %s", err)
        return []

    places = _PlacesRead(text)
    placed: list[Placed] = []

    entities = {
        entity_id: places.of(entity_id, read["entities"].get(entity_id, ()))
        for entity_id in unknown["entities"]
    }
    for described in await async_describe_unknown_entities(hass, sorted(entities)):
        placed.extend(
            Placed(
                start,
                end,
                "warning",
                "unknown_entity",
                _unknown_entity_key(described),
                described,
            )
            for start, end in entities[described["entity_id"]]
        )

    # What a core card's entity field holds that is no entity ID: what the
    # walk finds is what the repair reports.
    for value, written in read["not_entity_ids"].items():
        placed.extend(
            Placed(
                start,
                end,
                "warning",
                "not_entity_id",
                "not_entity_id",
                {"value": value},
            )
            for start, end in places.of(value, written)
        )

    for label in ("areas", "floors", "labels"):
        for value in unknown[label]:
            placed.extend(
                _unknown_ids(places.of(value, read[label].get(value, ())), label, value)
            )

    # The ID a split device had still works in an action, so there it is
    # only marked when no device has it at all. Where the browser looks a
    # device up itself, it finds nothing either way.
    unknown_anywhere = async_filter_known_device_ids(
        hass, device_ids=unknown["devices"]
    )
    for device_id in unknown["devices"]:
        written = list(read["devices_the_browser_looks_up"].get(device_id, ()))
        if device_id in unknown_anywhere:
            written += read["devices"].get(device_id, ())
        placed.extend(_unknown_ids(places.of(device_id, written), "devices", device_id))

    placed.extend(
        Placed(
            start,
            end,
            "warning",
            "unknown_action",
            "unknown_action",
            {"action": action},
        )
        for action, written in read["services"].items()
        if action.lower() in unknown["services"]
        for start, end in places.of(action, written)
    )
    return placed


def _unknown_ids(places: list[tuple[int, int]], label: str, value: str) -> list[Placed]:
    """Return the findings for an area, device, floor or label that leads nowhere."""
    kind, key = _UNKNOWN_IDS[label]
    return [
        Placed(start, end, "warning", kind, key, {"value": value})
        for start, end in places
    ]


@dataclass(slots=True)
class _PlacesRead:
    """Where in the editor the walks of the repairs read each reference.

    Each value of the YAML is mapped into the text once, however many
    references it holds.
    """

    text: str
    mapped: dict[int, _Template] = field(default_factory=dict)
    # Where each item of a value with commas is, by its text. Split once per
    # value: a long list of unknown entities is looked up, not scanned again
    # for each of them.
    items: dict[int, dict[str, list[tuple[int, int]]]] = field(default_factory=dict)

    def of(self, reference: str, written: Iterable[str]) -> list[tuple[int, int]]:
        """Return each place a reference is written, of the strings it was read from.

        A string of the YAML that holds more than the reference, like text
        with commas, has it marked as the item it is, or as a whole when it
        is not found back as one. A string the walk made itself is in no
        place of the text, and is not marked.
        """
        places: set[tuple[int, int]] = set()
        # A walk notes a value once for each time the reference is in it,
        # like the same entity twice in one list with commas: each value of
        # the YAML is looked at once.
        nodes = {
            id(value.node): value for value in written if isinstance(value, _Written)
        }
        for value in nodes.values():
            node = value.node
            if (template := self.mapped.get(id(node))) is None:
                template = self.mapped[id(node)] = _template_in_yaml(node, self.text)

            if node.value == reference:
                places.add(template.place(0, len(reference)))
                continue

            if (items := self.items.get(id(node))) is None:
                items = self.items[id(node)] = {}
                for start, end in _items(node.value):
                    items.setdefault(node.value[start:end], []).append((start, end))

            found = [
                template.place(start, end) for start, end in items.get(reference, ())
            ]
            places.update(found or [(template.start, template.end)])

        return sorted(places)

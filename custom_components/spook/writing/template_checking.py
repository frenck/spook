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

Left out for now, on purpose: unknown variables and limited functions.
Both depend on what renders the template and on the draft around it, like
the variables of the automation being edited. Spook judges the draft, never
the saved configuration, so those wait for the editor to say more about
where it is: see `Context`.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
import re
from typing import TYPE_CHECKING, Any, Final, Literal

import yaml

from ..base.configuration_cache import read_once
from ..dashboards.extraction import (
    _MARKDOWN_CARD,
    _MARKDOWN_CONTENT,
    _MARKDOWN_VARIABLES,
    cards_of_type,
)
from ..references.attribute_checking import async_unknown_attributes
from ..references.entity_filtering import (
    async_filter_known_device_ids,
    async_filter_known_entity_ids,
    async_filter_known_services,
    async_get_all_entity_ids,
    async_template_areas_not_found,
    async_template_floors_not_found,
    async_template_floors_or_areas_not_found,
    async_template_labels_not_found,
)
from ..references.extraction import VALUE_KEYS, without_never_rendered
from ..references.state_checking import async_unknown_states
from ..templates.never_true import (
    TemplateRole,
    never_passes,
    templates_that_have_to_pass,
)
from ..templates.reading import (
    ComparedState,
    Finding,
    Pair,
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
    whole_literal_lookups,
)
from ..templates.rendered_in_full import names_given_while_running
from ..templates.unknown_functions import template_globals
from .draft_checking import async_describe_unknown_entities

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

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
class _Index:
    """Where things are among the tokens of a template, found in one go.

    So placing a thousand findings looks a thousand things up, rather than
    going through every token a thousand times.
    """

    # Where each `states.<domain>.<object ID>` starts, by the entity ID in
    # lower case. Not one that is a member of something else.
    chains: dict[str, list[int]]
    # Where each string is, by its text in lower case, without its quotes.
    strings: dict[str, list[int]]
    # Where each name is, as written.
    names: dict[str, list[int]]


def _index(template: _Template) -> _Index:
    """Return the index of the tokens of a template, made once."""
    if template.index is not None:
        return template.index

    tokens = template.tokens or []
    chains: dict[str, list[int]] = {}
    strings: dict[str, list[int]] = {}
    names: dict[str, list[int]] = {}
    for at, token in enumerate(tokens):
        if token.kind == "string":
            strings.setdefault(token.value[1:-1].lower(), []).append(at)
            continue
        if token.kind != "name":
            continue

        names.setdefault(token.value, []).append(at)
        if (
            token.value == "states"
            and _value(tokens, at - 1) != "."
            and _value(tokens, at + 1) == "."
            and _value(tokens, at + 3) == "."
            and at + 4 < len(tokens)
        ):
            entity_id = f"{tokens[at + 2].value}.{tokens[at + 4].value}".lower()
            chains.setdefault(entity_id, []).append(at)

    template.index = _Index(chains, strings, names)
    return template.index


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

# The keys that name an action, in automations, scripts and cards. Only a
# value shaped like `domain.name` is one: a card also says `action: navigate`.
# Not in what an action or an event is handed, or a variable: that is a
# value of whatever gets it, and nothing is run by it.
_ACTION_KEYS = frozenset({"action", "service", "perform_action"})
_ACTION = re.compile(r"\A[a-z0-9_]+\.[a-z0-9_]+\Z", re.IGNORECASE)


# Past this many nodes, with every alias written out in full, YAML is not
# read. A few anchors that each point at the one before make a short text
# that is billions of nodes for whatever goes through it as a configuration.
# Text of the longest the editor sends, written out, stays well below this.
_MOST_NODES = 200_000


class _TooLargeError(Exception):
    """YAML that holds more than can be gone through, or itself."""


def _too_large(root: yaml.Node) -> bool:
    """Return whether YAML is too large to go through, every alias written out.

    Or holds itself: an alias inside what it points at. Each node is
    counted once, with what it holds, so this itself stays as small as the
    text.
    """
    sizes: dict[int, int] = {}
    counting: set[int] = set()

    def size(node: yaml.Node) -> int:
        if (known := sizes.get(id(node))) is not None:
            return known
        if id(node) in counting:
            raise _TooLargeError

        counting.add(id(node))
        children: list[yaml.Node] = []
        if isinstance(node, yaml.SequenceNode):
            children = node.value
        elif isinstance(node, yaml.MappingNode):
            children = [part for pair in node.value for part in pair]

        total = 1
        for child in children:
            total += size(child)
            if total > _MOST_NODES:
                raise _TooLargeError

        counting.discard(id(node))
        sizes[id(node)] = total
        return total

    try:
        size(root)
    except _TooLargeError, RecursionError:
        return True
    return False


@dataclass(slots=True)
class _InYaml:
    """What a walk of the YAML finds."""

    templates: list[_Template] = field(default_factory=list)
    # The keys written as a template, if any of them is rendered.
    keys: list[_Template] = field(default_factory=list)
    actions: list[tuple[str, int, int]] = field(default_factory=list)
    # Each node, and whether it was gone through in a payload. An alias can
    # be data in one place and a step in another: as a step, its actions
    # count.
    seen: set[tuple[int, bool]] = field(default_factory=set)
    # The nodes already taken as a template, wherever they are used.
    templated: set[int] = field(default_factory=set)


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
        if (node := loader.get_single_node()) is None or _too_large(node):
            return found, None
        _walk(node, text, found, in_payload=False)
        # After the walk: constructing merges `<<` keys into the nodes.
        return found, loader.construct_document(node)
    finally:
        loader.dispose()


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
        if _is_template_node(node) and id(node) not in found.templated:
            found.templated.add(id(node))
            found.templates.append(_template_in_yaml(node, text))
        return

    if isinstance(node, yaml.SequenceNode):
        for item in node.value:
            _walk(item, text, found, in_payload=in_payload)
        return

    if not isinstance(node, yaml.MappingNode):
        return

    for key, value in node.value:
        name = key.value if isinstance(key, yaml.ScalarNode) else None
        # A key can be a template too: Home Assistant renders those of data.
        # Which ones it renders, the reading of the configuration says.
        if _is_template_node(key) and id(key) not in found.templated:
            found.templated.add(id(key))
            found.keys.append(_template_in_yaml(key, text))
        if (
            not in_payload
            and name in _ACTION_KEYS
            and isinstance(value, yaml.ScalarNode)
            and value.tag == _STRING_TAG
            and _ACTION.match(value.value)
        ):
            found.actions.append(
                (value.value, value.start_mark.index, value.end_mark.index)
            )
        _walk(value, text, found, in_payload=in_payload or name in VALUE_KEYS)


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
    nodes: dict[int, yaml.ScalarNode] = {}
    for role, template in templates_that_have_to_pass(config):
        if isinstance(template, _Written):
            nodes[id(template.node)] = template.node
            held = roles.setdefault(id(template.node), [])
            if role not in held:
                held.append(role)

    for template in templates:
        template.roles = tuple(roles.pop(id(template.node), ()))

    plain: list[_Template] = []
    for node_id, left in roles.items():
        template = _template_in_yaml(nodes[node_id], text)
        template.roles = tuple(left)
        plain.append(template)
    return plain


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
    rendered: dict[int, bool] = {}
    for template, reference in templates_in_configuration(
        without_never_rendered(config)
    ):
        if isinstance(template, _Written):
            rendered[id(template.node)] = rendered.get(id(template.node), False) or (
                reference
            )

    kept: list[_Template] = []
    for template in [*found.templates, *found.keys]:
        if (reference := rendered.get(id(template.node))) is not None:
            template.reference = reference
            kept.append(template)
    return kept


def _template_in_yaml(node: yaml.ScalarNode, text: str) -> _Template:
    """Return a template YAML holds, with where each of its characters is."""
    start, end = _trimmed(text, _value_start(node, text), node.end_mark.index)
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
    shadowed = context.variables
    if mode == "yaml":
        found, config = read_yaml(text)
        templates, actions = found.templates, found.actions
        # Read once: every round of typing is a new configuration, and
        # nobody hands this one in again.
        with read_once():
            if isinstance(config, (dict, list)):
                shadowed |= names_given_while_running(config)
            if context.kind == "dashboard":
                templates = _markdown_in_yaml(found, config)
            else:
                templates = _rendered_in_yaml(found, config)
                templates += _roles_in_yaml(templates, config, text)
    else:
        templates = templates_in_jinja(text, context)

    if context.kind == "dashboard":
        shadowed |= _MARKDOWN_VARIABLES

    for template in templates:
        template.reading = read_template(template.template, shadowed)
        template.references = (
            whole_literal_lookups(template.reading)
            if context.kind == "dashboard"
            else template.reading
        )
        template.tokens = tokens_in_template(template.template) or []

    placed = [
        *await _async_entities(hass, templates),
        *_registry_lookups(hass, templates),
        *await _async_attributes(hass, templates),
        *await _async_states(hass, templates),
        *_functions(hass, templates, shadowed),
        *_numbers(templates, shadowed),
        *_never_true(hass, templates),
        *_actions(hass, actions),
    ]
    return sorted(placed, key=lambda one: (one.start, one.end, one.key))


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

    # Spelled out after `states.`: the domain and the object ID. Only when
    # it is written once: the reader does not say which one it found, and
    # one can be where the template never gets.
    if finding.lookup == "states.":
        domain, _, object_id = finding.value.partition(".")
        tokens = template.tokens or []
        if (at := _only_chain(template, ["states", domain, object_id])) is not None:
            return template.place(tokens[at + 2].start, tokens[at + 4].end)
    return template.start, template.end


def _only_chain(template: _Template, names: list[str]) -> int | None:
    """Return where the one run of names joined by dots starts, None if not one."""
    starts = _chain_starts(template, names)
    return starts[0] if len(starts) == 1 else None


def _chain_starts(template: _Template, names: list[str]) -> list[int]:
    """Return where each run of names joined by dots starts, like `states.light.kitchen`.

    The entity in any case, the way the state machine looks it up. What
    comes after it, like `attributes` and the attribute, as written. Not
    one that is a member of something else.
    """
    tokens = template.tokens or []
    entity_id = f"{names[1]}.{names[2]}".lower()
    after = [part for name in names[3:] for part in (".", name)]

    # `states`, then the domain and the object ID, each after a dot.
    entity_end = 5
    return [
        at
        for at in _index(template).chains.get(entity_id, [])
        if _values(tokens, at + entity_end, at + entity_end + len(after)) == after
    ]


def _value(tokens: list[Token], at: int) -> str | None:
    """Return the value of a token, or None past either end."""
    return tokens[at].value if 0 <= at < len(tokens) else None


def _written_entities(
    templates: list[_Template],
) -> dict[str, list[tuple[_Template, Finding]]]:
    """Return the entities templates write out where that is taken as one.

    Like under `entity_id`. Like the repair, only when each value is an
    item of what is written out, not part of a sentence.
    """
    where: dict[str, list[tuple[_Template, Finding]]] = {}
    for template in templates:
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
        key = "unknown_entity"
        if "deleted_on" in described:
            key = "unknown_entity_deleted"
        elif "did_you_mean" in described:
            key = "unknown_entity_renamed"
        for template, finding in where[described["entity_id"]]:
            start, end = _finding_place(template, finding)
            placed.append(
                Placed(start, end, "warning", "unknown_entity", key, described)
            )
    return placed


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
            templates, lambda alone, kind=kind: registry_lookups_in_reading(alone, kind)
        )
        for value in not_found(hass, set(where)):
            placed.extend(
                Placed(
                    *_finding_place(template, finding),
                    "warning",
                    label,
                    label,
                    {"value": value},
                )
                for template, finding in where[value]
            )

    where = _per_value(templates, device_ids_in_reading)
    for device_id in async_filter_known_device_ids(hass, device_ids=set(where)):
        placed.extend(
            Placed(
                *_finding_place(template, finding),
                "warning",
                "unknown_device",
                "unknown_device",
                {"value": device_id},
            )
            for template, finding in where[device_id]
        )
    return placed


def _per_value(
    templates: list[_Template], view: Callable[[TemplateReading], frozenset[str]]
) -> dict[str, list[tuple[_Template, Finding]]]:
    """Return what a view of the readings finds, and in which finding."""
    where: dict[str, list[tuple[_Template, Finding]]] = {}
    for template in templates:
        for finding in template.references.findings:
            for value in view(TemplateReading(findings=(finding,))):
                where.setdefault(value, []).append((template, finding))
    return where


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
        domain, _, object_id = pair.entity.value.partition(".")
        tokens = template.tokens or []
        names = ["states", domain, object_id, "attributes", last]
        if (at := _only_chain(template, names)) is not None:
            return template.place(tokens[at + 8].start, tokens[at + 8].end)
    return template.start, template.end


async def _async_attributes(
    hass: HomeAssistant, templates: list[_Template]
) -> list[Placed]:
    """Return the attributes the templates read that their entity does not have."""
    where: dict[tuple[str, str], list[tuple[_Template, Pair]]] = {}
    for template in templates:
        for pair in template.references.attributes:
            for named in attribute_pairs_in_reading(
                TemplateReading(attributes=(pair,))
            ):
                where.setdefault(named, []).append((template, pair))
    if not where:
        return []

    placed: list[Placed] = []
    for unknown in await async_unknown_attributes(hass, where):
        placeholders = {"entity_id": unknown.entity_id, "attribute": unknown.attribute}
        key = "unknown_attribute"
        if unknown.suggestion:
            placeholders["suggestion"] = unknown.suggestion
            key = "unknown_attribute_suggestion"
        placed.extend(
            Placed(
                *_pair_place(template, pair, unknown.attribute),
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
                    TemplateReading(states=tuple(pairs))
                )
            }
            for pair in pairs:
                for entity_id in _entity_ids_of(pair):
                    where.setdefault(named[entity_id, pair.value], []).append(
                        (template, pair)
                    )
    return where


def _state_text(state: str | ComparedState) -> str:
    """Return the state a named state is about, as text."""
    return state.state if isinstance(state, ComparedState) else state


def _entity_ids_of(pair: Pair) -> set[str]:
    """Return the entity IDs of a pair, the way the reader finds them.

    Asked with the pair holding the entity to only its own state, so no
    list is named for it.
    """
    alone = replace(pair, listed=(pair.value,), negative=False)
    return {
        entity_id
        for entity_id, _state in state_pairs_in_reading(
            TemplateReading(states=(alone,))
        )
    }


def _functions(
    hass: HomeAssistant, templates: list[_Template], shadowed: frozenset[str]
) -> list[Placed]:
    """Return the calls of functions Home Assistant does not have.

    What the template calls without giving it a value, as the reader says,
    less what Home Assistant's environment has and what the page hands the
    template. The call is marked when it is written once. The reader does
    not say which of several it found: one can be where the template never
    gets, or a macro's own parameter. Then the whole template is marked.
    """
    known = template_globals(hass) | shadowed
    placed: list[Placed] = []
    for template in templates:
        for name in sorted(set(template.reading.called) - known):
            calls = list(_calls_of(template, name))
            start, end = (
                template.place(calls[0].start, calls[0].end)
                if len(calls) == 1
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


def _calls_of(template: _Template, name: str) -> Iterable[Token]:
    """Yield each token that calls a bare name: not a method, filter or test."""
    tokens = template.tokens or []
    for at in _index(template).names.get(name, []):
        token = tokens[at]
        if _value(tokens, at + 1) != "(":
            continue
        before = _value(tokens, at - 1)
        if before in (".", "|", "is") or (
            before == "not" and _value(tokens, at - 2) == "is"
        ):
            continue
        yield token


# How each way of getting the state is written, as the tokens it takes. A
# `None` stands for the entity, as a string.
_LOOKUP_TOKENS: Final[dict[StateLookup, tuple[str | None, ...]]] = {
    StateLookup.CALLED: ("states", "(", None, ")"),
    StateLookup.FILTERED: (None, "|", "states"),
    StateLookup.SUBSCRIPT: ("states", "[", None, "]", ".", "state"),
    StateLookup.IS_STATE: ("is_state", "(", None, ","),
    StateLookup.IS_STATE_TESTED: (None, "is", "is_state"),
}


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
        for used in sorted(template.reading.used_as_numbers, key=str):
            placed.extend(
                Placed(
                    start,
                    end,
                    "error",
                    "state_used_as_number",
                    "state_used_as_number",
                    {"comparison": str(used)},
                )
                for start, end in places[used]
            )
        for compared in sorted(template.reading.compared_with_numbers, key=str):
            placed.extend(
                Placed(
                    start,
                    end,
                    "warning",
                    "state_compared_with_number",
                    "state_compared_with_number",
                    {"comparison": str(compared)},
                )
                for start, end in places[compared]
            )
    return placed


type _Numeric = StateAsNumber | StateComparedWithNumber


def _number_places(
    template: _Template, findings: list[_Numeric], shadowed: frozenset[str]
) -> dict[_Numeric, list[tuple[int, int]]]:
    """Return where each state used as a number is written.

    The lookup of the state, the operator next to it on the side the reader
    says, and what it is held to. Each place is read again on its own and
    kept for what the reader finds in it: the same lookup held to text
    elsewhere is not marked along. Each place is read once, whatever it is
    held to, so a thousand comparisons are a thousand reads, not a million.
    Only for an entity written out, and written once: the reader does not
    say which of several it found, and one can be where the template never
    gets. Anything else goes on the whole template.
    """
    tokens = template.tokens or []
    read: dict[tuple[int, int], frozenset[_Numeric]] = {}
    places: dict[_Numeric, list[tuple[int, int]]] = {}
    for written_alike in _written_alike(findings):
        first, wanted = written_alike[0], set(written_alike)
        for lookup in _lookups_of(template, first):
            if (comparison := _comparison(tokens, first, *lookup)) is None:
                continue

            start, end = tokens[comparison[0]].start, tokens[comparison[1]].end
            if (start, end) not in read:
                read[start, end] = _read_alone(template.template[start:end], shadowed)
            for found in read[start, end] & wanted:
                places.setdefault(found, []).append(template.place(start, end))

    whole = (template.start, template.end)
    return {
        found: places[found] if len(places.get(found, ())) == 1 else [whole]
        for found in findings
    }


def _written_alike(findings: list[_Numeric]) -> list[list[_Numeric]]:
    """Return the states used as a number that are written alike, together.

    The same lookup of the same entity, with the same operator on the same
    side: they are looked for once. Only those of an entity written out.
    """
    alike: dict[tuple[StateLookup, str, str, bool], list[_Numeric]] = {}
    for found in findings:
        if found.literal:
            key = (found.lookup, found.entity, found.operator, _number_first(found))
            alike.setdefault(key, []).append(found)
    return list(alike.values())


def _lookups_of(template: _Template, found: _Numeric) -> list[tuple[int, int]]:
    """Return the first and last token of each lookup of the state as written."""
    if found.lookup is StateLookup.MEMBER:
        names = ["states", *found.entity.split(".", 1), "state"]
        return [(at, at + 6) for at in _chain_starts(template, names)]
    return list(_lookups_written(template, found))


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


def _lookups_written(
    template: _Template, found: StateAsNumber | StateComparedWithNumber
) -> Iterable[tuple[int, int]]:
    """Yield the first and last token of each lookup of the state as written.

    Looked for where the entity ID is written as a string, not everywhere.
    """
    pattern = _LOOKUP_TOKENS.get(found.lookup)
    if pattern is None:
        return

    tokens = template.tokens or []
    entity_at = pattern.index(None)
    for string_at in _index(template).strings.get(found.entity.lower(), []):
        at = string_at - entity_at
        if at < 0 or at + len(pattern) > len(tokens):
            continue
        run = tokens[at : at + len(pattern)]
        if not all(
            _is_entity(token, found.entity) if wanted is None else token.value == wanted
            for token, wanted in zip(run, pattern, strict=True)
        ):
            continue
        if pattern[0] == "states" and _value(tokens, at - 1) == ".":
            continue

        last = at + len(pattern) - 1
        # `is_state('sensor.x', 20)` holds the state to what it is handed
        # itself: all of the call is the comparison.
        if found.lookup is StateLookup.IS_STATE:
            last = _closing(tokens, at + 1)
        yield at, last


def _is_entity(token: Token, entity_id: str) -> bool:
    """Return whether a token is a string of an entity ID, in any case."""
    return token.kind == "string" and token.value[1:-1].lower() == entity_id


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

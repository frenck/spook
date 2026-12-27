"""Spook - Your homie. Values a dry run does not have.

A dry run knows the house as it is now, and nothing only a real run brings:
the data of a trigger nobody gave, the response of an action, the context
of a run that never starts. Such a value goes into the variables as an
`Unknown`, and every use of it raises `UnknownRead`. Home Assistant hands
whatever a template raises on as a `TemplateError`, so a template that uses
one fails, and the walk says it cannot tell instead of rendering empty.

A few uses never touch the value itself: a test like `is none` or
`is mapping`, or a filter like `tojson`, looks at its type and renders as if
the value were plain. So before a template renders, its syntax tree is read
first, and a template that reaches an unknown value at all is unknown. The
value raising is the second net, for what reads it outside a template, like
the trigger condition.

The spike that proved both nets is `tests/dry_run/test_unknown.py`.
"""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any, Final

from jinja2 import nodes

from homeassistant.core import State

from ..templates.reading import template_tree
from .why import why

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Mapping

    from homeassistant.helpers.template import Template

    from .why import Why

# The unknown values touched while the walk looked, if it is looking.
_TOUCHED: ContextVar[list[Unknown] | None] = ContextVar(
    "spook_dry_run_touched", default=None
)

# These two ask whether a value is there, not what it is. An unknown value
# is there: the trigger carries it, only its content is not given.
_TESTS_THAT_ONLY_ASK_IF_THERE: Final = frozenset({"defined", "undefined"})


class UnknownRead(Exception):  # noqa: N818 - it says what happened
    """Something used a value the dry run does not have."""

    def __init__(self, unknown: Unknown) -> None:
        """Keep the value that was used."""
        super().__init__(unknown.reason)
        self.unknown = unknown


def _used(self: Unknown, *_args: Any, **_kwargs: Any) -> Any:
    """Note that the value was used, and refuse to give an answer."""
    if (touched := _TOUCHED.get()) is not None:
        touched.append(self)
    raise UnknownRead(self) from None


# Its use is to refuse being used, which takes no public methods.
# pylint: disable-next=too-few-public-methods
class Unknown:
    """A value the dry run does not have, refusing every use."""

    __slots__ = ("_maybe_missing", "_read_as", "_why")

    def __init__(
        self, read_as: str, because: Why, *, maybe_missing: bool = False
    ) -> None:
        """Hold what a template would read it as, and why it is not known.

        `maybe_missing` is for a value a real run may not set at all: then
        even whether it is defined is not known.
        """
        object.__setattr__(self, "_read_as", read_as)
        object.__setattr__(self, "_why", because)
        object.__setattr__(self, "_maybe_missing", maybe_missing)

    @property
    def reason(self) -> Why:
        """Return why a step that reads it cannot be told."""
        return why(
            "reads_unknown",
            name=object.__getattribute__(self, "_read_as"),
            because=object.__getattribute__(self, "_why"),
        )

    @property
    def because(self) -> Why:
        """Return why it is not known, whatever reads it."""
        return object.__getattribute__(self, "_why")

    @property
    def maybe_missing(self) -> bool:
        """Return whether a real run may not set it at all."""
        return bool(object.__getattribute__(self, "_maybe_missing"))


# What every run is given, and a dry run is not.
NO_CONTEXT: Final = Unknown("context", why("context_of_a_run"))


# Every way Python lets code look at a value, so no use slips by. `__class__`
# is left alone: Python's own machinery reads it, and a test that only looks
# at the type is caught by reading the template first.
for _dunder in (
    "__abs__",
    "__add__",
    "__and__",
    "__bool__",
    "__call__",
    "__contains__",
    "__float__",
    "__floordiv__",
    "__format__",
    "__ge__",
    "__getattr__",
    "__getitem__",
    "__gt__",
    "__hash__",
    "__html__",
    "__index__",
    "__int__",
    "__iter__",
    "__le__",
    "__len__",
    "__lt__",
    "__mod__",
    "__mul__",
    "__neg__",
    "__or__",
    "__pos__",
    "__pow__",
    "__radd__",
    "__repr__",
    "__rmod__",
    "__rmul__",
    "__round__",
    "__rsub__",
    "__rtruediv__",
    "__str__",
    "__sub__",
    "__truediv__",
):
    setattr(Unknown, _dunder, _used)


def _equals(self: Unknown, other: object) -> bool:
    """Return True for itself, and refuse any other comparison.

    Any value is equal to itself, unknown or not. Home Assistant's trace
    compares the variables of one step with those of the step before, and
    finds the same unknown value there, untouched.
    """
    if other is self:
        return True
    return _used(self)


def _differs(self: Unknown, other: object) -> bool:
    """Return False for itself, and refuse any other comparison."""
    if other is self:
        return False
    return _used(self)


Unknown.__eq__ = _equals  # type: ignore[method-assign,assignment]
Unknown.__ne__ = _differs  # type: ignore[method-assign,assignment]


class TriggerData(dict[str, Any]):
    """The trigger of a run, with only the keys that were known or given.

    Any other key a template asks for is unknown: a state trigger carries
    `to_state`, an event trigger `event`, and nothing in the configuration
    says what they hold.
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Hold the keys known, and note the ones asked for that are not."""
        super().__init__(*args, **kwargs)
        self.not_given: set[str] = set()

    def missing(self, key: str) -> Unknown:
        """Return what a key nobody gave reads as, and note it was asked for."""
        self.not_given.add(key)
        return Unknown(f"trigger.{key}", why("trigger_data_not_given"))

    def __missing__(self, key: str) -> Unknown:
        """Return a key nobody gave as unknown, never as missing."""
        return self.missing(key)

    # pylint: disable-next=unused-argument
    def get(self, key: str, default: Any = None) -> Any:  # type: ignore[override] # noqa: ARG002
        """Return a key nobody gave as unknown, never as the default."""
        if key in self:
            return self[key]
        return self.missing(key)


def surely_there(variables: Mapping[str, Any], name: str) -> bool:
    """Return whether a variable is there for sure, not one a run may not set."""
    if name not in variables:
        return False
    value = variables[name]
    return not (isinstance(value, Unknown) and value.maybe_missing)


@contextmanager
def noticing_unknown_reads() -> Iterator[list[Unknown]]:
    """Note every unknown value used inside, also when the error was swallowed.

    Some code catches whatever a value raises and carries on with a default.
    The note stays, so the walk still knows the answer read something it
    does not have.
    """
    touched: list[Unknown] = []
    token = _TOUCHED.set(touched)
    try:
        yield touched
    finally:
        _TOUCHED.reset(token)


def unknown_in(value: Any) -> Unknown | None:
    """Return the first unknown value anywhere in this one, or None."""
    if isinstance(value, Unknown):
        return value

    inner_values: Iterable[Any] = ()
    if isinstance(value, dict):
        inner_values = value.values()
    elif isinstance(value, (list, tuple, set)):
        inner_values = value
    for inner in inner_values:
        if (found := unknown_in(inner)) is not None:
            return found

    # Whole, the trigger holds every key nobody gave.
    if isinstance(value, TriggerData):
        return Unknown("trigger", why("trigger_data_partly_known"))
    return None


_GONE: Final = object()


def _member(value: Any, key: Any) -> Any:
    """Return what a template gets for `value.key` or `value[key]`, or _GONE."""
    if isinstance(value, TriggerData) and isinstance(key, str):
        return value[key]
    if isinstance(value, dict):
        return value.get(key, _GONE)
    if isinstance(value, (list, tuple)) and isinstance(key, int):
        return value[key] if -len(value) <= key < len(value) else _GONE
    if isinstance(value, State) and isinstance(key, str):
        return getattr(value, key, _GONE)
    return _GONE


_DYNAMIC: Final = object()


def _chain(node: nodes.Node) -> tuple[str, list[Any], list[nodes.Node]] | None:
    """Return the name a lookup starts at, its keys, and what picks a key.

    `trigger.to_state.state` is `trigger` with keys `to_state` and `state`.
    A key worked out by the template, like `trigger[name]`, is `_DYNAMIC`:
    from there on anything could be read. None when the lookup does not
    start at a name, like `states('light.x').state`.
    """
    keys: list[Any] = []
    pickers: list[nodes.Node] = []
    while True:
        if isinstance(node, nodes.Name):
            keys.reverse()
            return node.name, keys, pickers
        if isinstance(node, nodes.Getattr):
            keys.append(node.attr)
            node = node.node
        elif isinstance(node, nodes.Getitem):
            if isinstance(node.arg, nodes.Const):
                keys.append(node.arg.value)
            else:
                keys.append(_DYNAMIC)
                pickers.append(node.arg)
            node = node.node
        else:
            return None


def _reached(value: Any, keys: list[Any]) -> Unknown | None:
    """Return the unknown value a lookup reaches, or None if it reaches none.

    A lookup that goes past what is there, while what is there holds an
    unknown value, is unknown too: `trigger.items()` reads them all.
    """
    for key in keys:
        if isinstance(value, Unknown):
            return value
        if key is _DYNAMIC:
            return unknown_in(value)
        member = _member(value, key)
        if member is _GONE:
            return unknown_in(value)
        value = member
    return unknown_in(value)


def _whether_there(value: Any, keys: list[Any]) -> Unknown | None:
    """Return what keeps a lookup from saying whether it is there, or None.

    An unknown value is there, so asking stops being known only past it, or
    at a key of the trigger that was neither given nor filled in: a state
    trigger carries `to_state`, a time trigger does not. One a real run may
    not set at all is not known to be there either.
    """
    for key in keys:
        if isinstance(value, Unknown):
            return value
        if key is _DYNAMIC:
            return unknown_in(value)
        if isinstance(value, TriggerData) and key not in value:
            return value.missing(key)
        if (member := _member(value, key)) is _GONE:
            return None
        value = member
    if isinstance(value, Unknown) and value.maybe_missing:
        return value
    return None


def _unknown_reads(
    node: nodes.Node, variables: Mapping[str, Any], found: list[Unknown]
) -> None:
    """Add every unknown value this part of a template reaches to `found`."""
    # Whether it is there is known for what was given or filled in, not for
    # a key of the trigger nobody said anything about.
    if (
        isinstance(node, nodes.Test)
        and node.name in _TESTS_THAT_ONLY_ASK_IF_THERE
        and (chain := _chain(node.node)) is not None
    ):
        name, keys, pickers = chain
        if (
            name in variables
            and (unknown := _whether_there(variables[name], keys)) is not None
        ):
            found.append(unknown)
        for picker in pickers:
            _unknown_reads(picker, variables, found)
        return

    if isinstance(node, (nodes.Name, nodes.Getattr, nodes.Getitem)) and (
        chain := _chain(node)
    ):
        name, keys, pickers = chain
        if (
            name in variables
            and (unknown := _reached(variables[name], keys)) is not None
        ):
            found.append(unknown)
        for picker in pickers:
            _unknown_reads(picker, variables, found)
        return

    for child in node.iter_child_nodes():
        _unknown_reads(child, variables, found)


def unknown_reads(template: Template, variables: Mapping[str, Any]) -> list[Unknown]:
    """Return the unknown values this template would read, before it renders.

    One Spook cannot read the tree of is unknown as soon as anything it
    could read is: there is no telling what it reads.
    """
    if template.is_static:
        return []
    if (tree := template_tree(template.template)) is None:
        return [
            unknown
            for value in variables.values()
            if (unknown := unknown_in(value)) is not None
        ][:1]

    found: list[Unknown] = []
    _unknown_reads(tree, variables, found)
    return found

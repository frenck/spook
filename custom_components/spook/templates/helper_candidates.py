"""Spook - Your homie. Templates that do by hand what a helper does better.

Only what the shape of a template shows, nothing it might mean. A template
that takes `now()` minus the `last_changed` of one entity works out the time
in its state, and starts over at every restart, where a time in state
helper does not. A template sensor that is one sensor plus a fixed number is
a calibration. One that adds up or averages a few sensors is a min/max
helper. Anything else, or anything close to it, is left alone: a suggestion
that is wrong costs more than one that is never made.

Plain functions of a template, so the work runs off the event loop.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import TYPE_CHECKING, TypeGuard

from jinja2 import nodes

from homeassistant.core import split_entity_id, valid_entity_id

from .template_reading import every_node, template_tree

if TYPE_CHECKING:
    from collections.abc import Iterator

TIME_IN_STATE = "spook_time_in_state"
CALIBRATION = "spook_calibration"
MIN_MAX = "min_max"

# What a calibration and a min/max helper take as their source.
CALIBRATION_SOURCES = frozenset({"sensor"})
MIN_MAX_SOURCES = frozenset({"sensor", "number", "input_number"})

_NOW = frozenset({"now", "utcnow"})
_TIME_SINCE = frozenset({"relative_time", "time_since"})
_AS_NUMBER = frozenset({"float"})

# What the min/max helper calls each way of putting sensors together.
_COMBINED = {"max": "max", "min": "min", "sum": "sum", "average": "mean"}

# The names the shapes are read by. A template, or the configuration around
# it, that gives one of them a value of its own reads something else under
# that name, so the template is left alone.
_READ_BY = frozenset(
    {"states", "as_timestamp", *_NOW, *_TIME_SINCE, *_AS_NUMBER, *_COMBINED}
)


@dataclass(frozen=True, slots=True)
class Shape:
    """What a template works out, as a helper would do it."""

    helper: str
    #: The entities it reads, in the order the template has them.
    sources: tuple[str, ...]
    #: For a calibration: the factor and the offset. For a min/max: its type.
    factor: float | None = None
    offset: float | None = None
    combined: str | None = None


def _tree(template: str, names_given: frozenset[str]) -> nodes.Template | None:
    """Return the tree of a template that leaves the names the shapes need be.

    `names_given` holds the names the configuration around it gives its
    templates, like its variables and the fields of a script.
    """
    if (tree := template_tree(template)) is None:
        return None

    taken = set(names_given)
    taken.update(
        node.name
        for node in every_node(tree)
        if isinstance(node, nodes.Name) and node.ctx in ("store", "param")
    )
    if taken & _READ_BY:
        return None
    return tree


def _is_name(node: nodes.Node | None, name: str) -> bool:
    """Return whether a node is the bare name `name`."""
    return isinstance(node, nodes.Name) and node.name == name


def _entity_id(node: nodes.Node | None) -> str | None:
    """Return the entity ID a node writes out, or None for anything else."""
    if (
        isinstance(node, nodes.Const)
        and isinstance(node.value, str)
        and valid_entity_id(node.value)
    ):
        return node.value
    return None


def _state_object(node: nodes.Node) -> str | None:
    """Return the entity of `states.light.kitchen` or `states['light.kitchen']`."""
    if isinstance(node, nodes.Getitem) and _is_name(node.node, "states"):
        return _entity_id(node.arg)

    if (
        isinstance(node, nodes.Getattr)
        and isinstance(node.node, nodes.Getattr)
        and _is_name(node.node.node, "states")
        and valid_entity_id(entity_id := f"{node.node.attr}.{node.attr}")
    ):
        return entity_id

    return None


def _member(node: nodes.Node, name: str) -> nodes.Node | None:
    """Return what `.name` or `['name']` is read of, or None for anything else."""
    if isinstance(node, nodes.Getattr) and node.attr == name:
        return node.node
    if (
        isinstance(node, nodes.Getitem)
        and isinstance(node.arg, nodes.Const)
        and node.arg.value == name
    ):
        return node.node
    return None


def _no_extras(node: nodes.Call | nodes.Filter) -> bool:
    """Return whether a call or filter takes its arguments one by one only.

    A keyword, or arguments spread in with `*` or `**`, can change what it
    does: `| sum(start=100)` is no plain sum.
    """
    return not node.kwargs and node.dyn_args is None and node.dyn_kwargs is None


def _as_timestamp(node: nodes.Node) -> nodes.Node:
    """Return what `as_timestamp(x)` or `x | as_timestamp` is of, or the node."""
    if (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and isinstance(node.node, nodes.Name)
        and node.node.name == "as_timestamp"
        and len(node.args) == 1
    ):
        return node.args[0]
    if (
        isinstance(node, nodes.Filter)
        and _no_extras(node)
        and node.name == "as_timestamp"
        and node.node
    ):
        return node.node
    return node


def _is_now(node: nodes.Node) -> bool:
    """Return whether a node is `now()` or `utcnow()`, called bare."""
    return (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and isinstance(node.node, nodes.Name)
        and node.node.name in _NOW
        and not node.args
    )


def _last_changed_of(node: nodes.Node) -> str | None:
    """Return the entity of `<its state object>.last_changed`."""
    if (holder := _member(node, "last_changed")) is None:
        return None
    return _state_object(holder)


def _time_since_changed(node: nodes.Node) -> str | None:
    """Return the entity whose time since its last change this works out.

    `now() - x.last_changed`, the same with both sides as a timestamp, and
    `relative_time` or `time_since` of `x.last_changed`. Not `last_updated`:
    that also moves when only an attribute changes, which the helper does
    not count.
    """
    if isinstance(node, nodes.Sub):
        left, right = _as_timestamp(node.left), _as_timestamp(node.right)
        both_timestamps = (left is not node.left) == (right is not node.right)
        if both_timestamps and _is_now(left):
            return _last_changed_of(right)
        return None

    if (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and isinstance(node.node, nodes.Name)
        and node.node.name in _TIME_SINCE
        and node.args
    ):
        return _last_changed_of(node.args[0])

    if (
        isinstance(node, nodes.Filter)
        and _no_extras(node)
        and node.name in _TIME_SINCE
        and node.node
    ):
        return _last_changed_of(node.node)

    return None


def time_in_state_shapes(
    template: str, names_given: frozenset[str] = frozenset()
) -> list[Shape]:
    """Return each entity a template works out the time in its state of."""
    if (tree := _tree(template, names_given)) is None:
        return []

    found: dict[str, None] = {}
    # Not `find_all`: it recurses, and a long chain of `+` is just as deep.
    for node in every_node(tree):
        if (entity_id := _time_since_changed(node)) is not None:
            found[entity_id] = None
    return [Shape(TIME_IN_STATE, (entity_id,)) for entity_id in found]


def _the_expression(template: str, names_given: frozenset[str]) -> nodes.Node | None:
    """Return the one expression a template is.

    `{{ ... }}` and nothing else but whitespace. A template with statements
    or text around its value does more than one thing, and is left alone.
    So is one rounded: a calibration helper has no rounding, and the min/max
    helper rounds its own way.
    """
    if (tree := _tree(template, names_given)) is None or len(tree.body) != 1:
        return None
    if not isinstance(output := tree.body[0], nodes.Output):
        return None

    expressions = [
        node
        for node in output.nodes
        if not (isinstance(node, nodes.TemplateData) and not node.data.strip())
    ]
    if len(expressions) != 1:
        return None
    return expressions[0]


def _state_of(node: nodes.Node) -> str | None:
    """Return the entity of `states('x')`, `'x' | states` or `states.x.state`."""
    if (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and _is_name(node.node, "states")
        and len(node.args) == 1
    ):
        return _entity_id(node.args[0])

    if (
        isinstance(node, nodes.Filter)
        and _no_extras(node)
        and node.name == "states"
        and not node.args
    ):
        return _entity_id(node.node)

    if (holder := _member(node, "state")) is not None:
        return _state_object(holder)
    return None


def _number_of(node: nodes.Node) -> str | None:
    """Return the entity of its state read as a number: `states('x') | float`.

    Only as a float. As an integer, the decimals are cut off, which no
    helper does.
    """
    if (
        isinstance(node, nodes.Filter)
        and _no_extras(node)
        and node.name in _AS_NUMBER
        and node.node is not None
        and all(isinstance(argument, nodes.Const) for argument in node.args)
    ):
        return _state_of(node.node)

    if (
        _calls(node, _AS_NUMBER)
        and node.args
        and all(isinstance(argument, nodes.Const) for argument in node.args[1:])
    ):
        return _state_of(node.args[0])
    return None


def _calls(node: nodes.Node, names: frozenset[str]) -> TypeGuard[nodes.Call]:
    """Return whether a node calls one of these names, its arguments one by one."""
    return (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and isinstance(node.node, nodes.Name)
        and node.node.name in names
    )


def _constant(node: nodes.Node) -> float | None:
    """Return a number written out, minus signs included.

    None for one no float holds, like an integer of 400 digits or `1e999`.
    """
    if isinstance(node, nodes.Neg):
        return None if (value := _constant(node.node)) is None else -value
    if (
        not isinstance(node, nodes.Const)
        or not isinstance(node.value, (int, float))
        or isinstance(node.value, bool)
    ):
        return None

    try:
        number = float(node.value)
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


type _Linear = tuple[str, float, float]


def _number_after(node: nodes.Node, linear: _Linear, number: float) -> _Linear | None:
    """Return a sensor worked out linearly, with a number after it."""
    entity_id, factor, offset = linear
    if isinstance(node, nodes.Add):
        return entity_id, factor, offset + number
    if isinstance(node, nodes.Sub):
        return entity_id, factor, offset - number
    if isinstance(node, nodes.Mul):
        return entity_id, factor * number, offset * number
    if isinstance(node, nodes.Div) and number:
        return entity_id, factor / number, offset / number
    return None


def _number_before(node: nodes.Node, linear: _Linear, number: float) -> _Linear | None:
    """Return a sensor worked out linearly, with a number in front of it.

    Only added or multiplied. A number minus a sensor turns it upside down,
    and one divided by a sensor is not linear at all.
    """
    entity_id, factor, offset = linear
    if isinstance(node, nodes.Add):
        return entity_id, factor, offset + number
    if isinstance(node, nodes.Mul):
        return entity_id, factor * number, offset * number
    return None


def _linear(node: nodes.Node) -> _Linear | None:
    """Return the entity, factor and offset of one sensor worked out linearly.

    `x * 2 + 1`, `x - 1.5`, `x / 10`, with one sensor and numbers only.
    """
    if (entity_id := _number_of(node)) is not None:
        return entity_id, 1.0, 0.0

    if not isinstance(node, (nodes.Add, nodes.Sub, nodes.Mul, nodes.Div)):
        return None

    if (left := _linear(node.left)) is not None and (
        number := _constant(node.right)
    ) is not None:
        return _number_after(node, left, number)

    if (right := _linear(node.right)) is not None and (
        number := _constant(node.left)
    ) is not None:
        return _number_before(node, right, number)

    return None


def calibration_shape(
    template: str, names_given: frozenset[str] = frozenset()
) -> Shape | None:
    """Return the calibration a template sensor is, if that is all it is."""
    if (expression := _the_expression(template, names_given)) is None:
        return None
    if (linear := _linear(expression)) is None:
        return None

    entity_id, factor, offset = linear
    if (factor, offset) == (1.0, 0.0) or factor <= 0:
        return None
    if split_entity_id(entity_id)[0] not in CALIBRATION_SOURCES:
        return None
    return Shape(CALIBRATION, (entity_id,), factor=factor, offset=offset)


def _added(node: nodes.Node) -> Iterator[str | None]:
    """Yield the entity of each sensor added up, None for anything else."""
    if isinstance(node, nodes.Add):
        yield from _added(node.left)
        yield from _added(node.right)
        return
    yield _number_of(node)


def _sources(found: list[str | None]) -> tuple[str, ...] | None:
    """Return two or more sensors that are each there once, or None."""
    if len(found) < 2 or None in found:  # noqa: PLR2004
        return None

    sources = tuple(entity_id for entity_id in found if entity_id is not None)
    if len(set(sources)) != len(sources):
        return None
    if any(split_entity_id(source)[0] not in MIN_MAX_SOURCES for source in sources):
        return None
    return sources


def _combined_of(node: nodes.Node) -> tuple[str, list[nodes.Node]] | None:
    """Return how a list of values is put together, and the values.

    `[a, b] | max`, `max([a, b])`, `max(a, b)`, and the same for `min`,
    `sum` and `average`.
    """
    if (
        isinstance(node, nodes.Filter)
        and _no_extras(node)
        and node.name in _COMBINED
        and not node.args
        and isinstance(node.node, nodes.List)
    ):
        return _COMBINED[node.name], list(node.node.items)

    if (
        isinstance(node, nodes.Call)
        and _no_extras(node)
        and isinstance(node.node, nodes.Name)
        and node.node.name in _COMBINED
    ):
        if len(node.args) == 1 and isinstance(node.args[0], nodes.List):
            return _COMBINED[node.node.name], list(node.args[0].items)
        if node.node.name != "sum":
            return _COMBINED[node.node.name], list(node.args)
    return None


def _put_together(expression: nodes.Node) -> tuple[str, list[str | None]] | None:
    """Return how an expression puts sensors together, and the sensors.

    Each value that is no sensor read as a number is None. An average
    written out is the sum over exactly as many as there are.
    """
    if (combined := _combined_of(expression)) is not None:
        how, values = combined
        return how, [_number_of(value) for value in values]

    if isinstance(expression, nodes.Add):
        return "sum", list(_added(expression))

    if isinstance(expression, nodes.Div) and isinstance(expression.left, nodes.Add):
        added = list(_added(expression.left))
        if _constant(expression.right) == len(added):
            return "mean", added
    return None


def min_max_shape(
    template: str, names_given: frozenset[str] = frozenset()
) -> Shape | None:
    """Return the min/max helper a template sensor is, if that is all it is."""
    if (expression := _the_expression(template, names_given)) is None:
        return None
    if (put_together := _put_together(expression)) is None:
        return None

    how, found = put_together
    if (sources := _sources(found)) is None:
        return None
    return Shape(MIN_MAX, sources, combined=how)

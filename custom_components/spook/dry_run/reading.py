"""Spook - Your homie. Rendering what a step holds, without guessing.

Every template a step renders goes through here first. What it reads is
checked before it renders: an unknown value, or the state of an entity an
earlier step changes, and the step cannot be told. Only then does it render,
with Home Assistant's own `render_complex`, the way the step itself would.
"""

from __future__ import annotations

from contextlib import nullcontext
from contextvars import copy_context
from typing import TYPE_CHECKING, Any, Final

from jinja2 import nodes

from homeassistant.const import CONF_ENABLED
from homeassistant.core import valid_entity_id
from homeassistant.exceptions import TemplateError
from homeassistant.helpers.template import Template, render_complex
from homeassistant.helpers.trace import (
    TraceElement,
    trace_path_stack_cv,
    trace_stack_cv,
    trace_stack_push,
)

from ..templates.reading import template_tree
from .assume import another_time, pretending, taking_notes
from .unknown import UnknownRead, noticing_unknown_reads, unknown_reads
from .why import why

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping

    from .taint import Taint
    from .why import Why


# What asks a moment for the time of now, like `now().now()`: Python answers
# that itself, from the real clock, and nobody can hand it another one.
_ASKS_PYTHON: Final = frozenset({"now", "today", "utcnow"})


class NotKnown(Exception):  # noqa: N818 - it says what happened
    """What a step needs is not known, so the step cannot be told."""

    def __init__(self, because: Why) -> None:
        """Keep why."""
        super().__init__(because)
        self.why = because


def on_its_own[T](work: Callable[..., T], *args: Any, for_real: bool = False) -> T:
    """Return what `work` returns, done in a context of its own.

    A template that fails notes it on the step of whatever trace runs at the
    time. The conversation that asked can be part of a run with a trace of
    its own, and a dry run has no business writing in it. It reads the
    house and the clock as the dry run sees them.

    `for_real` is for what the step itself does. What it reads then is what
    the walk looked at; anything else only looks ahead.
    """

    def _outside_any_trace() -> T:
        # A trace element of its own catches what a template notes, so it
        # neither lands in another trace nor in the log.
        trace_stack_cv.set(None)
        trace_path_stack_cv.set(None)
        trace_stack_push(trace_stack_cv, TraceElement(None, "dry_run"))
        with pretending(), taking_notes() if for_real else nullcontext():
            return work(*args)

    return copy_context().run(_outside_any_trace)


def templates_in(value: Any, *, structural: bool = False) -> Iterator[Template]:
    """Return every template in a part of a validated configuration.

    With `structural`, for conditions: not the one that says whether a
    condition is enabled. Home Assistant renders that limited and without
    the variables of the run, when it sets the condition up. Anywhere else,
    like data or variables, `enabled` is a key like any other, and Home
    Assistant renders it with the rest.
    """
    if isinstance(value, Template):
        yield value
    elif isinstance(value, dict):
        for key, inner in value.items():
            if structural and key == CONF_ENABLED:
                continue
            yield from templates_in(key, structural=structural)
            yield from templates_in(inner, structural=structural)
    elif isinstance(value, (list, tuple)):
        for inner in value:
            yield from templates_in(inner, structural=structural)


def entity_ids_in(value: Any) -> set[str]:
    """Return what looks like an entity ID anywhere in a part of a configuration.

    Not in templates: what a template reads, a render says.
    """
    if isinstance(value, str):
        return {value} if valid_entity_id(value) else set()
    if isinstance(value, dict):
        return set().union(*(entity_ids_in(inner) for inner in value.values()))
    if isinstance(value, (list, tuple, set)):
        return set().union(*(entity_ids_in(inner) for inner in value))
    return set()


def uses_random(value: Any) -> bool:
    """Return whether a template here draws something at random.

    Read from the source, so a word like `random` in a message counts too:
    one draw too many in the answer only makes it less sure, never wrong.
    """
    return any("random" in template.template for template in templates_in(value))


def _asks_python_for_the_time(template: Template) -> bool:
    """Return whether a template asks a moment for the time, not the walk."""
    if template.is_static or (tree := template_tree(template.template)) is None:
        return False
    return any(
        isinstance(call.node, nodes.Getattr) and call.node.attr in _ASKS_PYTHON
        for call in tree.find_all(nodes.Call)
    )


def check_reads(
    taint: Taint,
    value: Any,
    variables: Mapping[str, Any],
    *,
    limited: bool = False,
    structural: bool = False,
) -> None:
    """Raise `NotKnown` when a template here reads something the walk lacks.

    First what it reads of the variables, from its syntax tree, without
    rendering. Then what it reads of the house, from a render that only
    collects which states it read: an entity an earlier step changes is not
    known as it would be by then, nor is the clock after a step that waits.
    A limited template reads no state at all, and rendering it unlimited
    here would compile it the wrong way for the render after. `structural`
    is that of `templates_in`.
    """
    templates = list(templates_in(value, structural=structural))
    for template in templates:
        if unknown := unknown_reads(template, variables):
            raise NotKnown(unknown[0].reason)
        if another_time() and _asks_python_for_the_time(template):
            raise NotKnown(why("clock_not_pretended"))

    if limited:
        return

    for template in templates:
        if template.is_static:
            continue

        with noticing_unknown_reads() as touched:
            info = on_its_own(template.async_render_to_info, variables)
        if touched:
            raise NotKnown(touched[0].reason)

        changed = taint.read(info.entities, info.domains, all_states=info.all_states)
        if changed is None and info.has_time:
            changed = taint.read_time()
        if changed is not None:
            raise NotKnown(changed)


def render(
    taint: Taint,
    value: Any,
    variables: Mapping[str, Any],
    *,
    limited: bool = False,
    parse_result: bool = True,
) -> Any:
    """Return a part of a step rendered, the way the step renders it.

    Raises `NotKnown` when it reads what the walk lacks, and the
    `TemplateError` of Home Assistant when it fails for real.
    """
    check_reads(taint, value, variables, limited=limited)

    with noticing_unknown_reads() as touched:
        try:
            rendered = on_its_own(
                render_complex, value, variables, limited, parse_result, for_real=True
            )
        except TemplateError:
            if touched:
                raise NotKnown(touched[0].reason) from None
            raise
        except UnknownRead as err:
            raise NotKnown(err.unknown.reason) from None
    if touched:
        raise NotKnown(touched[0].reason)
    return rendered

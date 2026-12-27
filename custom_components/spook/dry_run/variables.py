"""Spook - Your homie. Variables of a run, with what the walk lacks left unknown.

One value that is not known does not take the others with it. It becomes
unknown itself, and a later step that reads it is unknown in turn.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.exceptions import TemplateError

from .assume import another_time, for_the_editor
from .reading import NotKnown, render, uses_random
from .unknown import Unknown
from .walk import StepError
from .why import of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import State

    from .walk import Walk

_NO_THIS: Final = Unknown("this", why("not_there_yet"))


def this_of(state: State | None) -> Mapping[str, Any] | Unknown | None:
    """Return what templates read as `this`: the automation or script itself.

    At another time than now, since when it is so is not known. And one that
    Home Assistant does not have yet will have something to read by the time
    it runs: an agent is told what reading nothing gives, the editor that it
    is not known.
    """
    if state is None:
        return _NO_THIS if for_the_editor() else None
    if not another_time():
        return state.as_dict()
    return {
        **state.as_dict(),
        **{
            key: Unknown(f"this.{key}", why("how_long_at_another_time"))
            for key in ("last_changed", "last_reported", "last_updated")
        },
    }


def render_variables(
    walk: Walk,
    variables: dict[str, Any],
    scope: dict[str, Any],
    *,
    skip_given: bool = False,
) -> dict[str, Any]:
    """Return variables rendered one by one, each seeing the ones before it.

    One that reads what the walk lacks is not left out: it becomes unknown
    itself, and a later step that reads it is unknown in turn. With
    `skip_given`, a variable already in the scope keeps its value, the way
    the variables of an automation or script never overwrite what the run
    was given.
    """
    assigned: dict[str, Any] = {}
    for key, value in variables.items():
        if skip_given and key in scope:
            continue
        try:
            rendered = render(walk.taint, value, scope)
        except NotKnown as err:
            walk.may_go_wrong.append(err.why)
            rendered = Unknown(key, err.why)
        except TemplateError as err:
            raise StepError(of_home_assistant(err), stops_always=True) from None

        # One draw is no prediction of the next: what reads it cannot be
        # told, like a branch on a coin flip.
        if uses_random(value) and not isinstance(rendered, Unknown):
            walk.unsure.append(why("variable_draws", name=key))
            rendered = Unknown(key, why("drawn"))

        scope[key] = rendered
        assigned[key] = rendered
    return assigned


def render_in_parts(walk: Walk, value: Any, name: str) -> Any:
    """Return a value rendered, with each part of it that is not known unknown.

    A list of three rooms stays one of three when only the last of them is
    not known. Raises the `TemplateError` of Home Assistant when a part does
    not render.
    """
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return {
            key: render_in_parts(walk, inner, f"{name}.{key}")
            for key, inner in value.items()
        }
    if isinstance(value, list):
        return [
            render_in_parts(walk, inner, f"{name}[{index}]")
            for index, inner in enumerate(value)
        ]

    if uses_random(value):
        return Unknown(name, why("drawn"))
    try:
        return render(walk.taint, value, walk.variables)
    except NotKnown as err:
        # Rendering it can fail, and then the run ends there.
        walk.may_go_wrong.append(err.why)
        return Unknown(name, err.why)

"""Spook - Your homie. Walking a config or options flow with what a caller gave.

A helper integration asks for its settings the way the UI shows them: a
menu to pick a kind, then one or more forms. This walks those steps with
what the caller gave, and lets Home Assistant check every step the way it
checks what a person fills in.

What the caller did not give is never made up. A menu nobody picked from,
or a required field nobody filled in, ends the flow without a thing made,
and why goes back to the caller: an assistant's tool, or an action.
"""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from enum import StrEnum
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.data_entry_flow import FlowResultType, UnknownFlow
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

# Home Assistant 2027.1 can hide a field of a form until another field has
# a certain value, like the time of a Times of the Day helper while it
# follows the sun. A hidden field is not asked for, not even a required one.
# The fields as the UI is sent them say so, once this adds it. Before 2027.1
# no field is hidden. Can go once Spook requires Home Assistant 2027.1 or later.
try:
    from homeassistant.data_entry_flow import (
        add_visible_conditions_to_serialized_schema,
    )
    from homeassistant.helpers.field_visibility import get_hidden_fields
except ImportError:
    add_visible_conditions_to_serialized_schema = None

if TYPE_CHECKING:
    from collections.abc import Collection

    from homeassistant.data_entry_flow import FlowManager, FlowResult

# More steps than any helper asks for. A flow that keeps showing the same
# form without saying what is wrong would otherwise go round forever.
_MAX_STEPS: Final = 10


@dataclass(frozen=True, slots=True)
class FlowFinished:
    """A flow that went all the way through."""

    result: FlowResult
    #: What the caller gave that no step asked for.
    ignored: list[str]


class StopReason(StrEnum):
    """Why a flow ended without saving anything."""

    #: A form not filled in, or one Home Assistant refused or showed again.
    FIELDS = "fields"
    #: A menu nobody picked from.
    MENU = "menu"
    #: A pick that is not on the menu.
    NOT_ON_MENU = "not_on_menu"
    #: A step only the UI can take, like a sign-in or a wait.
    ONLY_THE_UI = "only_the_ui"
    #: The flow itself stopped.
    ABORTED = "aborted"
    #: The same step, over and over.
    KEPT_ASKING = "kept_asking"
    #: Home Assistant did not take a menu pick.
    REFUSED = "refused"
    #: Home Assistant failed halfway.
    FAILED = "failed"


@dataclass(frozen=True, slots=True, kw_only=True)
class FlowStopped:
    """A flow that ended without saving anything, closed already."""

    reason: StopReason
    #: The step the flow stopped at.
    result: FlowResult
    fields: list[dict[str, Any]] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    refused: probatio.Invalid | None = None
    #: The pick not on the menu, why the flow aborted, or what failed.
    detail: str = ""


def form_fields(result: FlowResult) -> list[dict[str, Any]]:
    """Return the fields of a form, the way the UI is sent them."""
    if (schema := result.get("data_schema")) is None:
        return []

    fields = list(
        probatio.to_field_list(schema, custom_serializer=cv.custom_serializer)
    )
    if add_visible_conditions_to_serialized_schema is not None:
        add_visible_conditions_to_serialized_schema(schema, fields)
    return fields


def _hidden(fields: list[dict[str, Any]], values: Mapping[str, Any]) -> set[str]:
    """Return the fields of a form hidden with these values filled in.

    The way Home Assistant decides it: on what is filled in, with the
    defaults of what is not.
    """
    visible_by_field = {
        form_field["name"]: form_field["visible"]
        for form_field in fields
        if "visible" in form_field
    }
    if not visible_by_field:
        return set()

    filled = {
        form_field["name"]: form_field["default"]
        for form_field in fields
        if "default" in form_field
    }
    return get_hidden_fields(visible_by_field, filled | dict(values))


def offered(result: FlowResult) -> list[str]:
    """Return what a menu offers."""
    return [str(option) for option in result.get("menu_options") or []]


def _fill(
    fields: list[dict[str, Any]],
    given: Mapping[str, Any],
    *,
    keep_current: bool,
    clear: Collection[str] = (),
) -> tuple[dict[str, Any], list[str]]:
    """Return what to fill a form in with, and the required fields not given.

    Keeping current settings is for an options flow: a field left out would
    otherwise be cleared, where only what is given should change. A field
    to clear is left out on purpose, the way the dialog sends a field
    somebody emptied. So is one empty now: the dialog shows nothing there,
    and a form refuses nothing as a number.
    """
    values: dict[str, Any] = {}
    missing: list[str] = []

    for form_field in fields:
        name = form_field["name"]

        # A section is a group of fields, filled in as an object of its own.
        if form_field.get("type") == "expandable":
            nested_given = given.get(name)
            nested, nested_missing = _fill(
                form_field["schema"],
                nested_given if isinstance(nested_given, Mapping) else {},
                keep_current=keep_current,
            )
            if nested or name in given:
                values[name] = nested
            missing.extend(f"{name}.{nested_name}" for nested_name in nested_missing)
            continue

        suggestion = form_field.get("description") or {}
        if name in given:
            values[name] = given[name]
        elif name in clear:
            pass
        elif keep_current and suggestion.get("suggested_value") is not None:
            values[name] = suggestion["suggested_value"]
        elif form_field.get("required") and "default" not in form_field:
            missing.append(name)

    # Home Assistant drops a hidden field, and all of a hidden section, before
    # it checks the form. So does this: nothing hidden is asked for, and
    # nothing hidden counts as taken.
    hidden = _hidden(fields, values)
    shown = {name: value for name, value in values.items() if name not in hidden}
    return shown, [name for name in missing if name.partition(".")[0] not in hidden]


def _abort(manager: FlowManager[Any, Any, Any], result: FlowResult) -> None:
    """Close a flow that is not going to finish.

    Left open, it would sit among the flows in progress, and a helper that
    allows one flow at a time would refuse the next call.
    """
    with suppress(UnknownFlow):
        manager.async_abort(result["flow_id"])


@dataclass(slots=True)
class _Walk:
    """What the caller gave, and what of it the steps took so far."""

    options: Mapping[str, Any]
    choices: list[str]
    keep_current: bool
    clear: Collection[str]
    used: set[str] = field(default_factory=set)
    #: Fields given inside a section that the section did not take.
    unknown: set[str] = field(default_factory=set)

    def ignored(self) -> list[str]:
        """Return what the caller gave that no step took."""
        return sorted((set(self.options) - self.used) | self.unknown)


async def _async_menu_step(
    manager: FlowManager[Any, Any, Any], result: FlowResult, walk: _Walk
) -> FlowResult | FlowStopped:
    """Pick from a menu what the caller said, and return what comes next."""
    if not walk.choices:
        return FlowStopped(reason=StopReason.MENU, result=result)

    if (choice := walk.choices.pop(0)) not in offered(result):
        return FlowStopped(reason=StopReason.NOT_ON_MENU, result=result, detail=choice)
    return await manager.async_configure(result["flow_id"], {"next_step_id": choice})


async def _async_step(
    manager: FlowManager[Any, Any, Any], result: FlowResult, walk: _Walk
) -> FlowResult | FlowStopped:
    """Answer one menu or form, and return what the flow shows next.

    Or why it stops here, when the caller did not give what this step asks.
    """
    if result["type"] is FlowResultType.MENU:
        return await _async_menu_step(manager, result, walk)

    if result["type"] is not FlowResultType.FORM:
        return FlowStopped(reason=StopReason.ONLY_THE_UI, result=result)

    fields = form_fields(result)

    # Home Assistant showed the form again, with what it did not take.
    if result.get("errors"):
        return FlowStopped(reason=StopReason.FIELDS, result=result, fields=fields)

    values, missing = _fill(
        fields, walk.options, keep_current=walk.keep_current, clear=walk.clear
    )
    if missing:
        return FlowStopped(
            reason=StopReason.FIELDS, result=result, fields=fields, missing=missing
        )

    walk.used.update(name for name in values if name in walk.options)
    walk.unknown.update(_not_taken_in_sections(fields, walk.options, values))
    return await manager.async_configure(result["flow_id"], values)


def _not_taken_in_sections(
    fields: list[dict[str, Any]],
    given: Mapping[str, Any],
    values: Mapping[str, Any],
) -> list[str]:
    """Return the fields given inside a section that it did not take.

    A field the section does not have, or one it hides. The section itself
    is taken, so without this a misspelled or hidden field in it would
    vanish without a word. A section not taken at all is ignored as a whole.
    """
    not_taken = []
    for form_field in fields:
        name = form_field["name"]
        nested_given = given.get(name)
        if (
            form_field.get("type") != "expandable"
            or not isinstance(nested_given, Mapping)
            or name not in values
        ):
            continue

        taken = values[name]
        not_taken.extend(
            f"{name}.{nested_name}"
            for nested_name in nested_given
            if nested_name not in taken
        )
    return not_taken


async def async_walk(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    manager: FlowManager[Any, Any, Any],
    result: FlowResult,
    options: Mapping[str, Any],
    menu: list[str],
    *,
    keep_current: bool,
    clear: Collection[str] = (),
) -> FlowFinished | FlowStopped:
    """Walk a flow that has started, with what the caller gave.

    Returns the finished flow, or why it stopped. A flow that does not
    finish is closed again, so nothing is left behind.
    """
    walk = _Walk(options, list(menu), keep_current, clear)
    submitted = 0

    while True:
        if result["type"] is FlowResultType.CREATE_ENTRY:
            return FlowFinished(result, walk.ignored())

        if result["type"] is FlowResultType.ABORT:
            return FlowStopped(
                reason=StopReason.ABORTED, result=result, detail=str(result["reason"])
            )

        if submitted == _MAX_STEPS:
            _abort(manager, result)
            return FlowStopped(reason=StopReason.KEPT_ASKING, result=result)
        submitted += 1

        try:
            step = await _async_step(manager, result, walk)
        except probatio.Invalid as err:
            step = (
                FlowStopped(
                    reason=StopReason.FIELDS,
                    result=result,
                    fields=form_fields(result),
                    refused=err,
                )
                if result["type"] is FlowResultType.FORM
                else FlowStopped(
                    reason=StopReason.REFUSED, result=result, detail=str(err)
                )
            )
        except HomeAssistantError as err:
            step = FlowStopped(reason=StopReason.FAILED, result=result, detail=str(err))
        except BaseException:
            # Cancelled, or something nobody saw coming: the flow would
            # otherwise stay open until Home Assistant restarts.
            _abort(manager, result)
            raise

        if isinstance(step, FlowStopped):
            _abort(manager, result)
            return step
        result = step

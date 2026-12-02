"""Spook - Your homie. Walking a helper's config or options flow for an assistant.

A helper integration asks for its settings the way the UI shows them: a
menu to pick a kind, then one or more forms. This walks those steps with
what the caller gave, and lets Home Assistant check every step the way it
checks what a person fills in.

What the caller did not give is never made up. A menu nobody picked from,
or a required field nobody filled in, ends the flow without a thing made,
and the step and its fields go back, so the model can ask the person.
"""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.data_entry_flow import FlowResultType, UnknownFlow
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult

from .llm_tools import error

if TYPE_CHECKING:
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


def _fields(result: FlowResult) -> list[dict[str, Any]]:
    """Return the fields of a form, the way the UI is sent them."""
    if (schema := result.get("data_schema")) is None:
        return []
    return list(probatio.to_field_list(schema, custom_serializer=cv.custom_serializer))


def shown(fields: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return fields fit to hand to a model.

    Without what an options flow fills in as a suggestion: the current
    settings, templates among them, which the caller did not send.
    """
    return [
        {
            **{key: value for key, value in form_field.items() if key != "description"},
            **(
                {"schema": shown(form_field["schema"])}
                if "schema" in form_field
                else {}
            ),
        }
        for form_field in fields
    ]


def _fill(
    fields: list[dict[str, Any]], given: Mapping[str, Any], *, keep_current: bool
) -> tuple[dict[str, Any], list[str]]:
    """Return what to fill a form in with, and the required fields not given.

    Keeping current settings is for an options flow: a field left out would
    otherwise be cleared, where only what is given should change.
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
        elif keep_current and "suggested_value" in suggestion:
            values[name] = suggestion["suggested_value"]
        elif form_field.get("required") and "default" not in form_field:
            missing.append(name)

    return values, missing


def _needs(
    result: FlowResult,
    *,
    fields: list[dict[str, Any]],
    missing: list[str],
    refused: probatio.Invalid | None = None,
) -> ToolResult:
    """Return the form that could not be filled in, for the model to ask about.

    A value Home Assistant refused outright, like a number out of range, is
    handed back with the fields too, so the model can ask for another.
    """
    needs: dict[str, Any] = {
        "action": "nothing_saved",
        "needs": "fields",
        "step": str(result.get("step_id")),
        "missing": missing,
        "fields": shown(fields),
        "next": (
            "Ask the person for what is missing or wrong, then call again "
            "with it added to options. Never fill in a value on a guess."
        ),
    }
    if errors := result.get("errors"):
        needs["errors"] = dict(errors)
    if refused is not None:
        needs["refused"] = str(refused)
        if schema_errors := getattr(refused, "schema_errors", None):
            needs["errors"] = {
                str(key): str(value) for key, value in schema_errors.items()
            }
    return ToolResult(data=needs)


def _menu(result: FlowResult) -> ToolResult:
    """Return the menu nobody picked from, for the model to ask about."""
    return ToolResult(
        data={
            "action": "nothing_saved",
            "needs": "menu",
            "step": str(result.get("step_id")),
            "menu": [str(option) for option in result.get("menu_options") or []],
            "next": (
                "Ask the person which one, unless they said so already, then "
                "call again with it in menu."
            ),
        }
    )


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
    used: set[str] = field(default_factory=set)
    #: Fields given inside a section that the section does not have.
    unknown: set[str] = field(default_factory=set)

    def ignored(self) -> list[str]:
        """Return what the caller gave that no step took."""
        return sorted((set(self.options) - self.used) | self.unknown)


async def _async_menu_step(
    manager: FlowManager[Any, Any, Any], result: FlowResult, walk: _Walk
) -> FlowResult | ToolResult:
    """Pick from a menu what the caller said, and return what comes next."""
    if not walk.choices:
        return _menu(result)

    offered = [str(option) for option in result.get("menu_options") or []]
    if (choice := walk.choices.pop(0)) not in offered:
        return error(
            f"{choice!r} is not on the menu of step "
            f"{result.get('step_id')!r}. It offers: {', '.join(offered)}. "
            "Nothing was saved."
        )
    return await manager.async_configure(result["flow_id"], {"next_step_id": choice})


async def _async_step(
    manager: FlowManager[Any, Any, Any], result: FlowResult, walk: _Walk
) -> FlowResult | ToolResult:
    """Answer one menu or form, and return what the flow shows next.

    Or what to hand back, when the caller did not give what this step asks.
    """
    if result["type"] is FlowResultType.MENU:
        return await _async_menu_step(manager, result, walk)

    if result["type"] is not FlowResultType.FORM:
        return error(
            "This helper asks for something only the UI can do, like a "
            "sign-in or a wait. Set it up under Settings > Devices & services "
            "> Helpers. Nothing was saved."
        )

    fields = _fields(result)

    # Home Assistant showed the form again, with what it did not take.
    if result.get("errors"):
        return _needs(result, fields=fields, missing=[])

    values, missing = _fill(fields, walk.options, keep_current=walk.keep_current)
    if missing:
        return _needs(result, fields=fields, missing=missing)

    walk.used.update(name for name in values if name in walk.options)
    walk.unknown.update(_unknown_in_sections(fields, walk.options))
    return await manager.async_configure(result["flow_id"], values)


def _unknown_in_sections(
    fields: list[dict[str, Any]], given: Mapping[str, Any]
) -> list[str]:
    """Return the fields given inside a section that it does not have.

    The section itself is taken, so without this a misspelled field in it
    would vanish without a word.
    """
    unknown = []
    for form_field in fields:
        nested_given = given.get(form_field["name"])
        if form_field.get("type") != "expandable" or not isinstance(
            nested_given, Mapping
        ):
            continue
        known = {nested["name"] for nested in form_field["schema"]}
        unknown.extend(
            f"{form_field['name']}.{name}" for name in nested_given if name not in known
        )
    return unknown


async def async_walk_flow(
    manager: FlowManager[Any, Any, Any],
    result: FlowResult,
    options: Mapping[str, Any],
    menu: list[str],
    *,
    keep_current: bool,
) -> FlowFinished | ToolResult:
    """Walk a flow that has started, with what the caller gave.

    Returns the finished flow, or what to hand back when it did not finish.
    A flow that does not finish is closed again, so nothing is left behind.
    """
    walk = _Walk(options, list(menu), keep_current)
    submitted = 0

    while True:
        if result["type"] is FlowResultType.CREATE_ENTRY:
            return FlowFinished(result, walk.ignored())

        if result["type"] is FlowResultType.ABORT:
            return error(
                f"Home Assistant stopped without saving anything: {result['reason']}."
            )

        if submitted == _MAX_STEPS:
            _abort(manager, result)
            return error(
                f"The flow kept asking at step {result.get('step_id')!r} and "
                "was stopped. Nothing was saved."
            )
        submitted += 1

        try:
            step = await _async_step(manager, result, walk)
        except probatio.Invalid as err:
            step = (
                _needs(result, fields=_fields(result), missing=[], refused=err)
                if result["type"] is FlowResultType.FORM
                else error(f"Home Assistant did not take it: {err}. Nothing was saved.")
            )
        except HomeAssistantError as err:
            step = error(f"The flow failed: {err}. Nothing was saved.")
        except BaseException:
            # Cancelled, or something nobody saw coming: the flow would
            # otherwise stay open until Home Assistant restarts.
            _abort(manager, result)
            raise

        if isinstance(step, ToolResult):
            _abort(manager, result)
            return step
        result = step

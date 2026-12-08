"""Spook - Your homie. Walking a helper's config or options flow for an assistant.

The walking itself is in `flow_walking`. This tells the model why a flow
stopped: a menu nobody picked from, or a required field nobody filled in,
hands back the step and its fields, so the model can ask the person.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers.llm import ToolResult

from ..llm_tools.base import error
from .flow_walking import FlowFinished, FlowStopped, StopReason, async_walk, offered

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.data_entry_flow import FlowManager, FlowResult

__all__ = ["FlowFinished", "async_walk_flow", "shown"]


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


def _needs(stopped: FlowStopped) -> ToolResult:
    """Return the form that could not be filled in, for the model to ask about.

    A value Home Assistant refused outright, like a number out of range, is
    handed back with the fields too, so the model can ask for another.
    """
    result = stopped.result
    needs: dict[str, Any] = {
        "action": "nothing_saved",
        "needs": "fields",
        "step": str(result.get("step_id")),
        "missing": stopped.missing,
        "fields": shown(stopped.fields),
        "next": (
            "Ask the person for what is missing or wrong, then call again "
            "with it added to options. Never fill in a value on a guess."
        ),
    }
    if errors := result.get("errors"):
        needs["errors"] = dict(errors)
    if (refused := stopped.refused) is not None:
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
            "menu": offered(result),
            "next": (
                "Ask the person which one, unless they said so already, then "
                "call again with it in menu."
            ),
        }
    )


def _tool_result(stopped: FlowStopped) -> ToolResult:  # noqa: PLR0911 # pylint: disable=too-many-return-statements
    """Return a flow that stopped the way a model is told."""
    result = stopped.result
    match stopped.reason:
        case StopReason.FIELDS:
            return _needs(stopped)
        case StopReason.MENU:
            return _menu(result)
        case StopReason.NOT_ON_MENU:
            return error(
                f"{stopped.detail!r} is not on the menu of step "
                f"{result.get('step_id')!r}. It offers: "
                f"{', '.join(offered(result))}. Nothing was saved."
            )
        case StopReason.ONLY_THE_UI:
            return error(
                "This helper asks for something only the UI can do, like a "
                "sign-in or a wait. Set it up under Settings > Devices & "
                "services > Helpers. Nothing was saved."
            )
        case StopReason.ABORTED:
            return error(
                f"Home Assistant stopped without saving anything: {stopped.detail}."
            )
        case StopReason.KEPT_ASKING:
            return error(
                f"The flow kept asking at step {result.get('step_id')!r} and "
                "was stopped. Nothing was saved."
            )
        case StopReason.REFUSED:
            return error(
                f"Home Assistant did not take it: {stopped.detail}. Nothing was saved."
            )
        case StopReason.FAILED:
            return error(f"The flow failed: {stopped.detail}. Nothing was saved.")


async def async_walk_flow(
    manager: FlowManager[Any, Any, Any],
    result: FlowResult,
    options: Mapping[str, Any],
    menu: list[str],
    *,
    keep_current: bool,
) -> FlowFinished | ToolResult:
    """Walk a flow that has started, for a model.

    Returns the finished flow, or what to hand back when it did not finish.
    """
    outcome = await async_walk(
        manager, result, options, menu, keep_current=keep_current
    )
    if isinstance(outcome, FlowStopped):
        return _tool_result(outcome)
    return outcome

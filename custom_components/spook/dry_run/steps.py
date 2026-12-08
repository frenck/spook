"""Spook - Your homie. The steps of a run, walked the way a run takes them.

This mirrors the control flow of Home Assistant's own script run, step kind
by step kind, without running anything. Every kind Home Assistant knows is
in one of the two tables below: walked, or where the walk stops and why.
A kind in neither stops the walk too. A test holds the tables to Home
Assistant's own list of step kinds, so a new kind in a release fails the
tests instead of being walked wrong.

The trace paths are Home Assistant's, like `action/1/choose/0/sequence/0`,
so a dry run lines up with the trace of a real run.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    CONF_CHOOSE,
    CONF_CONDITIONS,
    CONF_CONTINUE_ON_ERROR,
    CONF_DEFAULT,
    CONF_ELSE,
    CONF_ENABLED,
    CONF_ERROR,
    CONF_IF,
    CONF_RESPONSE_VARIABLE,
    CONF_SEQUENCE,
    CONF_SET_CONVERSATION_RESPONSE,
    CONF_STOP,
    CONF_THEN,
    CONF_VARIABLES,
)
from homeassistant.exceptions import TemplateError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.template import Template

from ..runs.trace_errors import safe_error_message
from .calls import async_walk_call
from .conditions import async_check_conditions
from .plain import plain
from .reading import NotKnown, render, uses_random
from .unknown import Unknown
from .waits import (
    async_step_delay,
    async_step_wait_for_trigger,
    async_step_wait_template,
)
from .walk import CANNOT_TELL, CONDITION_FAILED, ERROR, STOPPED, Ended, StepError

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from .walk import Walk

# Where the walk stops, by step kind, with why. Each is for a later round:
# loops and runs side by side, and what acts outside the action registry.
NOT_WALKED_YET: Final = {
    cv.SCRIPT_ACTION_ACTIVATE_SCENE: "it turns on a scene",
    cv.SCRIPT_ACTION_DEVICE_AUTOMATION: "it is a device action",
    cv.SCRIPT_ACTION_FIRE_EVENT: "it fires an event",
    cv.SCRIPT_ACTION_PARALLEL: "it runs steps side by side",
    cv.SCRIPT_ACTION_REPEAT: "it repeats steps",
}


async def async_walk_steps(walk: Walk, steps: list[dict[str, Any]], path: str) -> None:
    """Walk a sequence of steps, each at `path`/its index."""
    for index, step in enumerate(steps):
        await _async_walk_step(walk, step, f"{path}/{index}")


async def _async_walk_nested(
    walk: Walk, steps: list[dict[str, Any]], path: str
) -> None:
    """Walk a nested sequence, in a scope of its own, as a run does.

    A condition step that does not hold ends only this sequence: Home
    Assistant's nested run swallows it, and the run goes on after the step
    around it.
    """
    walk.enter_scope()
    try:
        await async_walk_steps(walk, steps, path)
    except Ended as end:
        if end.how != CONDITION_FAILED:
            raise
        walk.steps[-1]["ends"] = "this sequence, the run goes on after it"
    finally:
        walk.exit_scope()


async def _async_walk_step(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk one step: skip it when disabled, stop where the walk stops."""
    kind = cv.determine_script_action(step)

    if not _is_enabled(walk, step, path):
        walk.steps.append({"path": path, "skipped": "disabled"})
        return

    if (why := NOT_WALKED_YET.get(kind)) is not None:
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=f"{why}, which the dry run does not walk yet",
        )

    if (handler := WALKED.get(kind)) is None:
        raise Ended(CANNOT_TELL, at=path, why=f"Spook does not know a {kind} step")

    continue_on_error = step.get(CONF_CONTINUE_ON_ERROR, False)
    walk.errors_pass += bool(continue_on_error)
    try:
        await handler(walk, step, path)
    except StepError as err:
        if err.stops_always or not continue_on_error:
            raise Ended(
                ERROR,
                at=path,
                error=err.message,
                recoverable=not err.stops_always,
            ) from None
        _note_error_passed_over(walk, path, err.message)
    except Ended as end:
        # A nested step failed. Home Assistant hands the error on to this
        # step, and continue_on_error here lets the same kind of error pass.
        if not (end.how == ERROR and end.recoverable and continue_on_error):
            raise
        _note_error_passed_over(walk, path, end.details["error"])
    finally:
        walk.errors_pass -= bool(continue_on_error)


def _note_error_passed_over(walk: Walk, path: str, message: str) -> None:
    """Note on the step that an error happens here, and the run goes on."""
    if not walk.steps or walk.steps[-1].get("path") != path:
        walk.steps.append({"path": path})
    walk.steps[-1].update({"error": message, "continues": True})


def _is_enabled(walk: Walk, step: dict[str, Any], path: str) -> bool:
    """Return whether a step runs, its template rendered with the run's variables."""
    enabled = step.get(CONF_ENABLED, True)
    if not isinstance(enabled, Template):
        return bool(enabled)

    # One draw is no prediction of the next: a real run can draw the other.
    if uses_random(enabled):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why="whether it is enabled is drawn at random",
        )

    try:
        return bool(render(walk.taint, enabled, walk.variables))
    except NotKnown as err:
        raise Ended(
            CANNOT_TELL, at=path, why=f"whether it is enabled is not known: {err.why}"
        ) from None
    except TemplateError as err:
        raise Ended(ERROR, at=path, error=safe_error_message(str(err))) from None


async def _async_step_variables(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Set variables, each rendered with the ones set before it."""
    assigned = render_variables(
        walk, step[CONF_VARIABLES].as_dict(), dict(walk.variables)
    )
    walk.variables.update(assigned)
    walk.steps.append({"path": path, "variables": plain(assigned)})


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
            rendered = Unknown(key, err.why)
        except TemplateError as err:
            raise StepError(safe_error_message(str(err)), stops_always=True) from None

        # One draw is no prediction of the next: what reads it cannot be
        # told, like a branch on a coin flip.
        if uses_random(value) and not isinstance(rendered, Unknown):
            walk.unsure.append(f"variable {key} draws something at random")
            rendered = Unknown(key, "it is drawn at random")

        scope[key] = rendered
        assigned[key] = rendered
    return assigned


async def _async_step_condition(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Check a condition step: the run stops here when it does not hold."""
    # The enabled option was rendered when the step started already.
    condition = {key: value for key, value in step.items() if key != CONF_ENABLED}
    checked = await async_check_conditions(
        walk.hass, walk.taint, walk.variables, [condition], path
    )
    row = checked.rows[0]
    row["path"] = path
    walk.steps.append(row)

    if checked.result is None:
        raise Ended(CANNOT_TELL, at=path, why=checked.why)
    if checked.result is False:
        raise Ended(CONDITION_FAILED, at=path)


async def _async_step_if(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Take `then` or `else`, by what the conditions say."""
    checked = await async_check_conditions(
        walk.hass, walk.taint, walk.variables, step[CONF_IF], f"{path}/if/condition"
    )
    row: dict[str, Any] = {"path": path, "checked": checked.rows}
    walk.steps.append(row)

    if checked.result is None:
        row["if"] = None
        raise Ended(CANNOT_TELL, at=path, why=checked.why)

    if checked.result:
        row["if"] = "then"
        await _async_walk_nested(walk, step[CONF_THEN], f"{path}/then")
    elif CONF_ELSE in step:
        row["if"] = "else"
        await _async_walk_nested(walk, step[CONF_ELSE], f"{path}/else")
    else:
        row["if"] = "none"


async def _async_step_choose(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Take the first option whose conditions hold, or the default."""
    row: dict[str, Any] = {"path": path, "checked": []}
    walk.steps.append(row)

    for index, option in enumerate(step[CONF_CHOOSE]):
        option_path = f"{path}/choose/{index}"
        checked = await async_check_conditions(
            walk.hass,
            walk.taint,
            walk.variables,
            option[CONF_CONDITIONS],
            f"{option_path}/conditions",
        )
        row["checked"].extend(checked.rows)

        if checked.result is None:
            row["choose"] = None
            raise Ended(CANNOT_TELL, at=option_path, why=checked.why)
        if checked.result:
            row["choose"] = index
            await _async_walk_nested(
                walk, option[CONF_SEQUENCE], f"{option_path}/sequence"
            )
            return

    if (default := step.get(CONF_DEFAULT)) is not None:
        row["choose"] = "default"
        await _async_walk_nested(walk, default, f"{path}/default")
    else:
        row["choose"] = "none"


async def _async_step_sequence(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk the steps of a sequence step."""
    await _async_walk_nested(walk, step[CONF_SEQUENCE], f"{path}/sequence")


async def _async_step_stop(walk: Walk, step: dict[str, Any], path: str) -> None:
    """End the run, as finished or with an error."""
    message = step[CONF_STOP]
    walk.steps.append({"path": path, "stop": message})
    if step.get(CONF_ERROR, False):
        raise Ended(ERROR, at=path, error=message)

    details: dict[str, Any] = {"at": path, "stop": message}
    if (response_variable := step.get(CONF_RESPONSE_VARIABLE)) is not None:
        response = walk.variables.get(response_variable)
        if isinstance(response, Unknown) and response.maybe_missing:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why=f"whether it ends with an error is not known: {response.reason}",
            )
        if response_variable in walk.variables:
            details["response"] = plain(walk.variables[response_variable])
        else:
            raise Ended(
                ERROR,
                at=path,
                error=f"Response variable '{response_variable}' is not defined",
            )
    raise Ended(STOPPED, **details)


async def _async_step_set_conversation_response(
    walk: Walk, step: dict[str, Any], path: str
) -> None:
    """Set what a conversation answers, rendered as text."""
    response = step[CONF_SET_CONVERSATION_RESPONSE]
    row: dict[str, Any] = {"path": path}
    walk.steps.append(row)
    if response is None:
        row["conversation_response"] = None
        return

    try:
        row["conversation_response"] = render(
            walk.taint, response, walk.variables, parse_result=False
        )
    except NotKnown as err:
        row["conversation_response"] = f"unknown: {err.why}"
    except TemplateError as err:
        raise StepError(safe_error_message(str(err)), stops_always=True) from None


# The step kinds the walk takes, by Home Assistant's own names for them.
WALKED: Final[dict[str, Callable[[Walk, dict[str, Any], str], Awaitable[None]]]] = {
    cv.SCRIPT_ACTION_CALL_SERVICE: async_walk_call,
    cv.SCRIPT_ACTION_CHECK_CONDITION: _async_step_condition,
    cv.SCRIPT_ACTION_CHOOSE: _async_step_choose,
    cv.SCRIPT_ACTION_DELAY: async_step_delay,
    cv.SCRIPT_ACTION_IF: _async_step_if,
    cv.SCRIPT_ACTION_SEQUENCE: _async_step_sequence,
    cv.SCRIPT_ACTION_SET_CONVERSATION_RESPONSE: _async_step_set_conversation_response,
    cv.SCRIPT_ACTION_STOP: _async_step_stop,
    cv.SCRIPT_ACTION_VARIABLES: _async_step_variables,
    cv.SCRIPT_ACTION_WAIT_FOR_TRIGGER: async_step_wait_for_trigger,
    cv.SCRIPT_ACTION_WAIT_TEMPLATE: async_step_wait_template,
}

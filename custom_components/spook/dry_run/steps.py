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

import asyncio
from itertools import count
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    CONF_CHOOSE,
    CONF_CONDITIONS,
    CONF_CONTINUE_ON_ERROR,
    CONF_COUNT,
    CONF_DEFAULT,
    CONF_ELSE,
    CONF_ENABLED,
    CONF_ERROR,
    CONF_EVENT,
    CONF_EVENT_DATA,
    CONF_EVENT_DATA_TEMPLATE,
    CONF_FOR_EACH,
    CONF_IF,
    CONF_REPEAT,
    CONF_RESPONSE_VARIABLE,
    CONF_SEQUENCE,
    CONF_SET_CONVERSATION_RESPONSE,
    CONF_STOP,
    CONF_THEN,
    CONF_UNTIL,
    CONF_VARIABLES,
    CONF_WHILE,
)
from homeassistant.exceptions import TemplateError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.template import Template

from .assume import at_step, for_the_editor
from .calls import async_walk_call
from .conditions import async_check_condition, async_check_conditions
from .plain import plain
from .reading import NotKnown, render, uses_random
from .scripts import async_call_script, async_start_scripts, called_script
from .unknown import Unknown
from .variables import render_in_parts, render_variables
from .verdicts import EVERY_RUN
from .waits import (
    async_step_delay,
    async_step_wait_for_trigger,
    async_step_wait_template,
)
from .walk import (
    ABORTS,
    BAD_CONDITION,
    CANNOT_TELL,
    CONDITION_FAILED,
    ERROR,
    STOPPED,
    UNEXPECTED,
    Ended,
    StepError,
)
from .why import not_said, of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from .walk import Walk
    from .why import Why

# Where the walk stops, by step kind, with why. Each is for a later round:
# steps side by side, and what acts outside the action registry.
NOT_WALKED_YET: Final = {
    cv.SCRIPT_ACTION_ACTIVATE_SCENE: "scene_not_walked",
    cv.SCRIPT_ACTION_DEVICE_AUTOMATION: "device_action_not_walked",
    cv.SCRIPT_ACTION_FIRE_EVENT: "event_not_walked",
    cv.SCRIPT_ACTION_PARALLEL: "parallel_not_walked",
}

# What says how often a loop goes round.
_KINDS_OF_REPEAT: Final = (CONF_COUNT, CONF_FOR_EACH, CONF_WHILE, CONF_UNTIL)


async def async_walk_steps(walk: Walk, steps: list[dict[str, Any]], path: str) -> None:
    """Walk a sequence of steps, each at `path`/its index."""
    more_follows = walk.more_follows
    for index, step in enumerate(steps):
        # The walk itself never waits for anything, so whatever else Home
        # Assistant has to do gets its turn between two steps. The walk does
        # not see what that changes.
        await asyncio.sleep(0)
        step_path = f"{path}/{index}"
        walk.more_follows = more_follows or index < len(steps) - 1
        walk.count()
        with at_step(step_path):
            await _async_walk_step(walk, step, step_path)
    walk.more_follows = more_follows


async def _async_walk_nested(
    walk: Walk, steps: list[dict[str, Any]], path: str, ends: str = "ends_this_sequence"
) -> None:
    """Walk a nested sequence, in a scope of its own, as a run does.

    A condition step that does not hold ends only this sequence: Home
    Assistant's nested run swallows it, and the run goes on after the step
    around it. What it is that ends there, `ends` says.
    """
    more_follows = walk.more_follows
    walk.enter_scope()
    try:
        await async_walk_steps(walk, steps, path)
    except Ended as end:
        if end.how != CONDITION_FAILED:
            raise
        walk.steps[-1]["ends"] = why(ends)
    finally:
        walk.exit_scope()
        walk.more_follows = more_follows


async def _async_walk_step(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk one step: skip it when disabled, stop where the walk stops."""
    kind = cv.determine_script_action(step)
    walk.walked[path] = step

    if not _is_enabled(walk, step, path):
        walk.add({"path": path, "skipped": "disabled"})
        return

    handler = WALKED.get(kind)
    if handler is None and for_the_editor():
        handler = WALKED_FOR_THE_EDITOR.get(kind)
    if handler is None:
        if (not_walked := NOT_WALKED_YET.get(kind)) is not None:
            raise Ended(CANNOT_TELL, at=path, why=why(not_walked))
        raise Ended(CANNOT_TELL, at=path, why=why("step_kind_unknown", kind=kind))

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
                kind=err.kind,
                **_which_round(walk),
            ) from None
        _note_error_passed_over(walk, path, err.message)
    except Ended as end:
        # A nested step failed. Home Assistant hands the error on to this
        # step, and continue_on_error here lets the same kind of error pass.
        if not (end.how == ERROR and end.recoverable and continue_on_error):
            for key, rounds in _which_round(walk).items():
                end.details.setdefault(key, rounds)
            raise
        _note_error_passed_over(walk, path, end.details["error"])
    finally:
        walk.errors_pass -= bool(continue_on_error)


def _which_round(walk: Walk) -> dict[str, list[int]]:
    """Return which round of a loop the walk is in, to tell with how it ends."""
    return {"rounds": list(walk.rounds)} if walk.rounds else {}


def _note_error_passed_over(walk: Walk, path: str, message: Why) -> None:
    """Note on the step that an error happens here, and the run goes on."""
    row = walk.row_of(path) or walk.add({"path": path})
    row.update({"error": message, "continues": True})


def _is_enabled(walk: Walk, step: dict[str, Any], path: str) -> bool:
    """Return whether a step runs, its template rendered with the run's variables."""
    enabled = step.get(CONF_ENABLED, True)
    if not isinstance(enabled, Template):
        return bool(enabled)

    # One draw is no prediction of the next: a real run can draw the other.
    if uses_random(enabled):
        raise Ended(CANNOT_TELL, at=path, why=why("enabled_drawn"))

    try:
        return bool(render(walk.taint, enabled, walk.variables))
    except NotKnown as err:
        raise Ended(
            CANNOT_TELL, at=path, why=why("enabled_unknown", because=err.why)
        ) from None
    except TemplateError as err:
        raise Ended(ERROR, at=path, error=of_home_assistant(err)) from None


async def _async_step_variables(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Set variables, each rendered with the ones set before it."""
    assigned = render_variables(
        walk, step[CONF_VARIABLES].as_dict(), dict(walk.variables)
    )
    walk.variables.update(assigned)
    walk.add({"path": path, "variables": plain(assigned)})


async def _async_step_call(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk an action call, and into the scripts it runs."""
    if (script := called_script(walk, step)) is not None:
        await async_call_script(walk, step, path, script, async_walk_steps)
        return

    if (started := await async_walk_call(walk, step, path)) is not None:
        await async_start_scripts(walk, step, path, started, async_walk_steps)
    walk.others_act()


async def _async_step_condition(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Check a condition step: the run stops here when it does not hold."""
    # The enabled option was rendered when the step started already.
    condition = {key: value for key, value in step.items() if key != CONF_ENABLED}
    row, held, not_known = await async_check_condition(
        walk.hass, walk.taint, walk.variables, condition, path
    )
    walk.add(row)

    if held is None:
        raise Ended(CANNOT_TELL, at=path, why=not_known)
    if held is False:
        raise Ended(CONDITION_FAILED, at=path)


async def _async_step_if(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Take `then` or `else`, by what the conditions say."""
    checked = await async_check_conditions(
        walk.hass, walk.taint, walk.variables, step[CONF_IF], f"{path}/if/condition"
    )
    row: dict[str, Any] = {"path": path, "checked": checked.rows}
    walk.add(row)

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
    walk.add(row)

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
            try:
                await _async_walk_nested(
                    walk, option[CONF_SEQUENCE], f"{option_path}/sequence"
                )
            except Ended as end:
                if end.kind != BAD_CONDITION:
                    raise
                # Home Assistant takes it for a condition of this option.
                _note_error_passed_over(walk, end.details["at"], end.details["error"])
            else:
                return

    if (default := step.get(CONF_DEFAULT)) is not None:
        row["choose"] = "default"
        await _async_walk_nested(walk, default, f"{path}/default")
    else:
        row["choose"] = "none"


async def _async_step_repeat(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk the rounds of a loop, as many as a run surely takes."""
    repeat = step[CONF_REPEAT]
    steps = repeat[CONF_SEQUENCE]
    kind = next(key for key in _KINDS_OF_REPEAT if key in repeat)
    row = walk.add({"path": path, "repeat": kind, "times": None, "walked": 0})

    # Until the last round is over, another one can still come.
    more_follows, walk.more_follows = walk.more_follows, True
    walk.enter_scope()
    try:
        if kind in (CONF_WHILE, CONF_UNTIL):
            await _async_repeat_by_condition(walk, repeat, path, row, kind)
            return

        items = _items(walk, repeat, path) if kind == CONF_FOR_EACH else None
        if items is not None:
            row["items"] = plain(items)
        times = _count(walk, repeat, path) if items is None else len(items)
        row["times"] = times
        for number in range(1, times + 1):
            _set_repeat(walk, number, times, items[number - 1] if items else None)
            await _async_walk_round(walk, steps, path, row, number)
    finally:
        walk.exit_scope()
        walk.more_follows = more_follows


async def _async_repeat_by_condition(
    walk: Walk, repeat: dict[str, Any], path: str, row: dict[str, Any], kind: str
) -> None:
    """Walk the rounds of a loop that goes on for as long as its conditions say.

    One that goes wrong ends the loop, both for `while` and for `until`.
    """
    for number in count(1):
        _set_repeat(walk, number)
        if kind == CONF_WHILE and not await _async_holds(walk, repeat, path, row, kind):
            row["times"] = number - 1
            return

        await _async_walk_round(walk, repeat[CONF_SEQUENCE], path, row, number)
        if kind == CONF_UNTIL and await _async_holds(walk, repeat, path, row, kind):
            row["times"] = number
            return


async def _async_holds(
    walk: Walk, repeat: dict[str, Any], path: str, row: dict[str, Any], kind: str
) -> bool:
    """Return what the conditions of a loop say now.

    The row keeps what they said last: that is what ended the loop, or what
    is not known.
    """
    checked = await async_check_conditions(
        walk.hass, walk.taint, walk.variables, repeat[kind], f"{path}/repeat/{kind}"
    )
    row["checked"] = checked.rows
    if checked.result is None:
        raise Ended(CANNOT_TELL, at=path, why=checked.why)
    if kind == CONF_UNTIL and checked.rows and "error" in checked.rows[-1]:
        return True
    return checked.result


async def _async_walk_round(
    walk: Walk,
    steps: list[dict[str, Any]],
    path: str,
    row: dict[str, Any],
    number: int,
) -> None:
    """Walk one round of a loop, unless the walk followed it for long enough."""
    if walk.followed_enough():
        raise Ended(CANNOT_TELL, at=path, why=why("too_many_rounds", rounds=number - 1))

    # A round with nothing in it lets the rest of Home Assistant go on too.
    await asyncio.sleep(0)
    row["walked"] = number
    with walk.in_round(number):
        walk.count()
        await _async_walk_nested(
            walk, steps, f"{path}/repeat/sequence", "ends_this_round"
        )


def _set_repeat(walk: Walk, number: int, times: int = 0, item: Any = None) -> None:
    """Set the `repeat` variable of a round, with the keys Home Assistant gives it."""
    repeat: dict[str, Any] = {"first": number == 1, "index": number}
    if times:
        repeat["last"] = number == times
    if isinstance(item, Unknown):
        # It can be nothing, and then Home Assistant leaves it out.
        item = Unknown("repeat.item", item.because, maybe_missing=True)
    if item is not None:
        repeat["item"] = item
    walk.variables.define_local(CONF_REPEAT, repeat)


def _count(walk: Walk, repeat: dict[str, Any], path: str) -> int:
    """Return how many rounds a loop with a count takes."""
    written = repeat[CONF_COUNT]
    if not isinstance(written, Template):
        return written

    rendered = _render_rounds(walk, written, path)
    no_number = why("count_no_number", value=str(rendered))
    try:
        return max(int(rendered), 0)
    except ValueError:
        raise StepError(no_number, stops_always=True, kind=ABORTS) from None
    except TypeError, OverflowError:
        # Nothing at all, or a list. Home Assistant does not expect these, so
        # they go wrong further than this script.
        raise StepError(no_number, stops_always=True, kind=UNEXPECTED) from None


def _items(walk: Walk, repeat: dict[str, Any], path: str) -> list[Any]:
    """Return what a loop goes over, one for each round.

    Written as a list, how many there are is known, also when one of them is
    not.
    """
    written = repeat[CONF_FOR_EACH]
    if isinstance(written, list):
        try:
            return [render_in_parts(walk, item, "repeat.item") for item in written]
        except TemplateError as err:
            raise StepError(
                of_home_assistant(err), stops_always=True, kind=ABORTS
            ) from None

    rendered = _render_rounds(walk, written, path)
    if not isinstance(rendered, list):
        raise StepError(why("items_no_list"), stops_always=True, kind=ABORTS)
    return rendered


def _render_rounds(walk: Walk, written: Any, path: str) -> Any:
    """Return what says how many rounds a loop takes, rendered."""
    because = why("drawn") if uses_random(written) else None
    try:
        if because is None:
            return render(walk.taint, written, walk.variables)
    except NotKnown as err:
        because = err.why
    except TemplateError as err:
        raise StepError(
            of_home_assistant(err), stops_always=True, kind=ABORTS
        ) from None
    raise Ended(CANNOT_TELL, at=path, why=why("rounds_unknown", because=because))


async def _async_step_sequence(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Walk the steps of a sequence step."""
    await _async_walk_nested(walk, step[CONF_SEQUENCE], f"{path}/sequence")


async def _async_step_stop(walk: Walk, step: dict[str, Any], path: str) -> None:
    """End the run, as finished or with an error."""
    message = step[CONF_STOP]
    walk.add({"path": path, "stop": message})
    if step.get(CONF_ERROR, False):
        raise Ended(
            ERROR,
            kind=ABORTS,
            at=path,
            error=why("stop_with_error", message=message),
        )

    response = None
    details: dict[str, Any] = {"at": path, "stop": message}
    if (response_variable := step.get(CONF_RESPONSE_VARIABLE)) is not None:
        response = walk.variables.get(response_variable)
        if isinstance(response, Unknown) and response.maybe_missing:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why=why("response_may_be_missing", because=response.reason),
            )
        if response_variable in walk.variables:
            details["response"] = plain(walk.variables[response_variable])
        else:
            raise Ended(
                ERROR,
                kind=ABORTS,
                at=path,
                error=why("response_not_defined", name=response_variable),
            )
    end = Ended(STOPPED, **details)
    end.response = response
    raise end


async def _async_step_set_conversation_response(
    walk: Walk, step: dict[str, Any], path: str
) -> None:
    """Set what a conversation answers, rendered as text."""
    response = step[CONF_SET_CONVERSATION_RESPONSE]
    row: dict[str, Any] = {"path": path}
    walk.add(row)
    if response is None:
        row["conversation_response"] = None
        return

    try:
        row["conversation_response"] = render(
            walk.taint, response, walk.variables, parse_result=False
        )
    except NotKnown as err:
        walk.may_go_wrong.append(err.why)
        row["conversation_response"] = not_said(err.why)
    except TemplateError as err:
        raise StepError(of_home_assistant(err), stops_always=True) from None


async def _async_step_event(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Tell which event the step fires, and with what, and fire nothing.

    Home Assistant fires it on every run, also when its data does not
    render: it logs that, and goes on with the data that did. An event
    changes no state by itself. What changes one is whoever listens for it,
    and what that is, Spook cannot follow: then nothing of the house is
    known anymore. The recorder and the like listen to every event at once,
    and do not count: they change nothing in the house.
    """
    event = step[CONF_EVENT]
    row: dict[str, Any] = {"path": path, "event": event, "verdict": EVERY_RUN}
    walk.add(row)
    walk.changes = True

    data: dict[str, Any] = {}
    errors: list[Why] = []
    not_known: Why | None = None
    for key in (CONF_EVENT_DATA, CONF_EVENT_DATA_TEMPLATE):
        if key not in step:
            continue
        if uses_random(step[key]):
            not_known = not_known or why("drawn")
            continue
        try:
            data.update(render(walk.taint, step[key], walk.variables))
        except NotKnown as err:
            not_known = not_known or err.why
        except TemplateError as err:
            errors.append(of_home_assistant(err))

    if not_known is not None:
        walk.may_go_wrong.append(not_known)
        row["data"] = not_said(not_known)
    elif data:
        row["data"] = plain(data)
    if errors:
        row["template_errors"] = errors

    if walk.hass.bus.async_listeners().get(event):
        fires = why("step_fires", step=path, event=event)
        walk.taint.add_everything(fires)
        walk.note_beside(path, listened=fires)


# The step kinds the walk takes, by Home Assistant's own names for them.
WALKED: Final[dict[str, Callable[[Walk, dict[str, Any], str], Awaitable[None]]]] = {
    cv.SCRIPT_ACTION_CALL_SERVICE: _async_step_call,
    cv.SCRIPT_ACTION_CHECK_CONDITION: _async_step_condition,
    cv.SCRIPT_ACTION_CHOOSE: _async_step_choose,
    cv.SCRIPT_ACTION_DELAY: async_step_delay,
    cv.SCRIPT_ACTION_IF: _async_step_if,
    cv.SCRIPT_ACTION_REPEAT: _async_step_repeat,
    cv.SCRIPT_ACTION_SEQUENCE: _async_step_sequence,
    cv.SCRIPT_ACTION_SET_CONVERSATION_RESPONSE: _async_step_set_conversation_response,
    cv.SCRIPT_ACTION_STOP: _async_step_stop,
    cv.SCRIPT_ACTION_VARIABLES: _async_step_variables,
    cv.SCRIPT_ACTION_WAIT_FOR_TRIGGER: async_step_wait_for_trigger,
    cv.SCRIPT_ACTION_WAIT_TEMPLATE: async_step_wait_template,
}

# And the ones it takes for the editor only: an agent is still told that the
# walk stops there.
WALKED_FOR_THE_EDITOR: Final = {cv.SCRIPT_ACTION_FIRE_EVENT: _async_step_event}

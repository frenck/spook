"""Spook - Your homie. The steps that wait: a delay, a wait template, a trigger.

A run that waits comes back to a house that may have changed, and at a time
that is not now. So after a wait that takes time, the walk knows neither:
every later read of a state, or of the clock, is unknown. The steps that do
not read them stay known, and the walk goes on.

What a run puts in the `wait` variable, Spook puts there too, the same
keys, read off Home Assistant's `_async_step_wait_template` and
`_async_step_wait_for_trigger`. A value only the wait itself would give,
like how much of the timeout was left, is unknown.

Nothing here sets up a trigger or a timer. A wait for a trigger is reported
as written.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import probatio

from homeassistant.const import (
    CONF_CONTINUE_ON_TIMEOUT,
    CONF_DELAY,
    CONF_ENABLED,
    CONF_PLATFORM,
    CONF_TIMEOUT,
    CONF_TRIGGER,
    CONF_VARIABLES,
    CONF_WAIT_FOR_TRIGGER,
    CONF_WAIT_TEMPLATE,
)
from homeassistant.exceptions import TemplateError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.template import Template

from .plain import plain
from .reading import NotKnown, on_its_own, render, uses_random
from .unknown import Unknown, noticing_unknown_reads, surely_there, unknown_reads
from .walk import ABORTS, BAD_CONDITION, CANNOT_TELL, Ended, StepError
from .why import of_home_assistant, why

if TYPE_CHECKING:
    from .walk import Walk


def _seconds(walk: Walk, step: dict[str, Any], key: str, path: str) -> float:
    """Return how long a delay or a timeout is, in seconds, as a run renders it.

    The way Home Assistant does: the whole of it rendered, then read as a
    positive time period. One that does not render or read aborts the run,
    also with continue_on_error.
    """
    value = step[key]
    if uses_random(value):
        raise Ended(CANNOT_TELL, at=path, why=why("duration_drawn", key=key))

    try:
        return cv.positive_time_period(
            render(walk.taint, value, walk.variables)
        ).total_seconds()
    except NotKnown as err:
        raise Ended(
            CANNOT_TELL, at=path, why=why("duration_unknown", key=key, because=err.why)
        ) from None
    except (TemplateError, probatio.Invalid) as err:
        message = why("no_time_period", key=key, because=of_home_assistant(err))
        raise StepError(message, stops_always=True, kind=ABORTS) from None


def time_passes(walk: Walk, path: str) -> None:
    """Note that the run waits here: the house and the clock move on."""
    waits = why("step_waits", step=path)
    walk.taint.add_everything(waits, acts=False)
    walk.taint.add_time(waits)


def _timeout(
    walk: Walk, step: dict[str, Any], path: str, row: dict[str, Any]
) -> float | None:
    """Return the timeout of a wait in seconds, or None, and put it on the row."""
    if CONF_TIMEOUT not in step:
        return None

    timeout = _seconds(walk, step, CONF_TIMEOUT, path)
    row["timeout"] = timeout
    row[CONF_CONTINUE_ON_TIMEOUT] = step.get(CONF_CONTINUE_ON_TIMEOUT, True)
    return timeout


def _end_if_it_may_time_out(
    step: dict[str, Any], path: str, timeout: float | None
) -> None:
    """End the walk when a wait that may time out would end the run then.

    Whether it times out depends on what happens meanwhile, so whether the
    run goes on after it is not known.
    """
    if timeout is None or step.get(CONF_CONTINUE_ON_TIMEOUT, True):
        return
    raise Ended(CANNOT_TELL, at=path, why=why("may_time_out"))


def _times_out(walk: Walk, step: dict[str, Any], wait: dict[str, Any]) -> None:
    """Time out a wait, the way Home Assistant does.

    When the step says not to go on, Home Assistant aborts the run, also
    with continue_on_error.
    """
    wait["remaining"] = 0.0
    walk.variables.assign_parallel_protected("wait", wait)
    if not step.get(CONF_CONTINUE_ON_TIMEOUT, True):
        raise StepError(why("timed_out"), stops_always=True, kind=ABORTS)


async def async_step_delay(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Wait for a while: no time at all is nothing, any other taints the rest."""
    seconds = _seconds(walk, step, CONF_DELAY, path)
    walk.add({"path": path, "delay": seconds, "waits": bool(seconds)})

    # Home Assistant goes on right away after a delay of 0.
    if seconds:
        time_passes(walk, path)


def _true_now(walk: Walk, template: Template, row: dict[str, Any]) -> bool | None:
    """Return whether a wait template is true now, or None, the way a run checks it.

    Home Assistant renders it as text and holds it to "true", as a template
    condition does. One that fails to render ends the run.
    """
    if uses_random(template):
        row["unknown"] = why("wait_draws")
        return None

    try:
        rendered = render(walk.taint, template, walk.variables, parse_result=False)
    except NotKnown as err:
        row["unknown"] = err.why
        return None
    except TemplateError as err:
        raise StepError(
            of_home_assistant(err), stops_always=True, kind=BAD_CONDITION
        ) from None
    return str(rendered).lower() == "true"


async def async_step_wait_template(walk: Walk, step: dict[str, Any], path: str) -> None:
    """Wait until a template is true, which it may be already."""
    row: dict[str, Any] = {"path": path}
    walk.add(row)

    timeout = _timeout(walk, step, path, row)

    # Home Assistant sets `wait` before it checks the template, so a
    # template that reads `wait` reads this one, not the one before.
    wait: dict[str, Any] = {"remaining": timeout, "completed": False}
    walk.variables.assign_parallel_protected("wait", wait)

    template = step[CONF_WAIT_TEMPLATE]
    true_now = _true_now(walk, template, row)
    row["true_now"] = true_now

    # Already true: a run goes on at once, with the timeout left whole.
    if true_now:
        row["waits"] = False
        wait["completed"] = True
        return

    if timeout == 0:
        row["waits"] = False
        if true_now is None:
            # Passed or timed out at once: nothing is left of a timeout of 0
            # either way, only which of the two is not known.
            wait["completed"] = Unknown("wait.completed", row["unknown"])
            if not step.get(CONF_CONTINUE_ON_TIMEOUT, True):
                raise Ended(
                    CANNOT_TELL,
                    at=path,
                    why=why("times_out_unknown", because=row["unknown"]),
                )
        # No time passes, so nothing is tainted.
        _times_out(walk, step, wait)
        return

    row["waits"] = True if true_now is False else None
    if true_now is False and _never_changes(walk, template):
        _waits_for_nothing(walk, step, path, timeout, wait)
        return
    _end_if_it_may_time_out(step, path, timeout)
    time_passes(walk, path)

    if timeout is None:
        # Without a timeout, a run only goes on once it is true.
        wait["completed"] = True
    else:
        wait["remaining"] = Unknown("wait.remaining", why("wait_for_the_house"))
        wait["completed"] = Unknown("wait.completed", why("wait_for_the_house"))


def _never_changes(walk: Walk, template: Template) -> bool:
    """Return whether a template reads nothing that could change while it waits.

    Home Assistant checks a wait template again only when a state it reads
    changes, or the clock it reads moves on. One that reads neither, and
    no value Spook lacks, renders the same forever.
    """
    if unknown_reads(template, walk.variables):
        return False

    with noticing_unknown_reads() as touched:
        info = on_its_own(template.async_render_to_info, walk.variables)
    if touched:
        return False
    return not (info.entities or info.domains or info.all_states or info.has_time)


def _waits_for_nothing(
    walk: Walk,
    step: dict[str, Any],
    path: str,
    timeout: float | None,
    wait: dict[str, Any],
) -> None:
    """Wait on a template that is false and stays false: until the timeout, if any."""
    if timeout is None:
        raise Ended(CANNOT_TELL, at=path, why=why("waits_forever"))

    # It surely times out, after the whole timeout.
    time_passes(walk, path)
    _times_out(walk, step, wait)


def as_written(value: Any) -> Any:
    """Return part of a trigger the way it is written, templates as their text."""
    if isinstance(value, Template):
        return value.template
    # Variables are validated into an object that holds them as written.
    if hasattr(value, "as_dict"):
        return as_written(value.as_dict())
    if isinstance(value, dict):
        return {str(key): as_written(inner) for key, inner in value.items()}
    if isinstance(value, (list, tuple)):
        return [as_written(inner) for inner in value]
    return plain(value)


async def async_step_wait_for_trigger(
    walk: Walk, step: dict[str, Any], path: str
) -> None:
    """Wait for something to happen, which nothing in the house now says."""
    # Validation writes `trigger` as `platform`; the row says it as written.
    triggers = [
        {
            (CONF_TRIGGER if key == CONF_PLATFORM else key): value
            for key, value in trigger.items()
        }
        for trigger in step[CONF_WAIT_FOR_TRIGGER]
    ]
    row: dict[str, Any] = {"path": path, "wait_for_trigger": as_written(triggers)}
    walk.add(row)

    timeout = _timeout(walk, step, path, row)
    wait: dict[str, Any] = {"remaining": timeout, "completed": False, "trigger": None}

    # A timeout of 0 times out before any trigger is set up.
    if timeout == 0:
        row["waits"] = False
        _times_out(walk, step, wait)
        return

    row["waits"] = True
    _end_if_it_may_time_out(step, path, timeout)
    time_passes(walk, path)

    # Whether it went on because something happened, or the timeout ran
    # out, or no trigger could be set up at all, only the wait itself tells.
    # Without a timeout, nothing is left of one either way.
    wait = {
        key: Unknown(f"wait.{key}", why("wait_for_something"))
        for key in ("remaining", "completed", "trigger")
    }
    if timeout is None:
        wait["remaining"] = None
    walk.variables.assign_parallel_protected("wait", wait)

    # A trigger that fires hands its own variables on to the run. Whether
    # one fired, and which, only the wait tells: a variable that was not
    # there for sure before may still not be.
    for name in set_by_triggers(step[CONF_WAIT_FOR_TRIGGER]):
        walk.variables[name] = Unknown(
            name,
            why("set_by_a_waited_trigger", step=path),
            maybe_missing=not surely_there(walk.variables, name),
        )


def set_by_triggers(triggers: list[dict[str, Any]]) -> list[str]:
    """Return the names of the variables the triggers of a wait set, if they fire.

    A trigger with a templated `enabled` may be set up, so it counts. Its
    own `trigger` is not handed on: Home Assistant puts that in `wait`.
    """
    names: list[str] = []
    for trigger in triggers:
        if trigger.get(CONF_ENABLED, True) is False:
            continue
        variables = trigger.get(CONF_VARIABLES)
        if variables is None:
            continue
        declared = variables.as_dict() if hasattr(variables, "as_dict") else variables
        names.extend(
            name for name in declared if name != "trigger" and name not in names
        )
    return names

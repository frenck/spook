"""Spook - Your homie. The scripts a run calls, walked as part of it.

Called by its name, like `script.wake_up`, a script is part of the run: the
step waits until the script is done, and goes on with its response. Started
with `script.turn_on`, it runs beside whatever comes next. What it does is
told then as well, from how the house is when it starts. But who of the two is
first from there on, nobody knows. So what one of them changes, the other does
not know anymore.

The path of a step in a script starts with that of the step that calls it,
like `action/2/script.wake_up/sequence/0`. Whatever is before the name of the
last script is not in that script.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import (
    ATTR_MODE,
    CONF_CONTINUE_ON_ERROR,
    CONF_RESPONSE_VARIABLE,
    CONF_SEQUENCE,
    CONF_TARGET,
    CONF_VARIABLES,
    STATE_ON,
)
from homeassistant.exceptions import TemplateError
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.script_variables import ScriptRunVariables

from .assume import at_step, note_compared, state_of
from .plain import plain
from .prepare import DATA_KEYS, action_if_known, check_known, render_call
from .reading import NotKnown, uses_random
from .unknown import NO_CONTEXT, Unknown, surely_there
from .validated import DryRunError, async_validated
from .variables import render_in_parts, render_variables, this_of
from .verdicts import ALREADY, EVERY_RUN, unknown
from .waits import time_passes
from .walk import (
    ABORTS,
    CANNOT_TELL,
    CONDITION_FAILED,
    ERROR,
    FINISHED,
    UNEXPECTED,
    Ended,
    StepError,
    Stop,
)
from .why import of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from homeassistant.components.script.entity import BaseScriptEntity
    from homeassistant.core import HomeAssistant

    from .calls import Start
    from .walk import Walk
    from .why import Why

    type WalkSteps = Callable[[Walk, list[dict[str, Any]], str], Awaitable[None]]

# How deep scripts can call each other before the walk stops.
_DEEPEST: Final = 10

# What `script.turn_on` hands to the scripts, among its data.
_FIELDS: Final = "variables"

# How a script deals with being called while it runs.
_SINGLE: Final = "single"
_QUEUED: Final = "queued"
_RESTART: Final = "restart"


@dataclass(frozen=True, slots=True)
class _Called:
    """One script that a step calls, and what with."""

    path: str
    entity: BaseScriptEntity
    fields: dict[str, Any]
    #: What the step says of it, filled in along the way.
    row: dict[str, Any]

    @property
    def entity_id(self) -> str:
        """Return the entity of the script."""
        return self.entity.entity_id

    @property
    def inside(self) -> str:
        """Return the path of what is in the script."""
        return f"{self.path}/{self.entity_id}"


def _scripts(hass: HomeAssistant) -> dict[str, BaseScriptEntity]:
    """Return the scripts Home Assistant has, by entity ID."""
    component = hass.data.get(DATA_INSTANCES, {}).get(SCRIPT_DOMAIN)
    if component is None:
        return {}
    return {
        entity.entity_id: entity for entity in component.entities if entity.available
    }


def called_script(walk: Walk, config: dict[str, Any]) -> BaseScriptEntity | None:
    """Return the script a step calls by its name, None for any other call.

    The name of the action is the key of the script. Its entity can have
    another name.
    """
    domain, _, key = (action_if_known(walk, config) or "").lower().partition(".")
    if domain != SCRIPT_DOMAIN or not walk.hass.services.has_service(domain, key):
        return None
    return next(
        (
            entity
            for entity in _scripts(walk.hass).values()
            if entity.unique_id == key and entity.raw_config is not None
        ),
        None,
    )


async def async_call_script(
    walk: Walk,
    config: dict[str, Any],
    path: str,
    entity: BaseScriptEntity,
    walk_steps: WalkSteps,
) -> None:
    """Walk a script that a step calls and waits for."""
    row = walk.add({"path": path})
    fields = _fields(walk, config, path, entity)
    row["call"] = f"{SCRIPT_DOMAIN}.{entity.unique_id}"
    if fields:
        row["data"] = plain(fields)
    if uses_random(config):
        row["random"] = True
        walk.unsure.append(why("template_draws"))
    if config.get(CONF_CONTINUE_ON_ERROR):
        row["note"] = why("error_passed_over")

    steps_before = len(walk.steps)
    called = _Called(path, entity, fields, row)
    end = await _async_run(walk, called, walk_steps)
    if end is not None and end.how == ERROR and end.kind != ABORTS:
        # What goes wrong in there goes wrong for this step as well.
        passes = end.recoverable or (
            end.kind == UNEXPECTED and config.get(CONF_CONTINUE_ON_ERROR, False)
        )
        raise StepError(end.details["error"], stops_always=not passes, kind=end.kind)

    if response_variable := config.get(CONF_RESPONSE_VARIABLE):
        _set_response(walk, response_variable, called, end, steps_before)


def _set_response(
    walk: Walk, name: str, called: _Called, end: Ended | None, steps_before: int
) -> None:
    """Set the variable that takes the response of a script."""
    response = None if end is None else end.response
    calls = any("call" in row for row in walk.steps[steps_before:])
    if walk.errors_pass and calls and not surely_there(walk.variables, name):
        # A call in there can fail, and then the run goes on without it.
        response = Unknown(
            name, why("response_if_any", step=called.path), maybe_missing=True
        )
    elif walk.errors_pass and calls:
        response = Unknown(name, why("response", step=called.path))
    elif isinstance(response, Unknown):
        # Home Assistant only takes a mapping, and this can be anything.
        walk.may_go_wrong.append(response.reason)
    elif response and not isinstance(response, dict):
        raise StepError(
            why("script_response_no_mapping", entity_id=called.entity_id),
            stops_always=False,
        )
    walk.variables[name] = {} if _is_nothing(response) else response


def _is_nothing(response: Any) -> bool:
    """Return whether a script responds with nothing, which reads as empty."""
    return not isinstance(response, Unknown) and not response


async def async_start_scripts(
    walk: Walk,
    config: dict[str, Any],
    path: str,
    start: Start,
    walk_steps: WalkSteps,
) -> None:
    """Walk the scripts that a step starts, each beside what comes after it."""
    row = walk.steps[-1]
    scripts = _scripts(walk.hass)
    starts = [entity_id for entity_id, passed in start.reached.items() if not passed]
    if not all(
        entity_id in scripts and scripts[entity_id].raw_config is not None
        for entity_id in starts
    ):
        raise Ended(
            CANNOT_TELL, at=path, why=why("runs_something_else", action=row["call"])
        )

    fields = _fields_to_start_with(walk, config, start)
    row["entities"] = {
        entity_id: _passed_by(walk, path, entity_id, verdict)
        for entity_id, verdict in start.reached.items()
        if verdict is not None
    }

    more_follows = walk.more_follows
    for number, entity_id in enumerate(starts, 1):
        called = _Called(path, scripts[entity_id], fields, row)
        walk.more_follows = more_follows or number < len(starts)
        try:
            runs = await _async_run_beside(walk, called, walk_steps)
        finally:
            walk.more_follows = more_follows
        row["entities"][entity_id] = EVERY_RUN if runs else ALREADY


def _passed_by(walk: Walk, path: str, entity_id: str, verdict: Any) -> Any:
    """Return what the step says of a script that is not there to start."""
    if (changed := walk.taint.read([entity_id])) is None:
        return verdict
    # It may be back by then, and nobody knows what it does.
    walk.unsure.append(changed)
    walk.note_beside(path, hands_over=changed)
    return unknown(changed)


def _fields(
    walk: Walk, config: dict[str, Any], path: str, entity: BaseScriptEntity
) -> dict[str, Any]:
    """Return what a script is called with: its data, and whatever it aims at.

    A script takes any name as a field, `entity_id` too. One that is not known
    is unknown in the script.
    """
    known = dict(config)
    not_known: dict[str, Any] = {}
    for part in (*DATA_KEYS, CONF_TARGET):
        written = config.get(part)
        if not isinstance(written, dict) or not all(
            isinstance(key, str) for key in written
        ):
            _end_if_not_known(walk, written, path, entity)
            continue

        known[part] = {}
        for key, value in written.items():
            try:
                check_known(walk, value)
            except NotKnown:
                try:
                    not_known[key] = render_in_parts(walk, value, key)
                except TemplateError as err:
                    raise StepError(
                        of_home_assistant(err), stops_always=False
                    ) from None
            else:
                known[part][key] = value
                not_known.pop(key, None)

    params = render_call(walk, known, path)
    return {**params["service_data"], **params["target"], **not_known}


def _end_if_not_known(
    walk: Walk, written: Any, path: str, entity: BaseScriptEntity
) -> None:
    """End the walk when even the names of the fields are not known."""
    try:
        check_known(walk, written)
    except NotKnown as err:
        action = f"{SCRIPT_DOMAIN}.{entity.unique_id}"
        walk.note_beside(path, action=action, because=err.why)
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=why(
                "script_fields_unknown", entity_id=entity.entity_id, because=err.why
            ),
        ) from None


def _fields_to_start_with(
    walk: Walk, config: dict[str, Any], start: Start
) -> dict[str, Any] | Unknown:
    """Return what `script.turn_on` hands to the scripts it starts."""
    if start.data is not None:
        return start.data.get(_FIELDS) or {}

    fields: Any = {}
    for part in DATA_KEYS:
        written = config.get(part) or {}
        if _FIELDS in written:
            try:
                fields = render_in_parts(walk, written[_FIELDS], _FIELDS)
            except TemplateError as err:
                raise StepError(of_home_assistant(err), stops_always=False) from None
    return fields


async def _async_run_beside(walk: Walk, called: _Called, walk_steps: WalkSteps) -> bool:
    """Walk one script that nobody waits for, and return whether it runs at all.

    It starts from what is known now. What it changes, whatever goes on beside
    it does not know anymore, and the other way around.
    """
    may_change = why("step_starts", step=called.path, entity_id=called.entity_id)
    known, walk.taint = walk.taint, walk.taint.beside()
    others, in_background = walk.beside_others, walk.in_background
    shown = dict(walk.notifications)
    errors_pass, walk.errors_pass = walk.errors_pass, 0
    walk.in_background = True
    walk.beside_others = (
        why("step_goes_on", step=called.path) if walk.more_follows else None
    )

    try:
        runs = await _async_run(walk, called, walk_steps) is not None
    except Ended as end:
        runs = True
        rounds = tuple(end.details.get("rounds", ()))
        walk.stops.append(Stop(end.details["at"], rounds, len(walk.steps), called.path))
        walk.unsure.append(end.details["why"])
        known.add_everything(may_change)
    finally:
        known.add_from(walk.taint)
        walk.taint = known
        walk.in_background, walk.beside_others = in_background, others
        walk.errors_pass = errors_pass

    for notification_id, now in list(walk.notifications.items()):
        if notification_id not in shown or shown[notification_id] != now:
            walk.notifications[notification_id] = {"unsure": may_change}

    if runs:
        walk.started[called.entity_id] += 1
    if walk.may_be_turned_off and walk.more_follows and not walk.in_background:
        raise Ended(
            CANNOT_TELL,
            at=called.path,
            why=why("script_turns_this_off", entity_id=called.entity_id),
        )
    return runs


async def _async_run(
    walk: Walk, called: _Called, walk_steps: WalkSteps
) -> Ended | None:
    """Walk a script, and return how it ends, None when it does not start.

    Raises `Ended` when that is the end of what called it as well, or when
    Spook cannot tell on in there.
    """
    runs: dict[str, Any] = {"entity_id": called.entity_id}
    called.row.setdefault("runs", []).append(runs)
    try:
        _end_if_too_deep(walk, called)
        if (not_started := _why_not_started(walk, called)) is not None:
            runs["not_started"] = not_started
            return None
        end = await _async_until_it_ends(walk, called, walk_steps)
    except Ended as stop:
        # The walk never got into it, so it can do anything.
        walk.note_beside(called.path, hands_over=stop.details["why"])
        runs |= {"ends": stop.how, **stop.details}
        raise

    runs |= {"ends": end.how, **end.details}
    if end.how == CONDITION_FAILED:
        walk.steps[-1]["ends"] = why("ends_this_script")
    if end.how == CANNOT_TELL or end.whole_run:
        raise end
    return end


async def _async_until_it_ends(
    walk: Walk, called: _Called, walk_steps: WalkSteps
) -> Ended:
    """Walk a script that runs now, and return how it ends."""
    entity_id = called.entity_id
    waits_its_turn = _waits_its_turn(walk, called)
    if isinstance(called.fields, Unknown):
        raise Ended(
            CANNOT_TELL,
            at=called.path,
            why=why(
                "script_fields_unknown",
                entity_id=entity_id,
                because=called.fields.because,
            ),
        )

    validated = await _async_loaded(walk, called)
    # What the script says of itself, it says before it runs.
    this: Any = this_of(state_of(walk.hass, entity_id))
    if (changed := walk.taint.read([entity_id])) is not None:
        this = Unknown("this", changed)
    walk.taint.add(walk.hass, [entity_id], why("step_runs", step=called.path))

    scope: dict[str, Any] = {"this": this, **called.fields}
    if own := validated.get(CONF_VARIABLES):
        at = f"{called.inside}/{CONF_VARIABLES}"
        try:
            with at_step(at):
                render_variables(walk, own.as_dict(), scope, skip_given=True)
        except StepError as err:
            return Ended(ERROR, at=at, error=err.message)
    if waits_its_turn:
        called.row["runs"][-1]["waits"] = True
        time_passes(walk, called.path)

    around = walk.variables, walk.scripts, walk.errors_pass, walk.more_follows
    walk.variables = ScriptRunVariables.create_top_level(scope)
    walk.variables["context"] = NO_CONTEXT
    walk.scripts = (*walk.scripts, entity_id)
    walk.errors_pass = 0
    start = f"{called.inside}/{CONF_SEQUENCE}"
    walk.entered[start] = validated[CONF_SEQUENCE]
    try:
        await walk_steps(walk, validated[CONF_SEQUENCE], start)
    except Ended as end:
        return end
    finally:
        walk.variables, walk.scripts, walk.errors_pass, walk.more_follows = around
    return Ended(FINISHED)


def _end_if_too_deep(walk: Walk, called: _Called) -> None:
    """End the walk at a script that goes round in circles, or on and on."""
    entity_id = called.entity_id
    because: Why | None = None
    if entity_id in walk.scripts:
        because = why("script_calls_itself", entity_id=entity_id)
    elif len(walk.scripts) > _DEEPEST:
        because = why("scripts_too_deep", entity_id=entity_id, depth=_DEEPEST)
    elif walk.followed_enough():
        because = why("too_many_steps", entity_id=entity_id)
    if because is not None:
        raise Ended(CANNOT_TELL, at=called.path, why=because)


def _runs_already(walk: Walk, entity_id: str) -> tuple[int, Why | None]:
    """Return how often a script runs now, and why that may be otherwise by then.

    A script this run called, and waited for, is done.
    """
    state = state_of(walk.hass, entity_id)
    running = 0
    if state is not None:
        note_compared(state)
        if state.state == STATE_ON:
            running = state.attributes.get("current") or 1

    changed = walk.taint.read([entity_id])
    if (
        changed is not None
        and entity_id not in walk.started
        and changed.facts["because"].code == "step_runs"
    ):
        changed = None
    return running, changed


def _why_not_started(walk: Walk, called: _Called) -> Why | None:
    """Return why a script does not run when it is called now, None when it does.

    Ends the walk when it may be running already, and does nothing then.
    """
    entity_id = called.entity_id
    mode, most = _mode(walk, called)
    running, changed = _runs_already(walk, entity_id)
    if changed is None:
        if running and (mode == _SINGLE or (mode != _RESTART and running >= most)):
            return why("script_runs_already", entity_id=entity_id, mode=mode)
        return None

    started = walk.started[entity_id]
    if mode == _RESTART and not started:
        return None
    # When there is room for another one beside what ran at the start, and what
    # this run started, only something else can be in the way. That is as sure
    # as anything after a wait.
    because = why("script_may_run_already", entity_id=entity_id, because=changed)
    if mode != _RESTART and running + started >= most:
        raise Ended(CANNOT_TELL, at=called.path, why=because)
    walk.unsure.append(because)
    return None


def _waits_its_turn(walk: Walk, called: _Called) -> bool:
    """Return whether a script first waits for the ones before it to be done."""
    mode, _most = _mode(walk, called)
    running, changed = _runs_already(walk, called.entity_id)
    return mode == _QUEUED and (bool(running) or changed is not None)


def _mode(walk: Walk, called: _Called) -> tuple[str, int]:
    """Return what a script does when it runs already, and how often it can."""
    state = state_of(walk.hass, called.entity_id)
    attributes = {} if state is None else state.attributes
    return attributes.get(ATTR_MODE, _SINGLE), attributes.get("max") or 1


async def _async_loaded(walk: Walk, called: _Called) -> dict[str, Any]:
    """Return a script the way Home Assistant has it, checked anew.

    That can be another one than what is written by now: a script that is saved
    is not always loaded yet.
    """
    entity_id = called.entity_id
    if entity_id not in walk.loaded:
        if walk.may_tell is not None and not await walk.may_tell(entity_id):
            raise Ended(
                CANNOT_TELL,
                at=called.path,
                why=why("script_not_opened", entity_id=entity_id),
            )
        config = called.entity.raw_config or {}
        try:
            walk.loaded[entity_id] = await async_validated(
                walk.hass, SCRIPT_DOMAIN, entity_id, dict(config)
            )
        except DryRunError as err:
            raise Ended(
                CANNOT_TELL,
                at=called.path,
                why=why("script_unreadable", entity_id=entity_id, because=err.why),
            ) from None
    return walk.loaded[entity_id]

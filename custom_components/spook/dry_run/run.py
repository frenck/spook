"""Spook - Your homie. Starting a dry run the way a run starts.

An automation starts with its trigger, renders its variables on top, checks
its conditions, then takes its actions. A script starts with what it was
called with, and renders its variables on top. Both in Home Assistant's
order, read off `AutomationEntity.async_trigger` and `Script.async_run`.

The configuration is always one that is validated anew, see `validated`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.const import CONF_TRIGGER_VARIABLES
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.components.script.const import CONF_FIELDS
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_MODE,
    CONF_ACTIONS,
    CONF_ALIAS,
    CONF_CONDITIONS,
    CONF_ENABLED,
    CONF_ID,
    CONF_PLATFORM,
    CONF_SEQUENCE,
    CONF_TRIGGERS,
    CONF_VARIABLES,
    STATE_OFF,
)
from homeassistant.core import State, split_entity_id
from homeassistant.exceptions import TemplateError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.script_variables import ScriptRunVariables
from homeassistant.helpers.trace import suppress_template_error_logging
from homeassistant.util import dt as dt_util

from .assume import (
    NotAssumable,
    assuming,
    assumptions,
    at_step,
    follows_the_pretended_clock,
    for_the_editor,
    state_of,
    walks_now,
)
from .conditions import async_check_conditions
from .plain import plain
from .reading import NotKnown, render
from .steps import async_walk_steps
from .unknown import NO_CONTEXT, TriggerData, Unknown
from .validated import DryRunError, async_validated
from .variables import render_variables, this_of
from .walk import (
    CANNOT_TELL,
    CONDITION_FAILED,
    ERROR,
    FINISHED,
    Ended,
    StepError,
    Stop,
    Walk,
)
from .why import in_words, of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Coroutine, Mapping
    from datetime import datetime

    from homeassistant.core import HomeAssistant

    from .why import Why

# What a run carries that a dry run does not have.
_NO_TRIGGER: Final = Unknown("trigger", why("no_trigger_given"))

# How many steps an agent reads of a walk through loops and other scripts. The
# steps somebody wrote out are all told.
_STEPS_TOLD: Final = 200

# What a run has as its trigger when somebody starts it by hand, in the place
# of one that fired.
BY_HAND: Final = "by_hand"
_TRIGGER_BY_HAND: Final = {"platform": None}

# The trigger data a person can give as a state.
_TRIGGER_STATES: Final = ("from_state", "to_state")

# The kinds of trigger that hand on the entity they watch as `entity_id`.
_PASSES_ITS_ENTITY: Final = frozenset({"calendar", "numeric_state", "state", "zone"})


async def async_dry_run(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    kind: str,
    config: dict[str, Any],
    *,
    entity_id: str | None = None,
    trigger: dict[str, Any] | None = None,
    variables: dict[str, Any] | None = None,
    skip_conditions: bool = False,
    limit: int = 50,
    assume: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return what this automation or script would do right now, run nowhere.

    `config` is the configuration as written. `assume` holds states to
    pretend, by entity ID. Raises `DryRunError` when it does not validate,
    the trigger asked for is not there, or an assumption is no state.
    """
    try:
        assumed = assumptions(hass, assume or {})
    except NotAssumable as err:
        raise DryRunError(err.why) from None

    with assuming(assumed):
        answer, walk = await async_walk(
            hass,
            kind,
            await async_validated(hass, kind, entity_id, config),
            entity_id=entity_id,
            trigger=trigger,
            variables=variables,
            skip_conditions=skip_conditions,
            limit=limit,
        )

    if walk.followed_any() and len(walk.steps) > _STEPS_TOLD:
        answer["steps"] = walk.steps[:_STEPS_TOLD]
        answer["steps_left_out"] = len(walk.steps) - _STEPS_TOLD

    if assume:
        report = assumed.report()
        answer["assume"] = report
        answer.setdefault("notes", []).extend(
            why("not_assumed", entity_id=not_found)
            for not_found in report.get("not_found", [])
        )
    return in_words(answer)


async def async_walk(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    kind: str,
    validated: dict[str, Any],
    *,
    entity_id: str | None,
    trigger: dict[str, Any] | None,
    variables: dict[str, Any] | None,
    skip_conditions: bool,
    limit: int,
    may_tell: Callable[[str], Awaitable[bool]] | None = None,
) -> tuple[dict[str, Any], Walk]:
    """Return what a validated automation or script would do, and the walk.

    In the house `assuming` says it is in. The reasons in the answer are
    still a `Why`.
    """
    state = state_of(hass, entity_id) if entity_id else None
    this = this_of(state)
    answer: dict[str, Any] = {"ran_as": entity_id or f"{kind} draft"}
    walk = Walk(
        hass,
        ScriptRunVariables.create_top_level(),
        limit,
        entity_id=entity_id,
        may_tell=may_tell,
    )
    if state is not None:
        walk.notes.extend(_notes_about_now(state, kind))

    with suppress_template_error_logging():
        if kind == AUTOMATION_DOMAIN:
            start = _async_start_automation(
                walk,
                validated,
                this,
                trigger,
                variables or {},
                skip_conditions=skip_conditions,
                answer=answer,
            )
        else:
            start = _async_start_script(walk, validated, this, variables or {}, answer)
        end = await _async_until_the_end(start)
    if end.how == CANNOT_TELL:
        walk.stops.append(
            Stop(
                end.details["at"],
                tuple(end.details.get("rounds", ())),
                len(walk.steps),
            )
        )

    answer["steps"] = walk.steps
    answer["ends"] = end.how
    answer.update(end.details)
    answer["changes_nothing"] = _changes_nothing(walk, end.how)

    # What the templates asked of the trigger that nobody gave.
    if walk.trigger is not None and walk.trigger.not_given:
        answer.setdefault("trigger", {})["not_given"] = sorted(walk.trigger.not_given)

    if walk.notes:
        answer["notes"] = walk.notes
    return answer, walk


async def _async_until_the_end(walking: Coroutine[Any, Any, None]) -> Ended:
    """Return how the walk ended: where it stopped, or finished after the last step."""
    try:
        await walking
    except Ended as end:
        return end
    return Ended(FINISHED)


def _changes_nothing(walk: Walk, how: str) -> bool | None:
    """Return whether the run, as walked, changes nothing: the idempotency answer."""
    if how == CANNOT_TELL or walk.unsure:
        return None
    return not walk.changes


def _notes_about_now(state: State, kind: str) -> list[Why]:
    """Return what about it now changes whether a real start would run at all."""
    notes: list[Why] = []
    if kind == AUTOMATION_DOMAIN and state.state == STATE_OFF:
        notes.append(why("is_off"))
    if (
        state.attributes.get("current", 0)
        and state.attributes.get(ATTR_MODE) == "single"
    ):
        notes.append(why("runs_already"))
    return notes


def _trigger_data(
    hass: HomeAssistant, validated: dict[str, Any], asked: dict[str, Any]
) -> tuple[TriggerData, dict[str, Any], list[Why]]:
    """Return the trigger of the run, its configuration, and notes about it.

    What the configuration says is filled in: its ID, its index, its alias
    and its kind, and the entity, for a kind that hands on the one entity it
    watches. Then what was given. Anything else a template asks of it is
    unknown.
    """
    triggers = validated.get(CONF_TRIGGERS, [])
    index = _trigger_index(triggers, asked)

    config = triggers[index]
    data = TriggerData(
        id=str(config.get(CONF_ID, index)),
        idx=str(index),
        alias=config.get(CONF_ALIAS),
        platform=config.get(CONF_PLATFORM),
    )
    if (entity_id := _watched_entity(hass, config)) is not None:
        data[ATTR_ENTITY_ID] = entity_id

    given = dict(asked.get("data") or {})
    for key in _TRIGGER_STATES:
        if key in given:
            given[key] = _state_from(given, key, data.get(ATTR_ENTITY_ID))
    data.update(given)

    notes = []
    if config.get(CONF_ENABLED) is False:
        notes.append(why("trigger_disabled", index=index))
    if note := _could_not_have_fired(hass, config, data):
        notes.append(note)
    return data, config, notes


def _watched_entity(hass: HomeAssistant, config: dict[str, Any]) -> str | None:
    """Return the one entity a trigger watches and hands on, or None.

    A trigger made in the editor, or by a blueprint, can name it by its
    entity registry ID; the trigger hands on the entity ID.
    """
    if config.get(CONF_PLATFORM) not in _PASSES_ITS_ENTITY:
        return None
    entity_ids = config.get(ATTR_ENTITY_ID)
    if isinstance(entity_ids, str):
        entity_ids = [entity_ids]
    if not isinstance(entity_ids, list) or len(entity_ids) != 1:
        return None
    return er.async_resolve_entity_id(er.async_get(hass), entity_ids[0])


def _start_trigger(
    walk: Walk,
    validated: dict[str, Any],
    asked: dict[str, Any] | None,
    answer: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Return the trigger asked for, with its configuration, or None."""
    if asked is None:
        return None
    if asked.get(BY_HAND):
        # Nothing fired, so there is no trigger to have variables either.
        return dict(_TRIGGER_BY_HAND), {}

    data, config, notes = _trigger_data(walk.hass, validated, asked)
    walk.trigger = data
    walk.notes.extend(notes)
    answer["trigger"] = plain(
        {key: value for key, value in data.items() if value is not None}
    )
    return data, config


def _own_trigger_variables(
    walk: Walk,
    validated: dict[str, Any],
    trigger: tuple[dict[str, Any], dict[str, Any]] | None,
) -> dict[str, Any]:
    """Return the variables a trigger of its own adds to the run.

    Home Assistant renders them with the trigger data when the trigger
    fires, and the automation's variables never overwrite them. Without a
    trigger, every name any trigger declares is unknown: which one it is,
    and so what it holds, nobody said.
    """
    if trigger is None:
        return {
            name: Unknown(name, why("set_by_a_trigger"))
            for config in validated.get(CONF_TRIGGERS, [])
            for name in _declared(config.get(CONF_VARIABLES))
        }

    data, config = trigger
    if not (declared := _declared(config.get(CONF_VARIABLES))):
        return {}
    path = f"trigger/{data['idx']}/variables"
    try:
        with at_step(path):
            return render_variables(walk, declared, {"trigger": data}, skip_given=True)
    except StepError as err:
        raise Ended(ERROR, at=path, error=err.message) from None


def _declared(variables: Any) -> dict[str, Any]:
    """Return variables as written, from a validated configuration."""
    if variables is None:
        return {}
    return (
        dict(variables.as_dict()) if hasattr(variables, "as_dict") else dict(variables)
    )


def _trigger_index(triggers: list[dict[str, Any]], asked: dict[str, Any]) -> int:
    """Return the index of the trigger asked for, by its index or its ID."""
    index = asked.get("index")
    if index is None and (trigger_id := asked.get("id")) is not None:
        index = next(
            (
                number
                for number, config in enumerate(triggers)
                if str(config.get(CONF_ID, number)) == str(trigger_id)
            ),
            None,
        )
        if index is None:
            raise DryRunError(why("no_trigger_with_id", id=trigger_id))

    if index is None:
        raise DryRunError(why("which_trigger"))
    if not 0 <= index < len(triggers):
        raise DryRunError(why("no_trigger_at", count=len(triggers), index=index))
    return index


def _state_from(given: dict[str, Any], key: str, entity_id: Any) -> State | None:
    """Return a state given as its state, or as {state, attributes}, as a state."""
    value = given[key]
    if value is None:
        return None

    entity_id = given.get(ATTR_ENTITY_ID, entity_id)
    if not isinstance(entity_id, str):
        raise DryRunError(why("which_entity", key=key))
    if not isinstance(value, dict):
        return State(entity_id, str(value), last_reported=walks_now())

    # Without them, the state is of the moment of the walk: a trigger that
    # just fired.
    moments: dict[str, datetime] = {}
    for moment in ("last_changed", "last_updated"):
        if (given_moment := value.get(moment)) is None:
            continue
        if (parsed := dt_util.parse_datetime(str(given_moment))) is None:
            raise DryRunError(why("not_a_moment", key=f"{key}.{moment}"))
        moments[moment] = dt_util.as_utc(parsed)
    return State(
        entity_id,
        str(value.get("state")),
        value.get("attributes") or {},
        last_reported=walks_now(),
        **moments,
    )


def _could_not_have_fired(
    hass: HomeAssistant, config: dict[str, Any], data: TriggerData
) -> Why | None:
    """Return a note when, with the state now, this trigger cannot just have fired."""
    if config.get(CONF_PLATFORM) != "state" or "to_state" in data:
        return None
    wanted = config.get("to")
    if isinstance(wanted, str):
        wanted = [wanted]
    if not isinstance(wanted, list) or not all(isinstance(to, str) for to in wanted):
        return None
    entity_id = dict.get(data, ATTR_ENTITY_ID)
    if not isinstance(entity_id, str) or (state := state_of(hass, entity_id)) is None:
        return None
    if state.state in wanted or follows_the_pretended_clock(entity_id):
        return None
    return why("trigger_not_just_now", entity_id=entity_id, state=state.state)


async def _async_start_automation(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    walk: Walk,
    validated: dict[str, Any],
    this: Mapping[str, Any] | Unknown | None,
    asked_trigger: dict[str, Any] | None,
    given: dict[str, Any],
    *,
    skip_conditions: bool,
    answer: dict[str, Any],
) -> None:
    """Walk an automation: trigger, variables, conditions, actions."""
    trigger_variables = validated.get(CONF_TRIGGER_VARIABLES)
    if trigger_variables:
        _check_trigger_variables(walk, trigger_variables.as_dict(), this)

    trigger = _start_trigger(walk, validated, asked_trigger, answer)
    trigger_data: Any = trigger[0] if trigger is not None else _NO_TRIGGER

    # The trigger's own variables first: the automation's never overwrite
    # them. Then the trigger variables of the automation, and its own
    # variables after, the way Home Assistant puts them together for a run.
    scope: dict[str, Any] = {"this": this, **given, "trigger": trigger_data}
    from_trigger = _own_trigger_variables(walk, validated, trigger)
    scope.update(from_trigger)

    declared: dict[str, Any] = _declared(trigger_variables)
    declared.update(_declared(validated.get(CONF_VARIABLES)))
    _render_run_variables(walk, declared, scope, answer)
    if from_trigger:
        answer["variables"] = {**plain(from_trigger), **answer.get("variables", {})}

    if skip_conditions:
        answer["conditions"] = {"skipped": True}
    elif conditions := validated.get(CONF_CONDITIONS):
        checked = await async_check_conditions(
            walk.hass, walk.taint, scope, conditions, "condition"
        )
        answer["conditions"] = {"result": checked.result, "checked": checked.rows}
        if checked.result is None:
            raise Ended(CANNOT_TELL, at="condition", why=checked.why)
        if checked.result is False:
            raise Ended(CONDITION_FAILED, at="condition")

    walk.variables = ScriptRunVariables.create_top_level(scope)
    walk.variables["context"] = NO_CONTEXT
    await async_walk_steps(walk, validated[CONF_ACTIONS], "action")


def _check_trigger_variables(
    walk: Walk,
    trigger_variables: dict[str, Any],
    this: Mapping[str, Any] | Unknown | None,
) -> None:
    """End the walk when the trigger variables do not render, limited.

    Home Assistant renders them when it sets up the triggers, one by one,
    each seeing the ones before it. When that fails, it sets up no trigger
    at all, and nothing ever starts the run.
    """
    scope: dict[str, Any] = {"this": this}
    try:
        with at_step("trigger_variables"):
            for key, value in trigger_variables.items():
                if key not in scope:
                    scope[key] = render(walk.taint, value, scope, limited=True)
    except NotKnown as err:
        if for_the_editor():
            raise Ended(CANNOT_TELL, at="trigger_variables", why=err.why) from None
        because = err.why
    except TemplateError as err:
        because = of_home_assistant(err)
    else:
        return

    raise Ended(
        ERROR,
        at="trigger_variables",
        error=why("trigger_variables_fail", because=because),
    )


def _render_run_variables(
    walk: Walk,
    declared: dict[str, Any],
    scope: dict[str, Any],
    answer: dict[str, Any],
) -> None:
    """Render the variables of the run into its scope, never over what it was given."""
    try:
        with at_step("variables"):
            rendered = render_variables(walk, declared, scope, skip_given=True)
    except StepError as err:
        raise Ended(ERROR, at="variables", error=err.message) from None
    if rendered:
        answer["variables"] = plain(rendered)


async def _async_start_script(
    walk: Walk,
    validated: dict[str, Any],
    this: Mapping[str, Any] | Unknown | None,
    given: dict[str, Any],
    answer: dict[str, Any],
) -> None:
    """Walk a script: what it was called with, its variables, its steps."""
    if missing := sorted(set(validated.get(CONF_FIELDS, {})) - set(given)):
        walk.notes.append(why("fields_not_given", names=missing))

    scope: dict[str, Any] = {"this": this, **given}
    if own := validated.get(CONF_VARIABLES):
        _render_run_variables(walk, own.as_dict(), scope, answer)

    walk.variables = ScriptRunVariables.create_top_level(scope)
    walk.variables["context"] = NO_CONTEXT
    await async_walk_steps(walk, validated[CONF_SEQUENCE], "sequence")


def kind_of(entity_id: str) -> str | None:
    """Return whether this is an automation or a script, or None."""
    domain = split_entity_id(entity_id)[0] if "." in entity_id else None
    return domain if domain in (AUTOMATION_DOMAIN, SCRIPT_DOMAIN) else None

"""Spook - Your homie. An action call, as far as it can be told without making it.

The call is prepared with Home Assistant's own `async_prepare_call_from_config`,
the way the step prepares it: the action, the target and the data rendered.
Then everything the call itself would check before acting: whether the
action exists, whether its data passes its schema, and which entities it
would reach. Each of those gets the verdict of `verdicts`, and what would
change is tainted for the steps after.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ACTION,
    CONF_CONTINUE_ON_ERROR,
    CONF_RESPONSE_VARIABLE,
    CONF_SERVICE_DATA,
    CONF_SERVICE_DATA_TEMPLATE,
    CONF_SERVICE_TEMPLATE,
    CONF_TARGET,
    ENTITY_MATCH_ALL,
    ENTITY_MATCH_NONE,
    STATE_UNAVAILABLE,
)
from homeassistant.core import SupportsResponse, split_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.service import async_prepare_call_from_config
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)

from ..trace_errors import safe_error_message
from .plain import plain
from .reading import NotKnown, check_reads, entity_ids_in, on_its_own, uses_random
from .unknown import Unknown, noticing_unknown_reads
from .verdicts import (
    ALREADY,
    EVERY_RUN,
    every_run,
    judge,
    refusal,
    says_something,
    unknown,
)
from .walk import CANNOT_TELL, Ended, StepError

if TYPE_CHECKING:
    from .walk import Walk

# What a call aims at.
_TARGET_KEYS: Final = frozenset(
    {"area_id", "device_id", "entity_id", "floor_id", "label_id"}
)
_ACTION_KEYS: Final = (CONF_ACTION, CONF_SERVICE_TEMPLATE)
_AIMED_KEYS: Final = (CONF_TARGET, ATTR_ENTITY_ID)
_DATA_KEYS: Final = (CONF_SERVICE_DATA, CONF_SERVICE_DATA_TEMPLATE)

# Calls that run another automation or script, or a scene. Following them is
# for a later round of the dry run; until then, the walk stops there.
_RUNS_SOMETHING_ELSE: Final = frozenset({"python_script", "script"})
_RUNS_SOMETHING_ELSE_ACTIONS: Final = frozenset(
    {("automation", "trigger"), ("scene", "turn_on")}
)

# Why a call passes an entity by, set before any verdict.
_MISSING: Final = "missing"
_PASSED_BY: Final = "passed_by"
_SKIPPED_UNAVAILABLE: Final = "skipped_unavailable"
# What an entity gets that neither changes it, nor was asked of it.
_NOT_CHANGED: Final = frozenset({ALREADY, _MISSING, _PASSED_BY, _SKIPPED_UNAVAILABLE})


@dataclass(frozen=True, slots=True)
class _Call:
    """One call, rendered as far as it is known."""

    path: str
    domain: str
    service: str
    #: Its data, without what it aims at.
    data: dict[str, Any]
    #: Why its data is not known, when it is not.
    data_unknown: str | None
    #: Its data as the action's schema hands it to the action, what the
    #: verdicts judge. None when the action has no schema.
    judged: dict[str, Any] | None = None

    @property
    def name(self) -> str:
        """Return the action, the way it is written."""
        return f"{self.domain}.{self.service}"


async def async_walk_call(walk: Walk, config: dict[str, Any], path: str) -> None:
    """Walk one action call: what it calls, with what, on what, and the verdict."""
    row: dict[str, Any] = {"path": path}
    walk.steps.append(row)

    params, data_unknown = _prepare(walk, config, path)
    aimed_at = {**params["service_data"], **params["target"]}
    call = _Call(
        path=path,
        domain=params["domain"],
        service=params["service"],
        data={
            key: value
            for key, value in params["service_data"].items()
            if key not in _TARGET_KEYS
        },
        data_unknown=data_unknown,
    )

    row["call"] = call.name
    if data_unknown is not None:
        row["data"] = f"unknown: {data_unknown}"
        walk.unsure.append(data_unknown)
    elif call.data:
        row["data"] = plain(call.data)

    if uses_random(config):
        row["random"] = True
        walk.unsure.append("a template draws something at random")

    if config.get(CONF_CONTINUE_ON_ERROR):
        row["note"] = (
            "continue_on_error: an error the integration raises here is "
            "passed over. Spook cannot tell whether it would."
        )

    reached = _entities(walk, call.domain, aimed_at)
    if _runs_something_else(call, set(reached)):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=(
                f"{call.name} starts another run. Following it is not something "
                "the dry run does yet."
            ),
        )

    call = replace(call, judged=_check_call(walk, config, call, aimed_at, row))

    if reached:
        _judge_entities(walk, row, call, reached)
    else:
        _judge_without_entities(walk, row, call)

    if response_variable := config.get(CONF_RESPONSE_VARIABLE):
        walk.variables[response_variable] = Unknown(
            response_variable,
            f"it is the response of {path}, which only a real run gives",
        )


def _prepare(
    walk: Walk, config: dict[str, Any], path: str
) -> tuple[dict[str, Any], str | None]:
    """Return the call rendered, and why its data is not known, if it is not.

    What it calls and what it aims at have to be known: without them there
    is no telling what the step does at all. Data that is not known still
    leaves a call to a known action on known entities.
    """
    for keys, what in (
        (_ACTION_KEYS, "which action it calls"),
        (_AIMED_KEYS, "what it aims at"),
    ):
        try:
            check_reads(walk.taint, _part(config, keys), walk.variables)
        except NotKnown as err:
            raise Ended(
                CANNOT_TELL, at=path, why=f"{what} is not known: {err.why}"
            ) from None

    data_unknown: str | None = None
    try:
        check_reads(walk.taint, _part(config, _DATA_KEYS), walk.variables)
    except NotKnown as err:
        data_unknown = err.why
        config = {key: value for key, value in config.items() if key not in _DATA_KEYS}

    with noticing_unknown_reads() as touched:
        try:
            params = on_its_own(
                async_prepare_call_from_config, walk.hass, config, walk.variables
            )
        except HomeAssistantError as err:
            if not touched:
                message = safe_error_message(str(err))
                raise StepError(message, stops_always=False) from None
    if touched:
        raise Ended(CANNOT_TELL, at=path, why=touched[0].reason)
    return params, data_unknown


def _part(config: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    """Return the part of a step under these keys."""
    return {key: config[key] for key in keys if key in config}


def _runs_something_else(call: _Call, entity_ids: set[str]) -> bool:
    """Return whether this call starts another run, which the walk cannot follow."""
    if call.domain in _RUNS_SOMETHING_ELSE:
        return True
    if (call.domain, call.service) in _RUNS_SOMETHING_ELSE_ACTIONS:
        return True

    # Home Assistant's turn_on and toggle start a script or a scene too.
    return call.domain == "homeassistant" and any(
        split_entity_id(entity_id)[0] in ("script", "scene") for entity_id in entity_ids
    )


def _entities(
    walk: Walk, domain: str, aimed_at: dict[str, Any]
) -> dict[str, str | None]:
    """Return the entities the call reaches, with why one is passed by.

    The way Home Assistant works them out for an entity action: named ones,
    and what an area, a device, a floor, a label or a group brings along. An
    action of an entity domain, like light, only reaches its own entities;
    one named outright that is no light, Home Assistant passes by.
    """
    if not _TARGET_KEYS.intersection(aimed_at):
        return {}

    hass = walk.hass
    selection = TargetSelection(aimed_at)
    named: set[str] = set()
    if aimed_at.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        # Every entity of the domain, less what the call leaves out.
        candidates = set(hass.states.async_entity_ids(domain))
        candidates -= async_extract_excluded_entity_ids(hass, selection)
    elif aimed_at.get(ATTR_ENTITY_ID) == ENTITY_MATCH_NONE:
        return {}
    else:
        referenced = async_extract_referenced_entity_ids(hass, selection)
        named = referenced.referenced
        candidates = referenced.referenced | referenced.indirectly_referenced

    only_its_own = domain != "homeassistant" and domain in hass.data.get(
        DATA_INSTANCES, {}
    )

    reached: dict[str, str | None] = {}
    for entity_id in sorted(candidates):
        if only_its_own and split_entity_id(entity_id)[0] != domain:
            if entity_id in named:
                reached[entity_id] = _PASSED_BY
            continue

        state = hass.states.get(entity_id)
        if state is None:
            reached[entity_id] = _MISSING
        elif state.state == STATE_UNAVAILABLE:
            # Home Assistant only calls entities that are available.
            reached[entity_id] = _SKIPPED_UNAVAILABLE
        else:
            reached[entity_id] = None
    return reached


def _check_call(
    walk: Walk,
    config: dict[str, Any],
    call: _Call,
    aimed_at: dict[str, Any],
    row: dict[str, Any],
) -> dict[str, Any] | None:
    """Return the data as the action gets it, after what Home Assistant refuses.

    Raises `StepError` for what it refuses before it acts, which stops a run
    also with continue_on_error. The data is only held to the schema when
    all of it is known; None when it is not, or the action has no schema.
    """
    hass = walk.hass
    if not hass.services.has_service(call.domain, call.service):
        row["not_found"] = True
        message = f"The action {call.name} does not exist."
        raise StepError(message, stops_always=True)

    wants_response = CONF_RESPONSE_VARIABLE in config
    supports = hass.services.supports_response(call.domain, call.service)
    if supports == SupportsResponse.ONLY and not wants_response:
        row["invalid"] = "it only gives a response, and no response_variable takes it"
        raise StepError(row["invalid"], stops_always=True)
    if supports == SupportsResponse.NONE and wants_response:
        row["invalid"] = "it gives no response, but has a response_variable"
        raise StepError(row["invalid"], stops_always=True)

    action = hass.services.async_services_for_domain(call.domain).get(call.service)
    if call.data_unknown is not None or action is None or action.schema is None:
        return None
    try:
        processed = action.schema(dict(aimed_at))
    except probatio.Invalid as err:
        row["invalid"] = safe_error_message(str(err))
        raise StepError(row["invalid"], stops_always=True) from None
    return _as_handed_over(processed)


def _as_handed_over(processed: Any) -> dict[str, Any] | None:
    """Return what the schema made of the data, without what it aims at.

    Some actions, like light.turn_on, work the data over in their schema
    and hand it on under `params`: a percentage becomes a brightness, a
    brightness is clamped. That is what the action acts on.
    """
    if not isinstance(processed, dict):
        return None
    data = {key: value for key, value in processed.items() if key not in _TARGET_KEYS}
    if set(data) == {"params"} and isinstance(data["params"], dict):
        return dict(data["params"])
    return data


def _taint_handed_entities(walk: Walk, call: _Call, reached: set[str]) -> None:
    """Taint the entities handed to the call in its data, not aimed at.

    An action can change an entity it is handed in its data, like the media
    player tts.speak plays on.
    """
    handed = {
        entity_id
        for entity_id in entity_ids_in(call.data) - reached
        if walk.hass.states.get(entity_id) is not None
    }
    walk.taint.add(walk.hass, handed, f"which {call.path} may change")


def _judge_entities(
    walk: Walk, row: dict[str, Any], call: _Call, reached: dict[str, str | None]
) -> None:
    """Give each entity the call reaches its verdict, and taint what changes."""
    hass = walk.hass
    verdicts = {
        entity_id: _verdict(walk, row, call, entity_id, passed_by)
        for entity_id, passed_by in reached.items()
    }

    _taint_handed_entities(walk, call, set(reached))

    if not says_something(call.domain, call.service):
        walk.taint.add(
            hass,
            (
                entity_id
                for entity_id, verdict in verdicts.items()
                if not (isinstance(verdict, str) and verdict in _NOT_CHANGED)
            ),
            f"which {call.path} changes",
        )

    for verdict in verdicts.values():
        if verdict == EVERY_RUN or (isinstance(verdict, dict) and "changes" in verdict):
            walk.changes = True
        elif isinstance(verdict, dict) and "unknown" in verdict:
            walk.unsure.append(verdict["unknown"])

    shown = dict(list(verdicts.items())[: walk.limit])
    row["entities"] = plain(shown)
    if len(verdicts) > len(shown):
        row["more_entities"] = len(verdicts) - len(shown)


def _verdict(
    walk: Walk, row: dict[str, Any], call: _Call, entity_id: str, passed_by: str | None
) -> Any:
    """Return the verdict for one entity the call reaches.

    Raises `StepError` when the action refuses the entity, like a number
    outside its range: the call fails there.
    """
    if passed_by is not None:
        return passed_by
    if call.data_unknown is not None:
        return unknown(f"its data is not known: {call.data_unknown}")
    if (state := walk.hass.states.get(entity_id)) is None:
        return _MISSING

    data = call.judged if call.judged is not None else call.data
    if (refused := refusal(call.domain, call.service, data, state)) is not None:
        message, stops_always = refused
        row["refused_by"] = entity_id
        raise StepError(message, stops_always=stops_always)
    return judge(walk.hass, call.domain, call.service, data, state)


def _judge_without_entities(walk: Walk, row: dict[str, Any], call: _Call) -> None:
    """Judge a call that aims at no entity, like a notification."""
    _taint_handed_entities(walk, call, set())
    if every_run(call.domain, call.service):
        row["verdict"] = EVERY_RUN
        walk.changes = True
    else:
        why = f"Spook has no rule for {call.name}, and it aims at no entity"
        row["verdict"] = unknown(why)
        walk.unsure.append(why)

    # What it changes, if anything, is not bound to an entity Spook can see.
    if not says_something(call.domain, call.service):
        walk.taint.add_everything(f"{call.path} calls {call.name}")

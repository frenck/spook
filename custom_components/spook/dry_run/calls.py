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
    CONF_EXCLUDE,
    CONF_RESPONSE_VARIABLE,
    CONF_SERVICE_DATA,
    CONF_SERVICE_DATA_TEMPLATE,
    CONF_SERVICE_TEMPLATE,
    CONF_TARGET,
    ENTITY_MATCH_ALL,
    STATE_UNAVAILABLE,
)
from homeassistant.core import SupportsResponse, split_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.service import async_prepare_call_from_config
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)

from ..runs.trace_errors import safe_error_message
from .assume import state_of
from .checks import (
    PLACEHOLDER,
    PartlyKnown,
    check_partly_known,
    has_features,
    required_features,
)
from .fields import async_first_entity_field
from .plain import plain
from .reading import NotKnown, check_reads, entity_ids_in, on_its_own, uses_random
from .unknown import Unknown, noticing_unknown_reads, surely_there
from .verdicts import (
    ALREADY,
    EVERY_RUN,
    MayRefuse,
    alerts_again,
    can_refuse,
    changes_no_state,
    every_run,
    judge,
    judge_notification,
    notification_text,
    refusal,
    repeat_safe,
    says_something,
    unknown,
)
from .walk import CANNOT_TELL, STOPPED, Ended, StepError

if TYPE_CHECKING:
    from .taint import Taint
    from .walk import Walk

# What a call aims at.
_TARGET_KEYS: Final = frozenset(
    {"area_id", "device_id", "entity_id", "floor_id", "label_id"}
)
# And what it leaves out of that, which is no data for the action either.
_AIM_KEYS: Final = _TARGET_KEYS | {CONF_EXCLUDE}
_ACTION_KEYS: Final = (CONF_ACTION, CONF_SERVICE_TEMPLATE)
_AIMED_KEYS: Final = (CONF_TARGET, ATTR_ENTITY_ID)
_DRAWN: Final = "it is drawn at random"
_DATA_KEYS: Final = (CONF_SERVICE_DATA, CONF_SERVICE_DATA_TEMPLATE)

# Calls that run another automation or script, or a scene. Following them is
# for a later round of the dry run; until then, the walk stops there.
_RUNS_SOMETHING_ELSE: Final = frozenset({"python_script", "script"})
_RUNS_SOMETHING_ELSE_ACTIONS: Final = frozenset(
    {("automation", "run"), ("automation", "trigger"), ("scene", "turn_on")}
)

# Home Assistant's own actions that only act on entities. Its others, and
# Spook's under the same domain, organise the house: areas, labels, names,
# what is enabled. Templates, targets and conditions read that organisation,
# and the walk does not follow it changing.
_HOMEASSISTANT_ON_ENTITIES: Final = frozenset(
    {"toggle", "turn_off", "turn_on", "update_entity"}
)
# Of those, the ones it hands on to the domain of each entity.
_FORWARDED: Final = frozenset({"toggle", "turn_off", "turn_on"})

# Calls that turn an automation off. By default that stops its runs, this
# one too when it turns itself off: what comes after never runs.
_TURNS_OFF: Final = frozenset(
    {
        ("automation", "toggle"),
        ("automation", "turn_off"),
        ("homeassistant", "toggle"),
        ("homeassistant", "turn_off"),
    }
)
_STOP_ACTIONS: Final = "stop_actions"

# Why a call passes an entity by, set before any verdict.
_MISSING: Final = "missing"
_PASSED_BY: Final = "passed_by"
_SKIPPED_UNAVAILABLE: Final = "skipped_unavailable"
# The entity says no, like a number outside its range. It stays as it is.
_REFUSES: Final = "refuses"
# What an entity gets that neither changes it, nor was asked of it.
_NOT_CHANGED: Final = frozenset(
    {ALREADY, _MISSING, _PASSED_BY, _REFUSES, _SKIPPED_UNAVAILABLE}
)


@dataclass(frozen=True, slots=True)
class _Call:  # pylint: disable=too-many-instance-attributes
    """One call, rendered as far as it is known."""

    path: str
    domain: str
    service: str
    #: Its data, without what it aims at.
    data: dict[str, Any]
    #: Why its data is not known, when it is not.
    data_unknown: str | None
    #: The keys of its data whose values are not known.
    unknown_keys: frozenset[str] = frozenset()
    #: Its data and targets with what is not known as `PLACEHOLDER`, where
    #: the data is not all known; None when that does not render.
    probe: dict[str, Any] | None = None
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

    params, not_known = _prepare(walk, config, path)
    aimed_at = {**params["service_data"], **params["target"]}
    call = _Call(
        path=path,
        domain=params["domain"],
        service=params["service"],
        data={
            key: value
            for key, value in params["service_data"].items()
            if key not in _AIM_KEYS
        },
        **not_known,
    )

    row["call"] = call.name
    if call.data_unknown is not None:
        row["data"] = f"unknown: {call.data_unknown}"
        walk.unsure.append(call.data_unknown)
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

    # What Home Assistant refuses before it acts comes first: a script that
    # does not exist stops the run, even one the walk would not follow.
    processed = _check_call(walk, config, call, aimed_at, row)
    if processed is not None:
        # The schema made a list of "light.hall, light.lounge", and the
        # entities are worked out from what it made.
        aimed_at = {key: value for key, value in processed.items() if key in _AIM_KEYS}
        call = replace(call, judged=_as_handed_over(processed))
    elif call.data_unknown is not None:
        aimed_at = _as_the_schema_splits_it(walk, call, aimed_at)

    reached, named = _entities(walk, call.domain, aimed_at)
    refused = _check_features(walk, row, call, reached, named)
    _end_if_not_followed(call, set(reached), path)

    # Only once the checks before it acts let the call through: those see
    # what earlier steps changed, not what this one does.
    await _async_taint_unknown_entities_handed(walk, call)

    # Read before the verdicts taint what this call changes.
    changed_before = walk.taint.read([walk.entity_id]) if walk.entity_id else None
    if reached:
        _judge_entities(walk, row, call, reached)
    else:
        _judge_without_entities(walk, row, call)

    if refused is not None:
        raise refused

    _end_if_it_stops_itself(walk, call, set(reached), path, changed_before)

    if response_variable := config.get(CONF_RESPONSE_VARIABLE):
        _set_response_unknown(walk, response_variable, path)


def _set_response_unknown(walk: Walk, response_variable: str, path: str) -> None:
    """Set the response variable of a call: only a real run gives it."""
    # With continue_on_error, on this step or one around it, a call the
    # integration fails sets no response, and the run goes on: Spook
    # cannot tell whether it fails. The variable keeps what it held
    # before, so only one that held nothing for sure may be missing.
    maybe_missing = bool(walk.errors_pass) and not surely_there(
        walk.variables, response_variable
    )
    why = f"it is the response of {path}, which only a real run gives"
    if maybe_missing:
        why += ", if any: with continue_on_error, a failing call sets none"
    walk.variables[response_variable] = Unknown(
        response_variable, why, maybe_missing=maybe_missing
    )


def _prepare(
    walk: Walk, config: dict[str, Any], path: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the call rendered, and what of its data is not known.

    The latter as the fields of `_Call` it fills: `data_unknown`,
    `unknown_keys` and `probe`.

    What it calls and what it aims at have to be known: without them there
    is no telling what the step does at all. Data that is not known still
    leaves a call to a known action on known entities.
    """
    for keys, what in (
        (_ACTION_KEYS, "which action it calls"),
        (_AIMED_KEYS, "what it aims at"),
    ):
        try:
            _check_known(walk, _part(config, keys))
        except NotKnown as err:
            raise Ended(
                CANNOT_TELL, at=path, why=f"{what} is not known: {err.why}"
            ) from None

    data_unknown: str | None = None
    unknown_keys: frozenset[str] = frozenset()
    probe_config: dict[str, Any] | None = None
    try:
        _check_known(walk, _part(config, _DATA_KEYS))
    except NotKnown as err:
        data_unknown = err.why
        probe_config = {
            **config,
            **{
                key: _with_placeholders(walk, config[key])
                for key in _DATA_KEYS
                if key in config
            },
        }
        config, unknown_keys = _only_what_data_aims_at(walk, config, path, err.why)
        if not unknown_keys:
            # What was not known, a later mapping of the data replaces.
            data_unknown = None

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

    probe = None
    if unknown_keys and probe_config is not None:
        probe = _render_probe(walk, probe_config)
    return params, {
        "data_unknown": data_unknown,
        "unknown_keys": unknown_keys,
        "probe": probe,
    }


def _with_placeholders(walk: Walk, value: Any) -> Any:
    """Return the value with what is not known in it as `PLACEHOLDER`.

    The mappings and lists around it stay: a schema can tell a mapping
    from a text, like media_player.play_media does with `media`.
    """
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return {key: _with_placeholders(walk, inner) for key, inner in value.items()}
    if isinstance(value, list):
        return [_with_placeholders(walk, inner) for inner in value]
    try:
        _check_known(walk, value)
    except NotKnown:
        return PLACEHOLDER
    return value


def _render_probe(walk: Walk, config: dict[str, Any]) -> dict[str, Any] | None:
    """Return the data and targets of the probe rendered, None if that fails."""
    with noticing_unknown_reads() as touched:
        try:
            params = on_its_own(
                async_prepare_call_from_config, walk.hass, config, walk.variables
            )
        except HomeAssistantError:
            return None
    if touched:
        return None
    return {**params["service_data"], **params["target"]}


def _check_known(walk: Walk, value: Any) -> None:
    """Raise `NotKnown` when this reads what is not known, or draws at random.

    One draw is no prediction of the next: a brightness or an entity drawn
    at random is as good as not known.
    """
    check_reads(walk.taint, value, walk.variables)
    if uses_random(value):
        raise NotKnown(_DRAWN)


def _part(config: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    """Return the part of a step under these keys."""
    return {key: config[key] for key in keys if key in config}


def _only_what_data_aims_at(
    walk: Walk, config: dict[str, Any], path: str, why: str
) -> tuple[dict[str, Any], frozenset[str]]:
    """Return the step with only what of its data is known, and the keys not known.

    Data can aim too, like `data: {entity_id: light.hall}`, and that has to
    be known like a target: the brightness next to it not being known leaves
    a call to the hall light all the same. The rest that is known stays for
    the entities it hands the action, like the media player of tts.speak:
    those change all the same. Nothing judges it, the data is not known.
    """
    kept = {key: value for key, value in config.items() if key not in _DATA_KEYS}
    known_by_key: dict[str, dict[str, Any]] = {}
    unknown_keys: set[str] = set()
    # In Home Assistant's order: data_template is merged over data, and what
    # it says of a key wins, known or not.
    for key in _DATA_KEYS:
        if key not in config:
            continue

        data = config[key]
        # A template for all of the data, or for one of its keys, can aim
        # at anything.
        if not isinstance(data, dict) or not all(
            isinstance(inner, str) for inner in data
        ):
            raise Ended(
                CANNOT_TELL, at=path, why=f"what it aims at is not known: {why}"
            )

        aims = {inner: value for inner, value in data.items() if inner in _AIM_KEYS}
        try:
            _check_known(walk, aims)
        except NotKnown as err:
            raise Ended(
                CANNOT_TELL, at=path, why=f"what it aims at is not known: {err.why}"
            ) from None

        known = known_by_key[key] = dict(aims)
        for inner, value in data.items():
            if inner in _AIM_KEYS:
                continue
            try:
                _check_known(walk, value)
            except NotKnown:
                unknown_keys.add(inner)
                for earlier in known_by_key.values():
                    earlier.pop(inner, None)
                continue
            known[inner] = value
            unknown_keys.discard(inner)

    kept.update({key: known for key, known in known_by_key.items() if known})
    return kept, frozenset(unknown_keys)


def _as_the_schema_splits_it(
    walk: Walk, call: _Call, aimed_at: dict[str, Any]
) -> dict[str, Any]:
    """Return what the call aims at, split the way its schema splits entity IDs.

    For a call whose data is not all known, so the schema was not run.
    Without a schema, Home Assistant hands over the entity IDs as written.
    """
    action = walk.hass.services.async_services_for_domain(call.domain).get(call.service)
    if action is None or action.schema is None or ATTR_ENTITY_ID not in aimed_at:
        return aimed_at

    try:
        entity_ids = cv.comp_entity_ids(aimed_at[ATTR_ENTITY_ID])
    except probatio.Invalid:
        raise Ended(
            CANNOT_TELL,
            at=call.path,
            why="what it aims at may not be valid, and the rest of its data is not known",
        ) from None
    return {**aimed_at, ATTR_ENTITY_ID: entity_ids}


async def _async_taint_unknown_entities_handed(walk: Walk, call: _Call) -> None:
    """Taint the house when the call hands over entities that are not known.

    An entity handed over that is not known can be any entity the action
    changes.
    """
    if call.unknown_keys and (
        field := await async_first_entity_field(
            walk.hass, call.domain, call.service, call.unknown_keys
        )
    ):
        walk.taint.add_everything(f"{call.path} hands over {field}")


def _end_if_not_followed(call: _Call, entity_ids: set[str], path: str) -> None:
    """End the walk at a call it does not follow: another run, or the setup."""
    if _runs_something_else(call, entity_ids):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=(
                f"{call.name} starts another run. Following it is not something "
                "the dry run does yet."
            ),
        )

    if call.domain == "homeassistant" and call.service not in (
        _HOMEASSISTANT_ON_ENTITIES
    ):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=(
                f"{call.name} changes how the house is set up, which the dry "
                "run does not follow"
            ),
        )


def _end_if_it_stops_itself(
    walk: Walk,
    call: _Call,
    entity_ids: set[str],
    path: str,
    changed_before: str | None,
) -> None:
    """End the walk when this call turns off the automation that runs it.

    Home Assistant stops the automation's runs on turn_off, also when it is
    asked through homeassistant.turn_off, unless stop_actions says not to.
    A toggle only turns it off when it is on, and after an earlier step
    changed it, whether it is on is not known: `changed_before` says why.
    """
    if walk.entity_id not in entity_ids or (call.domain, call.service) not in (
        _TURNS_OFF
    ):
        return

    if call.service == "toggle":
        if changed_before is not None:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why=f"it toggles this automation, and {changed_before}",
            )
        state = state_of(walk.hass, walk.entity_id)
        if state is None or state.state != "on":
            return
    else:
        if call.data_unknown is not None:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why=(
                    "it turns this automation off, and whether that stops "
                    f"this run is not known: {call.data_unknown}"
                ),
            )
        # homeassistant.turn_off hands its data on unchecked, and the schema
        # of automation.turn_off reads "false" as false.
        data = call.judged if call.judged is not None else call.data
        try:
            stop_actions = cv.boolean(data.get(_STOP_ACTIONS, True))
        except probatio.Invalid:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why="it turns this automation off with a stop_actions that is no yes or no",
            ) from None
        if not stop_actions:
            return

    raise Ended(
        STOPPED, at=path, stop="It turns this automation off, which stops this run."
    )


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
) -> tuple[dict[str, str | None], set[str]]:
    """Return the entities the call reaches, with why one is passed by, and the named.

    The way Home Assistant works them out for an entity action: named ones,
    and what an area, a device, a floor, a label or a group brings along. An
    action of an entity domain, like light, only reaches its own entities;
    one named outright that is no light, Home Assistant passes by.
    """
    if not _TARGET_KEYS.intersection(aimed_at):
        return {}, set()

    hass = walk.hass
    # An entity_id of none names no entity, and leaves the rest as it is:
    # an area next to it still brings its entities along.
    selection = TargetSelection(aimed_at)
    named: set[str] = set()
    # On its own, so the members of an old-style group are read the way the
    # dry run assumes them: Home Assistant reads them from its state.
    if aimed_at.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
        # Every entity of the domain, less what the call leaves out.
        candidates = set(hass.states.async_entity_ids(domain))
        candidates -= on_its_own(async_extract_excluded_entity_ids, hass, selection)
    else:
        referenced = on_its_own(async_extract_referenced_entity_ids, hass, selection)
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

        state = state_of(hass, entity_id)
        if state is None:
            reached[entity_id] = _MISSING
        elif state.state == STATE_UNAVAILABLE:
            # Home Assistant only calls entities that are available.
            reached[entity_id] = _SKIPPED_UNAVAILABLE
        else:
            reached[entity_id] = None
    return reached, named


def _check_features(
    walk: Walk,
    row: dict[str, Any],
    call: _Call,
    reached: dict[str, str | None],
    named: set[str],
) -> StepError | None:
    """Hold the entities the call reaches to the features its action needs.

    Home Assistant checks this before it calls any entity: one named outright
    that lacks them stops the call with an error continue_on_error passes
    over, like fan.turn_off on a fan that cannot turn off. One an area or a
    device brings along, it passes by. Where an earlier step changes an
    entity named outright, what it supports after is not known, also when it
    supports it now: features can come and go with the state, like a media
    player that can pause only while it plays.

    Home Assistant's own turn_on, turn_off and toggle hand the call on to
    the domain of each entity, naming every entity outright, also those an
    area brings along. A domain whose entity lacks the features refuses its
    own call, while the other domains act: that error is returned, to raise
    once the rest is judged.
    """
    forwarded = call.domain == "homeassistant" and call.service in _FORWARDED
    if forwarded:
        named = set(reached)

    refused: StepError | None = None
    for entity_id, passed_by in reached.items():
        state = state_of(walk.hass, entity_id)
        if passed_by is not None or state is None:
            continue

        domain = split_entity_id(entity_id)[0] if forwarded else call.domain
        name = f"{domain}.{call.service}"
        if not (required := _required_features(walk, call.path, name, entity_id)):
            continue

        if (changed := walk.taint.read([entity_id])) is not None:
            if entity_id in named:
                raise Ended(
                    CANNOT_TELL,
                    at=call.path,
                    why=f"whether {entity_id} supports {name} is not known: {changed}",
                )
            # The verdict says it is not known, as it reads a changed entity.
            continue
        if has_features(state, required):
            continue

        if entity_id not in named:
            reached[entity_id] = _PASSED_BY
            continue

        row.setdefault("refused_by", entity_id)
        error = StepError(f"{entity_id} does not support {name}.", stops_always=False)
        if not forwarded:
            raise error
        refused = refused or error
        # Its domain's call fails as a whole, before it reaches any entity.
        reached.update(
            dict.fromkeys(
                (other for other in reached if split_entity_id(other)[0] == domain),
                _REFUSES,
            )
        )
    return refused


def _required_features(
    walk: Walk, path: str, name: str, entity_id: str
) -> tuple[int, ...] | None:
    """Return the features this action needs of the entity, None for none."""
    domain, service = name.split(".", 1)
    action = walk.hass.services.async_services_for_domain(domain).get(service)
    if action is None:
        return None

    try:
        return required_features(action)
    except NotKnown as err:
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=f"whether {entity_id} supports {name} is not known: {err.why}",
        ) from None


def _check_call(
    walk: Walk,
    config: dict[str, Any],
    call: _Call,
    aimed_at: dict[str, Any],
    row: dict[str, Any],
) -> dict[str, Any] | None:
    """Return the data as the action's schema hands it over, targets and all.

    Raises `StepError` for what Home Assistant refuses before it acts, which
    stops a run also with continue_on_error. The data is only held to the
    schema when all of it is known; None when it is not, or the action has
    no schema.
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
    if action is None or action.schema is None:
        return None
    if call.data_unknown is not None:
        _check_partly_known(action.schema, call, row)
        return None
    try:
        processed = action.schema(dict(aimed_at))
    except probatio.Invalid as err:
        row["invalid"] = safe_error_message(str(err))
        raise StepError(row["invalid"], stops_always=True) from None
    return processed if isinstance(processed, dict) else None


def _check_partly_known(schema: Any, call: _Call, row: dict[str, Any]) -> None:
    """Hold data not all known to the schema, as far as that can be told.

    A key the action does not take is refused whatever the values next to
    it; where the schema may refuse what is not known, the walk ends there.
    """
    try:
        check_partly_known(schema, call.probe, call.unknown_keys)
    except StepError as err:
        row["invalid"] = err.message
        raise
    except PartlyKnown:
        raise Ended(
            CANNOT_TELL,
            at=call.path,
            why=(
                f"whether the action takes its data is not known: {call.data_unknown}"
            ),
        ) from None


def _as_handed_over(processed: dict[str, Any]) -> dict[str, Any]:
    """Return what the schema made of the data, without what it aims at.

    Some actions, like light.turn_on, work the data over in their schema
    and hand it on under `params`: a percentage becomes a brightness, a
    brightness is clamped. That is what the action acts on.
    """
    data = {key: value for key, value in processed.items() if key not in _AIM_KEYS}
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
    """Give each entity the call reaches its verdict, and taint what changes.

    Raises the `StepError` of the first entity that refuses the call, after
    the others are judged: Home Assistant calls every entity first, and
    the ones that take it change all the same.
    """
    hass = walk.hass
    verdicts: dict[str, Any] = {}
    refused: StepError | None = None
    for entity_id, passed_by in reached.items():
        try:
            verdicts[entity_id] = _verdict(walk, row, call, entity_id, passed_by)
        except StepError as err:
            verdicts[entity_id] = _REFUSES
            refused = refused or err

    _taint_handed_entities(walk, call, set(reached))

    if not changes_no_state(call.domain, call.service):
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

    if refused is not None:
        raise refused


def _verdict(
    walk: Walk, row: dict[str, Any], call: _Call, entity_id: str, passed_by: str | None
) -> Any:
    """Return the verdict for one entity the call reaches.

    Raises `StepError` when the action refuses the entity, like a number
    outside its range: the call fails there. Ends the walk when whether it
    refuses is not known.
    """
    if passed_by == _PASSED_BY:
        return passed_by

    # Missing or unavailable now, it may be back by the time the call is
    # made, after an earlier step changes it or a wait.
    state = state_of(walk.hass, entity_id)
    if (passed_by is not None or state is None) and walk.taint.read(
        [entity_id]
    ) is None:
        return passed_by or _MISSING

    # An earlier step changes it, or the data is not known: either way, what
    # the call does to it is not known. When the call could refuse it, and
    # stop the run there, neither is the rest of the run.
    why = _not_known_why(walk.taint, call, entity_id)
    if why is not None:
        data = None if call.data_unknown is not None else call.data
        if can_refuse(call.domain, call.service, data):
            raise Ended(
                CANNOT_TELL,
                at=call.path,
                why=f"whether {entity_id} takes the call is not known: {why}",
            )
        return unknown(why)

    data = call.judged if call.judged is not None else call.data
    try:
        refused = refusal(call.domain, call.service, data, state)
    except MayRefuse as err:
        raise Ended(CANNOT_TELL, at=call.path, why=err.why) from None
    if refused is not None:
        message, stops_always = refused
        row.setdefault("refused_by", entity_id)
        raise StepError(message, stops_always=stops_always)
    return judge(walk.hass, call.domain, call.service, data, state)


def _not_known_why(taint: Taint, call: _Call, entity_id: str) -> str | None:
    """Return why what the call does to this entity is not known, or None."""
    if call.data_unknown is not None:
        return f"its data is not known: {call.data_unknown}"
    return taint.read([entity_id])


def _remember_notification(walk: Walk, call: _Call, data: dict[str, Any]) -> None:
    """Remember what a persistent notification step leaves shown, for later steps."""
    if (
        call.domain != "persistent_notification"
        or (notification_id := data.get("notification_id")) is None
    ):
        return

    if call.service == "dismiss":
        walk.notifications[notification_text(notification_id)] = None
        return
    walk.notifications[notification_text(notification_id)] = {
        "message": notification_text(data.get("message")),
        "title": notification_text(data.get("title")),
    }


def _remember_unknown_notification(walk: Walk, call: _Call, why: str) -> None:
    """Remember a persistent notification shown with text that is not known.

    It is shown, whatever it says: a later step that dismisses it takes it
    away, and one that shows it again cannot tell whether the text is new.
    """
    if (
        call.domain == "persistent_notification"
        and call.service == "create"
        and (notification_id := call.data.get("notification_id")) is not None
    ):
        walk.notifications[notification_text(notification_id)] = {"unknown": why}


def _judge_without_entities(walk: Walk, row: dict[str, Any], call: _Call) -> None:
    """Judge a call that aims at no entity, like a notification."""
    _taint_handed_entities(walk, call, set())
    data = None if call.data_unknown is not None else call.data
    if (
        data is not None
        and (
            verdict := judge_notification(
                walk.hass, call.domain, call.service, data, walk.notifications
            )
        )
        is not None
    ):
        # A notification that replaces itself, or takes itself away.
        row["verdict"] = verdict
        _remember_notification(walk, call, data)
        if isinstance(verdict, dict) and "unknown" in verdict:
            walk.unsure.append(verdict["unknown"])
        elif verdict != ALREADY:
            walk.changes = True
    elif call.data_unknown is not None and repeat_safe(
        walk.hass, call.domain, call.service, call.data
    ):
        # It replaces itself, but with what is not known: whether this run
        # changes it, and what a later step finds, is not known either.
        why = f"it replaces itself, but its data is not known: {call.data_unknown}"
        row["verdict"] = unknown(why)
        walk.unsure.append(why)
        _remember_unknown_notification(walk, call, why)
    elif every_run(call.domain, call.service):
        row["verdict"] = EVERY_RUN
        if note := alerts_again(call.domain, call.service, data):
            row["note"] = note
        walk.changes = True
    else:
        why = f"Spook has no rule for {call.name}, and it aims at no entity"
        row["verdict"] = unknown(why)
        walk.unsure.append(why)

    # What it changes, if anything, is not bound to an entity Spook can see.
    if not says_something(call.domain, call.service) and not changes_no_state(
        call.domain, call.service
    ):
        walk.taint.add_everything(f"{call.path} calls {call.name}")

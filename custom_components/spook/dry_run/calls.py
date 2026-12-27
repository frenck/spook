"""Spook - Your homie. An action call, as far as it can be told without making it.

The call is prepared the way the step prepares it, see `prepare`. Then
everything the call itself would check before acting: whether the action
exists, whether its data passes its schema, and which entities it would
reach. Each of those gets the verdict of `verdicts`, and what would change is
tainted for the steps after.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_CONTINUE_ON_ERROR,
    CONF_RESPONSE_VARIABLE,
    ENTITY_MATCH_ALL,
    STATE_UNAVAILABLE,
)
from homeassistant.core import SupportsResponse, split_entity_id
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)

from .assume import house, note_compared, state_of
from .checks import (
    PartlyKnown,
    check_partly_known,
    has_features,
    required_features,
)
from .fields import async_first_entity_field
from .plain import plain
from .prepare import AIM_KEYS, TARGET_KEYS, prepare
from .reading import (
    NotKnown,
    entity_ids_in,
    on_its_own,
    uses_random,
)
from .unknown import Unknown, surely_there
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
from .why import not_said, of_home_assistant, why

if TYPE_CHECKING:
    from .taint import Taint
    from .walk import Walk
    from .why import Why

# Calls that run another automation or script, or a scene. Of these, the walk
# only follows a script that is called by its name, and the one below.
_RUNS_SOMETHING_ELSE: Final = frozenset({"python_script", "script"})
_RUNS_SOMETHING_ELSE_ACTIONS: Final = frozenset(
    {("automation", "run"), ("automation", "trigger"), ("scene", "turn_on")}
)

STARTS_SCRIPTS: Final = "script.turn_on"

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
# What of those is not even called.
NOT_REACHED: Final = _NOT_CHANGED - {ALREADY}


@dataclass(frozen=True, slots=True)
class _Call:  # pylint: disable=too-many-instance-attributes
    """One call, rendered as far as it is known."""

    path: str
    domain: str
    service: str
    #: Its data, without what it aims at.
    data: dict[str, Any]
    #: Why its data is not known, when it is not.
    data_unknown: Why | None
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


@dataclass(frozen=True, slots=True)
class Start:
    """A call that starts scripts, and goes on without waiting for them."""

    #: The entities it reaches, with why one is passed by.
    reached: dict[str, str | None]
    #: What it hands over, None when part of that is not known.
    data: dict[str, Any] | None


async def async_walk_call(
    walk: Walk, config: dict[str, Any], path: str
) -> Start | None:
    """Walk one action call: what it calls, with what, on what, and the verdict.

    One that starts scripts is returned: those are walked next.
    """
    row: dict[str, Any] = {"path": path}
    walk.add(row)

    params, not_known = prepare(walk, config, path)
    aimed_at = {**params["service_data"], **params["target"]}
    call = _Call(
        path=path,
        domain=params["domain"],
        service=params["service"],
        data={
            key: value
            for key, value in params["service_data"].items()
            if key not in AIM_KEYS
        },
        **not_known,
    )

    row["call"] = call.name
    if call.data_unknown is not None:
        row["data"] = not_said(call.data_unknown)
        walk.unsure.append(call.data_unknown)
    elif call.data:
        row["data"] = plain(call.data)

    if uses_random(config):
        row["random"] = True
        walk.unsure.append(why("template_draws"))

    if config.get(CONF_CONTINUE_ON_ERROR):
        row["note"] = why("error_passed_over")

    # What Home Assistant refuses before it acts comes first: a script that
    # does not exist stops the run, even one the walk would not follow.
    processed = _check_call(walk, config, call, aimed_at, row)
    if processed is not None:
        # The schema made a list of "light.hall, light.lounge", and the
        # entities are worked out from what it made.
        aimed_at = {key: value for key, value in processed.items() if key in AIM_KEYS}
        call = replace(call, judged=_as_handed_over(processed))
    elif call.data_unknown is not None:
        aimed_at = _as_the_schema_splits_it(walk, call, aimed_at)

    reached, named = entities_reached(walk, call.domain, aimed_at)
    walk.note_beside(path, reached=[*reached])
    refused = _check_features(walk, row, call, reached, named)
    if call.name == STARTS_SCRIPTS:
        return Start(reached, call.judged)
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

    _set_response_unknown(walk, config, path)
    return None


def _set_response_unknown(walk: Walk, config: dict[str, Any], path: str) -> None:
    """Set the response variable of a call, if any: only a real run gives it."""
    if (response_variable := config.get(CONF_RESPONSE_VARIABLE)) is None:
        return

    # With continue_on_error, on this step or one around it, a call the
    # integration fails sets no response, and the run goes on: Spook
    # cannot tell whether it fails. The variable keeps what it held
    # before, so only one that held nothing for sure may be missing.
    maybe_missing = bool(walk.errors_pass) and not surely_there(
        walk.variables, response_variable
    )
    walk.variables[response_variable] = Unknown(
        response_variable,
        why("response_if_any" if maybe_missing else "response", step=path),
        maybe_missing=maybe_missing,
    )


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
            why=why("target_may_be_invalid"),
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
        hands_over = why("step_hands_over", step=call.path, field=field)
        walk.taint.add_everything(hands_over)
        walk.note_beside(call.path, hands_over=hands_over)


def _end_if_not_followed(call: _Call, entity_ids: set[str], path: str) -> None:
    """End the walk at a call it does not follow: another run, or the setup."""
    if _runs_something_else(call, entity_ids):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=why("runs_something_else", action=call.name),
        )

    if call.domain == "homeassistant" and call.service not in (
        _HOMEASSISTANT_ON_ENTITIES
    ):
        raise Ended(
            CANNOT_TELL,
            at=path,
            why=why("changes_the_setup", action=call.name),
        )


def _end_if_it_stops_itself(
    walk: Walk,
    call: _Call,
    entity_ids: set[str],
    path: str,
    changed_before: Why | None,
) -> None:
    """End the walk when this call turns off the automation that runs it.

    A script nobody waits for goes on. It is noted there, for the automation
    that started it.
    """
    try:
        _stop_if_turned_off(walk, call, entity_ids, path, changed_before)
    except Ended:
        if not walk.in_background:
            raise
        walk.may_be_turned_off = True


def _stop_if_turned_off(
    walk: Walk,
    call: _Call,
    entity_ids: set[str],
    path: str,
    changed_before: Why | None,
) -> None:
    """Raise `Ended` when this call turns off the automation, or may.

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
                why=why("toggles_itself", because=changed_before),
            )
        state = state_of(walk.hass, walk.entity_id)
        if state is None or state.state != "on":
            return
    else:
        if call.data_unknown is not None:
            raise Ended(
                CANNOT_TELL,
                at=path,
                why=why("may_turn_itself_off", because=call.data_unknown),
            )
        # homeassistant.turn_off hands its data on unchecked, and the schema
        # of automation.turn_off reads "false" as false.
        data = call.judged if call.judged is not None else call.data
        try:
            stop_actions = cv.boolean(data.get(_STOP_ACTIONS, True))
        except probatio.Invalid:
            raise Ended(CANNOT_TELL, at=path, why=why("stop_actions_unclear")) from None
        if not stop_actions:
            return

    end = Ended(STOPPED, at=path, stop=why("turns_itself_off"))
    end.whole_run = True
    raise end


def starts_another_run(action: str) -> bool:
    """Return whether an action starts another run, whatever it aims at."""
    domain, _, service = action.partition(".")
    return (
        domain in _RUNS_SOMETHING_ELSE
        or (domain, service) in _RUNS_SOMETHING_ELSE_ACTIONS
    )


def _runs_something_else(call: _Call, entity_ids: set[str]) -> bool:
    """Return whether this call starts another run, which the walk cannot follow."""
    if starts_another_run(call.name):
        return True

    # Home Assistant's turn_on and toggle start a script or a scene too.
    return call.domain == "homeassistant" and any(
        split_entity_id(entity_id)[0] in ("script", "scene") for entity_id in entity_ids
    )


def entities_reached(
    walk: Walk, domain: str, aimed_at: dict[str, Any]
) -> tuple[dict[str, str | None], set[str]]:
    """Return the entities the call reaches, with why one is passed by, and the named.

    The way Home Assistant works them out for an entity action: named ones,
    and what an area, a device, a floor, a label or a group brings along. An
    action of an entity domain, like light, only reaches its own entities;
    one named outright that is no light, Home Assistant passes by.
    """
    if not TARGET_KEYS.intersection(aimed_at):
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
        candidates = set(house(hass).async_entity_ids(domain))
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
            note_compared(state)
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
                    why=why(
                        "features_unknown",
                        entity_id=entity_id,
                        action=name,
                        because=changed,
                    ),
                )
            # The verdict says it is not known, as it reads a changed entity.
            continue
        if has_features(state, required):
            continue

        if entity_id not in named:
            reached[entity_id] = _PASSED_BY
            continue

        row.setdefault("refused_by", entity_id)
        error = StepError(
            why("features_missing", entity_id=entity_id, action=name),
            stops_always=False,
        )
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
            why=why(
                "features_unknown", entity_id=entity_id, action=name, because=err.why
            ),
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
        raise StepError(why("action_not_found", action=call.name), stops_always=True)

    wants_response = CONF_RESPONSE_VARIABLE in config
    supports = hass.services.supports_response(call.domain, call.service)
    if supports == SupportsResponse.ONLY and not wants_response:
        row["invalid"] = why("only_gives_a_response")
        raise StepError(row["invalid"], stops_always=True)
    if supports == SupportsResponse.NONE and wants_response:
        row["invalid"] = why("gives_no_response")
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
        row["invalid"] = of_home_assistant(err)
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
            why=why("data_may_be_refused", because=call.data_unknown),
        ) from None


def _as_handed_over(processed: dict[str, Any]) -> dict[str, Any]:
    """Return what the schema made of the data, without what it aims at.

    Some actions, like light.turn_on, work the data over in their schema
    and hand it on under `params`: a percentage becomes a brightness, a
    brightness is clamped. That is what the action acts on.
    """
    data = {key: value for key, value in processed.items() if key not in AIM_KEYS}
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
        if house(walk.hass).get(entity_id) is not None
    }
    walk.taint.add(walk.hass, handed, why("step_may_change", step=call.path))
    walk.note_beside(call.path, handed=sorted(handed))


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
            why("step_changes", step=call.path),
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
    not_known = _not_known_why(walk.taint, call, entity_id)
    if not_known is not None:
        data = None if call.data_unknown is not None else call.data
        if can_refuse(call.domain, call.service, data):
            raise Ended(
                CANNOT_TELL,
                at=call.path,
                why=why("entity_may_refuse", entity_id=entity_id, because=not_known),
            )
        return unknown(not_known)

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


def _not_known_why(taint: Taint, call: _Call, entity_id: str) -> Why | None:
    """Return why what the call does to this entity is not known, or None."""
    if call.data_unknown is not None:
        return why("data_unknown", because=call.data_unknown)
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


def _remember_unknown_notification(walk: Walk, call: _Call, because: Why) -> None:
    """Remember a persistent notification shown with text that is not known.

    It is shown, whatever it says: a later step that dismisses it takes it
    away, and one that shows it again cannot tell whether the text is new.
    """
    if (
        call.domain == "persistent_notification"
        and call.service == "create"
        and (notification_id := call.data.get("notification_id")) is not None
    ):
        walk.notifications[notification_text(notification_id)] = {"unknown": because}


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
        not_known = why("replaces_with_unknown", because=call.data_unknown)
        row["verdict"] = unknown(not_known)
        walk.unsure.append(not_known)
        _remember_unknown_notification(walk, call, not_known)
    elif every_run(call.domain, call.service):
        row["verdict"] = EVERY_RUN
        if note := alerts_again(call.domain, call.service, data):
            row["note"] = note
        walk.changes = True
    else:
        no_rule = why("no_rule_no_entity", action=call.name)
        row["verdict"] = unknown(no_rule)
        walk.unsure.append(no_rule)

    # What it changes, if anything, is not bound to an entity Spook can see.
    if not says_something(call.domain, call.service) and not changes_no_state(
        call.domain, call.service
    ):
        walk.taint.add_everything(why("step_calls", step=call.path, action=call.name))

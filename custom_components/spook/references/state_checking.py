"""Spook - Your homie. Telling a state an entity can be in from one it never is.

Only for entities whose states are a fixed set: what Home Assistant itself
says the kind of entity can be, or the options the entity offers. And for
entities core holds to a number, like a sensor with a unit: those are never
text. Any other sensor can be anything, so nothing it is asked to be is ever
impossible.

On top of that set comes everything the entity was: right now, every state
Spook saw it in, and every state the recorder remembers.

A set is only a promise where core keeps it. For some kinds of entity core
writes nothing outside of it, so anything else can never happen. For the
rest the set is what is usual, not what is possible: a media player made
from a template can be in any state it likes, and a select can get new
options at any moment. No amount of history proves either never will be
in a state. Those only get a state reported that differs from
a known one in case alone, and only when the whole history agrees.

For an entity held to a number, the whole history has to agree as well. One
bit of text in it, and nothing about the entity is reported.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field, replace
from enum import StrEnum
import importlib
import inspect
from math import isnan
import sys
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.recorder import is_entity_recorded
from homeassistant.components.recorder.db_schema import States
from homeassistant.const import EVENT_STATE_CHANGED, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER
from ..recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
    stop_reading_at_shutdown,
)
from ..templates.reading import ComparedState
from .attribute_checking import (
    NEWS_OVERLAP,
    HistoryAnswer,
    answers_to_continue,
    recorder_metadata_ids,
    suggest_name,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping
    from datetime import datetime
    from types import ModuleType

    from sqlalchemy.orm import Session

    from homeassistant.core import Event, HomeAssistant, State

# The domains whose states core lists in an enum of their own, and where it
# lives. Only where to find it: the states themselves are read from core, so
# a release adding one is picked up without Spook doing anything. Every one
# of these is in core from 2026.8 on. An enum that cannot be found means the
# domain is not checked at all, rather than checked against a guess.
_STATE_ENUMS: Final = {
    "alarm_control_panel": ("const", "AlarmControlPanelState"),
    "assist_satellite": ("entity", "AssistSatelliteState"),
    "camera": ("const", "CameraState"),
    "climate": ("const", "HVACMode"),
    "cover": ("const", "CoverState"),
    "lawn_mower": ("const", "LawnMowerActivity"),
    "lock": ("const", "LockState"),
    "media_player": ("const", "MediaPlayerState"),
    "vacuum": ("const", "VacuumActivity"),
    "valve": ("const", "ValveState"),
}

_ON_OFF = ("on", "off")

# The states of the domains core has no enum for, from the frontend's
# `FIXED_DOMAIN_STATES`, the list its state pickers offer. Left out: the
# domains above, whose enum is read instead, person and device tracker,
# whose states are zone names, and domains the frontend lists without any.
_FIXED_STATES: Final[dict[str, tuple[str, ...]]] = {
    "alert": ("on", "off", "idle"),
    "automation": _ON_OFF,
    "binary_sensor": _ON_OFF,
    "calendar": _ON_OFF,
    "fan": _ON_OFF,
    "humidifier": _ON_OFF,
    "input_boolean": _ON_OFF,
    "light": _ON_OFF,
    "plant": ("ok", "problem"),
    "remote": _ON_OFF,
    "schedule": _ON_OFF,
    "script": _ON_OFF,
    "siren": _ON_OFF,
    "sun": ("above_horizon", "below_horizon"),
    "switch": _ON_OFF,
    "timer": ("active", "idle", "paused"),
    "update": _ON_OFF,
    "weather": (
        "clear-night",
        "cloudy",
        "exceptional",
        "fog",
        "hail",
        "lightning-rainy",
        "lightning",
        "partlycloudy",
        "pouring",
        "rainy",
        "snowy-rainy",
        "snowy",
        "sunny",
        "windy-variant",
        "windy",
    ),
}

# The attribute listing what an entity of a domain can be: the options it
# offers, or for a climate entity the modes, which come on top of its enum.
# Water heaters are left out on purpose: their state is the current
# operation, which core does not hold to the list, and some integrations
# report `off` without offering it.
_OPTIONS_ATTRIBUTES: Final = {
    "climate": "hvac_modes",
    "input_select": "options",
    "select": "options",
    "sensor": "options",
}

# A sensor offers options only as an enum: any other sensor can be anything.
_ENUM_SENSOR = "enum"

_TOGGLE = ("homeassistant.helpers.entity", "ToggleEntity")

# Where core keeps the set: the class whose `state` writes nothing outside of
# it, read in core's source. Only sets that are the same for every entity of
# the domain: a select or an enum sensor is held to the options it has right
# now, and those change, by a template or a script setting new ones, so
# what is not an option today can be one tomorrow. An entity counts only while its `state` is that
# very one, so a subclass that brings its own does not. Python leaves no mark
# at runtime for a `final` written above `property`, which is how most of
# these are written, so being that very property is what is checked.
_KEPT_BY: Final = {
    # On, off or nothing, from `is_on`.
    "automation": _TOGGLE,
    "fan": _TOGGLE,
    "humidifier": _TOGGLE,
    "input_boolean": _TOGGLE,
    "light": _TOGGLE,
    "remote": _TOGGLE,
    "script": _TOGGLE,
    "siren": _TOGGLE,
    "switch": _TOGGLE,
    # On, off or nothing, from `is_on`.
    "binary_sensor": ("homeassistant.components.binary_sensor", "BinarySensorEntity"),
    # On or off, from whether an event is going on.
    "calendar": ("homeassistant.components.calendar", "CalendarEntity"),
    # On, off or nothing, from comparing versions.
    "update": ("homeassistant.components.update", "UpdateEntity"),
    # A member of its enum or nothing, worked out from the flags it has.
    "cover": ("homeassistant.components.cover", "CoverEntity"),
    "lock": ("homeassistant.components.lock", "LockEntity"),
    "valve": ("homeassistant.components.valve", "ValveEntity"),
    "camera": ("homeassistant.components.camera", "Camera"),
    # Whatever the mode is, made into its enum, which refuses anything else.
    "climate": ("homeassistant.components.climate", "ClimateEntity"),
}

# Where core holds an entity to a number: the class whose `state` is only ever
# one, read in core's source. The same goes as above: only while the `state` of
# the entity is that very one. Left out on purpose: a number entity, whose
# `state` hands on whatever the integration gives it, without looking.
_NUMBER_KEPT_BY: Final = {
    # Raises for anything but a finite number, when it expects one. See
    # `_expects_a_number`.
    "sensor": ("homeassistant.components.sensor", "SensorEntity"),
    # Every way to set one goes through `float`.
    "input_number": ("homeassistant.components.input_number", "InputNumber"),
    # Every way to set one goes through `int`.
    "counter": ("homeassistant.components.counter", "Counter"),
}

# How a boolean reads once it is a state.
_BOOLEANS: Final = frozenset({str(True), str(False)})

#: Said of a state named for an entity that is always a number, in place of a
#: suggestion: no state of it is close to what was written.
ALWAYS_A_NUMBER_HINT: Final = "which is always a number"

# States any entity can be in, whatever its domain: Home Assistant's own for
# an entity that cannot say, or does not know.
_ALWAYS_VALID: Final = frozenset({STATE_UNAVAILABLE, STATE_UNKNOWN})

# How much of an entity's history is read, newest first, bounded in the
# database itself. An entity with more is read partially, and then nothing
# missing from it is reported, because the part not read might have had it.
MOST_STATES_PER_ENTITY: Final = 50_000

DATA_DOMAIN_STATES: HassKey[dict[str, frozenset[str] | None]] = HassKey(
    "spook_domain_states"
)
DATA_STATE_KNOWLEDGE: HassKey[dict[str, _Knowledge]] = HassKey("spook_state_knowledge")


@dataclass(frozen=True, slots=True)
class UnknownState:
    """A state somebody named that its entity is never in."""

    entity_id: str
    # As it was handed in: with how it was compared, where that was said.
    state: str | ComparedState
    suggestion: str | None
    # Whether that is because the entity is always a number.
    always_a_number: bool = False


@dataclass(slots=True)
class _Knowledge:
    """What Spook knows about the states of one entity."""

    # Every state ever seen, on the entity or in the recorder. Grows only: a
    # state purged from history was still real.
    seen: set[str] = field(default_factory=set)
    # Every option the entity ever offered. Grows only too: options come and
    # go, like a source list, and one gone now may well come back.
    offered: set[str] = field(default_factory=set)
    answer: HistoryAnswer | None = None
    # Whether the answer left numbers out, read while the entity was always
    # one. See `_read_what_counts`.
    only_text: bool = False

    def see(self, state: str) -> None:
        """Note the state the entity is in right now.

        A state not seen before means the entity changed since the recorder
        was asked, so its answer no longer tells the whole story.
        """
        if state not in self.seen:
            self.seen.add(state)
            self.answer = None


def _states_from_module(module: ModuleType, enum_name: str) -> frozenset[str] | None:
    """Return the states an enum in a module lists, if it is there."""
    enum = getattr(module, enum_name, None)
    if not isinstance(enum, type) or not issubclass(enum, StrEnum):
        return None
    return frozenset(member.value for member in enum)


async def async_domain_states(
    hass: HomeAssistant, domain: str
) -> frozenset[str] | None:
    """Return the states entities of a domain can be in, or None if not fixed.

    Read live from core where it has an enum for them, imported off the
    event loop the first time, and remembered per domain from then on. A
    domain whose enum fails to import has no fixed states: that makes Spook
    say less, never more.
    """
    known = hass.data.setdefault(DATA_DOMAIN_STATES, {})
    if domain in known:
        return known[domain]

    if (where := _STATE_ENUMS.get(domain)) is None:
        fixed = _FIXED_STATES.get(domain)
        states = None if fixed is None else frozenset(fixed)
        known[domain] = states
        return states

    module_name = f"homeassistant.components.{domain}.{where[0]}"
    if (module := sys.modules.get(module_name)) is None:
        try:
            module = await hass.async_add_import_executor_job(
                importlib.import_module, module_name
            )
        # An integration's package can fail to import in any way it likes,
        # and none of them are a reason to fail an inspection.
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.debug("Spook found no state enum for %s", domain)
            module = None

    states = None if module is None else _states_from_module(module, where[1])
    known[domain] = states
    return states


def _offered(domain: str, state: State) -> set[str]:
    """Return the options the entity offers right now, if its domain has any."""
    if (attribute := _OPTIONS_ATTRIBUTES.get(domain)) is None:
        return set()
    if domain == "sensor" and state.attributes.get("device_class") != _ENUM_SENSOR:
        return set()

    options = state.attributes.get(attribute)
    if not isinstance(options, list | tuple):
        return set()
    return {option for option in options if isinstance(option, str)}


@callback
def async_listen_for_awaited_states(
    hass: HomeAssistant,
    awaited: Callable[[], Mapping[str, frozenset[str]]],
    action: Callable[[], None],
) -> Callable[[], None]:
    """Call ``action`` once an entity can be in a state it was reported for.

    An entity offers it as an option now, or is in it. A select or an input
    select gets new options without anything else happening to it, by
    `set_options`, an edit in the UI or a reload, and what was reported as
    never possible for it stays reported until the next look otherwise. The
    same goes for a sensor that was always a number, and no longer is.

    Only the update it shows up in: an enum sensor that updates every second
    must not bring a look, and the recorder question that comes with it,
    each time. ``awaited`` is asked every time, so it can change.
    """

    @callback
    def _an_awaited_state_became_possible(event_data: Mapping[str, Any]) -> bool:
        """Return whether an entity just became able to be an awaited state."""
        entity_id = event_data["entity_id"]
        if (states := awaited().get(entity_id)) is None:
            return False
        if (new_state := event_data.get("new_state")) is None:
            return False

        domain = split_entity_id(entity_id)[0]

        def _possible(state: State | None) -> set[str]:
            if state is None:
                return set()
            return ({state.state} | _offered(domain, state)) & states

        # Asked of the entity as it is now, not of what changed: the look that
        # follows no longer reports it, and then it is no longer waited on.
        if _stopped_being_a_number(hass, event_data.get("old_state"), new_state):
            return True

        return bool(_possible(new_state) - _possible(event_data.get("old_state")))

    @callback
    def _look_again(event: Event) -> None:
        # Noted right away: an option can be gone again by the time the look
        # comes, and it was real all the same.
        entity_id = event.data["entity_id"]
        new_state = event.data["new_state"]
        knowledge = _knowledge(hass, entity_id)
        knowledge.see(new_state.state)
        knowledge.offered |= _offered(split_entity_id(entity_id)[0], new_state)
        action()

    return hass.bus.async_listen(
        EVENT_STATE_CHANGED,
        _look_again,
        event_filter=_an_awaited_state_became_possible,
    )


def entity_object(hass: HomeAssistant, entity_id: str) -> object | None:
    """Return the entity its domain holds, if it is one and not just a state.

    Anything can set a state: a REST call, a Python script, a statestream.
    Those say nothing about what the domain can be, so only entities their
    domain loaded itself are checked.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(split_entity_id(entity_id)[0])
    return None if component is None else component.get_entity(entity_id)


def _set_is_kept(domain: str, entity: object) -> bool:
    """Return whether core writes nothing outside of the set for this entity.

    Only for a domain where core does, and only while the entity's `state`
    is core's own: a subclass with a `state` of its own can say anything.
    """
    return (where := _KEPT_BY.get(domain)) is not None and _has_state_of(where, entity)


def _has_state_of(where: tuple[str, str], entity: object) -> bool:
    """Return whether the `state` of an entity is the one of a class of core."""
    keeper = getattr(sys.modules.get(where[0]), where[1], None)
    if not isinstance(keeper, type) or not isinstance(entity, keeper):
        return False

    kept = inspect.getattr_static(keeper, "state", None)
    return kept is not None and inspect.getattr_static(type(entity), "state") is kept


def _is_held_to_a_number(domain: str, entity: object) -> bool:
    """Return whether core writes nothing but a number for this entity."""
    if (where := _NUMBER_KEPT_BY.get(domain)) is None:
        return False
    if not _has_state_of(where, entity):
        return False
    return domain != "sensor" or _expects_a_number(entity)


def _expects_a_number(sensor: object) -> bool:
    """Return whether core expects a sensor to be a number right now.

    Core's own answer: by its device class, state class, unit and precision.
    Asked of the entity and not read from its attributes, which can be
    customized without changing what core holds the sensor to. A release of
    core without it means no sensor is held to a number, rather than held to
    a guess.
    """
    try:
        return getattr(sensor, "_numeric_state_expected", False) is True
    # What it goes by are properties of the integration, which can fail in any
    # way they like. None of them are a reason to fail an inspection.
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        return False


def _reads_as_a_number(domain: str, state: str) -> bool:
    """Return whether an entity held to a number can have this state.

    Read the way core reads it, and generously: `" 5 "` and `"1e3"` are
    numbers to core, and end up in the state as they are. So does a boolean
    an integration hands a sensor, which is a number to Python. Infinity counts
    too: core refuses it from an integration, but converts the unit after that,
    and a number too large for its new unit ends up as `inf`. Only a sensor is
    refused `nan`. An input number takes it.
    """
    if domain == "sensor" and state in _BOOLEANS:
        return True

    try:
        number = float(state)
    except ValueError:
        return False
    return domain != "sensor" or not isnan(number)


def _contradicts_a_number(domain: str, state: str) -> bool:
    """Return whether a state an entity had shows it is not held to a number.

    Written from outside, by a REST call or a script, or from before the
    entity got its unit.
    """
    return state not in _ALWAYS_VALID and not _reads_as_a_number(domain, state)


def _stopped_being_a_number(
    hass: HomeAssistant, old_state: State | None, state: State
) -> bool:
    """Return whether an entity that can be held to a number is not, as it is now.

    One that offers options is judged by those, so it only counts in the
    update it starts to. One its domain does not hold right now, like halfway
    through a reload, says nothing either way.
    """
    domain = split_entity_id(state.entity_id)[0]
    if domain not in _NUMBER_KEPT_BY:
        return False
    if _offered(domain, state):
        return old_state is None or not _offered(domain, old_state)
    if (entity := entity_object(hass, state.entity_id)) is None:
        return False
    return not _is_held_to_a_number(domain, entity) or _contradicts_a_number(
        domain, state.state
    )


@callback
def _async_note_signs_of_text(
    hass: HomeAssistant, entity_ids: Iterable[str]
) -> Callable[[], None]:
    """Note any text these entities show or offer, until told to stop.

    For the entities that can be held to a number, while they are looked at.
    Text written over one and gone again before the second look is not in the
    recorder yet either, and options never are, so nothing else would tell.
    """
    numbers = {
        entity_id
        for entity_id in entity_ids
        if split_entity_id(entity_id)[0] in _NUMBER_KEPT_BY
    }

    @callback
    def _is_sign_of_text(event_data: Mapping[str, Any]) -> bool:
        """Return whether one of the entities shows text now, or offers it."""
        entity_id = event_data["entity_id"]
        if (
            entity_id not in numbers
            or (new_state := event_data.get("new_state")) is None
        ):
            return False

        domain = split_entity_id(entity_id)[0]
        return _contradicts_a_number(domain, new_state.state) or bool(
            _offered(domain, new_state)
        )

    @callback
    def _note(event: Event) -> None:
        """Note the text, and the options."""
        entity_id = event.data["entity_id"]
        new_state = event.data["new_state"]
        knowledge = _knowledge(hass, entity_id)
        knowledge.see(new_state.state)
        knowledge.offered |= _offered(split_entity_id(entity_id)[0], new_state)

    return hass.bus.async_listen(
        EVENT_STATE_CHANGED, _note, event_filter=_is_sign_of_text
    )


def _knowledge(hass: HomeAssistant, entity_id: str) -> _Knowledge:
    """Return what Spook knows about an entity, starting from nothing."""
    known = hass.data.setdefault(DATA_STATE_KNOWLEDGE, {})
    if (knowledge := known.get(entity_id)) is None:
        knowledge = known[entity_id] = _Knowledge()
    return knowledge


def _newest_states(
    session: Session, metadata_id: int, since: float | None
) -> tuple[set[str], bool]:
    """Return an entity's distinct states, newest first, and if that is all.

    Bounded in the query: the newest states only, through the index the
    recorder keeps on entity and time. With a `since`, only the states from
    then on. A row without a state is not read: then this is not all.
    """
    newest = select(States.state).where(States.metadata_id == metadata_id)
    if since is not None:
        newest = newest.where(States.last_updated_ts >= since)
    newest = (
        newest.order_by(States.last_updated_ts.desc())
        .limit(MOST_STATES_PER_ENTITY + 1)
        .subquery()
    )
    rows = session.execute(
        select(newest.c.state, func.count()).group_by(  # pylint: disable=not-callable
            newest.c.state
        )
    ).all()

    complete = sum(count for _state, count in rows) <= MOST_STATES_PER_ENTITY and all(
        state is not None for state, _count in rows
    )
    return {state for state, _count in rows if state is not None}, complete


def _read_recorded_states(
    hass: HomeAssistant, since_by_entity: Mapping[str, float | None]
) -> dict[str, tuple[set[str], bool]]:
    """Return the states the recorder has seen per entity.

    Runs on the recorder's executor, as one job in one session: which
    entities it knows, and the distinct states of each, bounded. Per entity
    either all of it, or only what was written since a moment.

    An entity missing from the answer was never recorded.
    """
    instance = get_instance(hass)
    with session_scope(hass=hass, read_only=True) as session:
        metadata_ids = recorder_metadata_ids(
            hass, session, list(since_by_entity), instance.max_bind_vars
        )
        recorded: dict[str, tuple[set[str], bool]] = {}
        for metadata_id, entity_id in metadata_ids.items():
            stop_reading_at_shutdown(hass)
            recorded[entity_id] = _newest_states(
                session, metadata_id, since_by_entity[entity_id]
            )
        return recorded


def _read_what_counts(
    hass: HomeAssistant,
    since_by_entity: Mapping[str, float | None],
    numbers: frozenset[str],
) -> dict[str, tuple[set[str], bool]]:
    """Return the states the recorder has seen, of a number only the text.

    Runs on the recorder's executor too. An entity that is always a number has
    a new one all day: tens of thousands, that would be kept and gone through
    on the event loop by every look, only to find there is no text among them.
    """
    recorded = _read_recorded_states(hass, since_by_entity)
    for entity_id in numbers & recorded.keys():
        states, complete = recorded[entity_id]
        domain = split_entity_id(entity_id)[0]
        text = {state for state in states if _contradicts_a_number(domain, state)}
        recorded[entity_id] = (text, complete)
    return recorded


async def _async_ask_the_recorder(
    hass: HomeAssistant,
    previous_answers: dict[str, HistoryAnswer | None],
    numbers: frozenset[str],
) -> bool:
    """Ask the recorder about these entities, in one go, and remember it.

    ``numbers`` are the ones among them that are always a number.

    An entity without a previous answer has its whole history read. One
    with an answer has only what was written since, which is added to it.

    Returns whether it answered. Without an answer, what it said before is
    no longer the whole history: what was written since has not been read.
    """
    started = dt_util.utcnow()
    since_by_entity = {
        entity_id: (
            None
            if previous is None
            else (previous.read_until - NEWS_OVERLAP).timestamp()
        )
        for entity_id, previous in previous_answers.items()
    }
    try:
        recorded = await async_ask_in_time(
            hass, _read_what_counts, hass, since_by_entity, numbers
        )
    # A database error is logged by the recorder already, and a recorder that
    # did not answer in time says so itself. Without an answer only what is
    # certain without history gets reported, and nothing is remembered as read.
    except SQLAlchemyError, RecorderDidNotAnswer:
        LOGGER.debug(
            "Spook could not read state history for %s",
            ", ".join(previous_answers),
            exc_info=True,
        )
        return False

    for entity_id, previous in previous_answers.items():
        states, complete = recorded.get(entity_id, (set(), False))
        knowledge = _knowledge(hass, entity_id)
        # Taken in before the answer is written down: these are what the
        # answer is about, not news that makes it stale.
        knowledge.seen |= states
        if previous is None:
            knowledge.answer = HistoryAnswer(
                complete=complete, asked_at=started, read_until=started
            )
            knowledge.only_text = entity_id in numbers
        # Only added to the answer it continues. One dropped meanwhile,
        # because the entity showed something new, is read in full next time.
        elif knowledge.answer is previous:
            knowledge.answer = replace(
                previous, complete=previous.complete and complete, read_until=started
            )
            knowledge.only_text |= entity_id in numbers

    return True


@dataclass(slots=True)
class _Look:
    """One look at an entity: what it can be, and what it was asked to be."""

    state: State
    known: set[str]
    unknown: set[str]
    # Whether core writes nothing outside of what is known.
    kept: bool
    # Whether it can be any number too, on top of what is known.
    always_a_number: bool = False
    # Whether a list of states has one it can be in, per list asked about.
    _can_be_one_of: dict[frozenset[str], bool] = field(default_factory=dict)

    def can_be(self, state: str) -> bool:
        """Return whether the entity can be in a state."""
        return state in self.known or (
            self.always_a_number and _reads_as_a_number(self.state.domain, state)
        )

    def can_be_one_of(self, listed: frozenset[str]) -> bool:
        """Return whether the entity can be in any of these states.

        Worked out once per list. Every state of a comparison is asked about
        with the list it is in, and going through all of it each time takes
        a list of thousands millions of steps.
        """
        if (known := self._can_be_one_of.get(listed)) is None:
            known = self._can_be_one_of[listed] = any(map(self.can_be, listed))
        return known


async def _async_look(
    hass: HomeAssistant, entity_id: str, states: set[str]
) -> _Look | None:
    """Look at an entity as it is right now, if its states can be checked.

    What it is in and offers is noted first, so it counts from then on, also
    once it is gone again.
    """
    if (entity := entity_object(hass, entity_id)) is None:
        return None
    if (state := hass.states.get(entity_id)) is None:
        return None

    domain = split_entity_id(entity_id)[0]
    fixed = await async_domain_states(hass, domain)
    # A domain core has an enum for, which did not come, is not checked on
    # the options alone: they never were all of it.
    if fixed is None and domain in _STATE_ENUMS:
        return None

    # Whether it is checked at all is down to what it is right now. What it
    # offered or was before only adds to what it can be: a sensor that was
    # an enum once may be a plain one now, under the same entity ID.
    offered = _offered(domain, state)
    if fixed is None and not offered:
        if _is_held_to_a_number(domain, entity):
            return _look_at_a_number(hass, domain, state, states)
        return None

    knowledge = _knowledge(hass, entity_id)
    knowledge.see(state.state)
    knowledge.offered |= offered

    # It was a number when the recorder was asked, and is not now. The numbers
    # left out then count as much as any other state, so all of it is read
    # again.
    if knowledge.only_text:
        knowledge.answer = None
        knowledge.only_text = False

    known = {*_ALWAYS_VALID, *(fixed or ()), *knowledge.offered, *knowledge.seen}
    return _Look(
        state=state,
        known=known,
        unknown=states - known,
        kept=_set_is_kept(domain, entity),
    )


def _look_at_a_number(
    hass: HomeAssistant, domain: str, state: State, states: set[str]
) -> _Look | None:
    """Look at an entity core holds to a number, or not if it was ever text.

    A number is no news, so it is not noted: a sensor has a new one all day,
    and each would have its whole history read again.
    """
    knowledge = _knowledge(hass, state.entity_id)
    if _contradicts_a_number(domain, state.state):
        knowledge.see(state.state)

    look = _Look(
        state=state,
        known={*_ALWAYS_VALID},
        unknown=set(),
        kept=True,
        always_a_number=True,
    )
    look.unknown = {named for named in states if not look.can_be(named)}

    # It was something else before, like an enum, or something outside of its
    # integration writes its state. Core holding it to a number says little
    # then.
    if look.unknown and (
        knowledge.offered
        or any(_contradicts_a_number(domain, seen) for seen in knowledge.seen)
    ):
        return None
    return look


async def async_unknown_states(
    hass: HomeAssistant,
    pairs: Iterable[tuple[str, str | ComparedState]],
) -> set[UnknownState]:
    """Return the (entity ID, state) pairs whose entity is never in that state.

    An entity without a state is passed over: whether it exists is another
    repair's business. So is one whose states are not a fixed set, and one
    its domain did not load itself.

    Where core keeps the set, a state that differs from a known one in case
    alone is always reported: `On` next to a real `on` is never meant.
    Anything else outside of it only with the whole history, in case Spook
    reads core wrong. Where core does not keep it, only the case slip, and
    only with the whole history: such an entity can be in anything, and the
    history is all there is to say what it has been.

    An entity core holds to a number is kept to that the same way. Text that
    is no number is reported, unless its history has any. Always with the
    whole history, a case slip too.

    A state compared as what it must not be, or as one of a list, can be
    one the entity is never in, and work fine all the same: see
    `_works_anyway`. Those only get the case slip reported, or, for a
    list, everything when nothing in it can ever be.
    """
    states_by_entity: dict[str, set[str]] = defaultdict(set)
    named_by_entity: dict[str, set[str | ComparedState]] = defaultdict(set)
    for entity_id, named in pairs:
        states_by_entity[entity_id].add(_state_of(named))
        named_by_entity[entity_id].add(named)

    stop_noting = _async_note_signs_of_text(hass, states_by_entity)
    try:
        return await _async_look_and_ask(hass, states_by_entity, named_by_entity)
    finally:
        stop_noting()


async def _async_look_and_ask(
    hass: HomeAssistant,
    states_by_entity: Mapping[str, set[str]],
    named_by_entity: Mapping[str, set[str | ComparedState]],
) -> set[UnknownState]:
    """Return what is unknown, from memory first and then from the recorder."""
    # Worked out from memory first: the fixed states, the options, and every
    # state ever seen. In a normal house that settles all of it.
    suspects: dict[str, _Look] = {}
    for entity_id, states in states_by_entity.items():
        if (look := await _async_look(hass, entity_id, states)) and look.unknown:
            suspects[entity_id] = look

    # What is left goes to the recorder, all of it in one go, and only for
    # entities it keeps a history of. All of the history when it has not
    # answered for a while, otherwise only what it wrote since.
    with_history = (
        {entity_id for entity_id in suspects if is_entity_recorded(hass, entity_id)}
        if recorder_can_answer(hass)
        else set()
    )
    now = dt_util.utcnow()
    if to_ask := answers_to_continue(
        {entity_id: _knowledge(hass, entity_id).answer for entity_id in with_history},
        now,
    ):
        numbers = frozenset(
            entity_id for entity_id in to_ask if suspects[entity_id].always_a_number
        )
        if not await _async_ask_the_recorder(hass, to_ask, numbers):
            # What it said before stops where it was read, and what the
            # entity went through since is unread. Going by it as the whole
            # history would report something the entity may well have had.
            with_history = set()

        now = dt_util.utcnow()

    return await _async_findings(hass, suspects, named_by_entity, with_history, now)


def _state_of(named: str | ComparedState) -> str:
    """Return the state itself, however it was compared."""
    return named.state if isinstance(named, ComparedState) else named


def _works_anyway(named: str | ComparedState, look: _Look) -> bool:
    """Return whether a comparison works, while naming a state never there.

    A state held to not be one the entity is never in always holds: that
    is how a guard is written, `not in ['unavailable', 'unknown', 'none']`.
    And a list matches as long as any state in it can happen. A case slip
    is not asked about here: that one never works the way it reads.
    """
    if not isinstance(named, ComparedState):
        return False
    return named.negative or look.can_be_one_of(named.listed)


def _is_reported(
    named: str | ComparedState, look: _Look, folded: set[str], *, whole: bool
) -> bool:
    """Return whether a state named, outside of what is known, is reported.

    ``folded`` is what is known, case folded, and ``whole`` says whether
    Spook has the whole history of the entity.
    """
    case_slip = _state_of(named).casefold() in folded
    if not case_slip and _works_anyway(named, look):
        return False

    # Any text in its history would show it is no number after all.
    if look.always_a_number:
        return whole
    if look.kept:
        return case_slip or whole
    return case_slip and whole


async def _async_findings(
    hass: HomeAssistant,
    suspects: dict[str, _Look],
    named_by_entity: Mapping[str, set[str | ComparedState]],
    with_history: set[str],
    now: datetime,
) -> set[UnknownState]:
    """Return what is still unknown, looking at every suspect once more.

    Looked at again after asking: the entity may have changed meanwhile, and
    what it is in now counts as much as what it was in before.
    """
    found: set[UnknownState] = set()
    for entity_id, before in suspects.items():
        if (look := await _async_look(hass, entity_id, before.unknown)) is None:
            continue

        answer = _knowledge(hass, entity_id).answer
        # An entity that changed while the recorder was asked may have passed
        # through something the recorder has not written yet. Its history is
        # not whole this round; the next one reads what came since. A number
        # that became another number is what a sensor does all day, and no
        # reason to wait: a busy one would never get its turn. Text it showed
        # or offered in between is noted, see `_async_note_signs_of_text`.
        history_is_whole = (
            entity_id in with_history
            and answer is not None
            and answer.holds(now)
            and answer.complete
            and (
                look.always_a_number
                or look.state.last_updated == before.state.last_updated
            )
        )
        folded = {candidate.casefold() for candidate in look.known}
        for named in named_by_entity[entity_id]:
            state = _state_of(named)
            if state in look.unknown and _is_reported(
                named, look, folded, whole=history_is_whole
            ):
                found.add(
                    UnknownState(
                        entity_id=entity_id,
                        state=named,
                        suggestion=suggest_name(state, look.known),
                        always_a_number=look.always_a_number,
                    )
                )

    return found

"""Spook - Your homie. Why something happened, and why it did not.

Home Assistant writes a context with every change: an ID, the ID of the
context it came from, and the user who asked, if anybody did. The logbook
reads one step of that to say "triggered by" or "changed by". These read
it all the way back, and say where each step came from: the state now, the
recorder, or a trace of an automation or script.

What is not on record is not made up. A step the records do not reach says
so, and the chain stops there.

Kept here rather than in one of the tools, so neither imports the other.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import json
import re
from typing import TYPE_CHECKING, Any, Final, override

import probatio
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import aliased

from homeassistant.components.automation import (
    DOMAIN as AUTOMATION_DOMAIN,
    EVENT_AUTOMATION_RELOADED,
    EVENT_AUTOMATION_TRIGGERED,
)
from homeassistant.components.recorder.db_schema import (
    EventData,
    Events,
    EventTypes,
    RecorderRuns,
    States,
    StatesMeta,
)
from homeassistant.components.recorder.models import (
    bytes_to_ulid_or_none,
    bytes_to_uuid_hex_or_none,
    process_timestamp,
    ulid_to_bytes_or_none,
)
from homeassistant.components.script import (
    DOMAIN as SCRIPT_DOMAIN,
    EVENT_SCRIPT_STARTED,
)
from homeassistant.components.trace.const import DATA_TRACE, DEFAULT_STORED_TRACES
from homeassistant.components.trace.util import async_restore_traces
from homeassistant.const import (
    ATTR_AREA_ID,
    ATTR_DEVICE_ID,
    ATTR_ENTITY_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
    ATTR_RESTORED,
    CONF_ACTION,
    CONF_DOMAIN,
    CONF_ENABLED,
    CONF_EXCLUDE,
    CONF_SERVICE,
    CONF_SERVICE_DATA,
    CONF_TARGET,
    CONF_TYPE,
    ENTITY_MATCH_ALL,
    EVENT_CALL_SERVICE,
    EVENT_HOMEASSISTANT_START,
    EVENT_HOMEASSISTANT_STARTED,
    SERVICE_RELOAD,
    STATE_OFF,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN, valid_entity_id
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.json import ExtendedJSONEncoder
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)
from homeassistant.helpers.template import is_template_string
from homeassistant.util import dt as dt_util
from homeassistant.util.json import json_loads_object

from ..const import LOGGER
from ..llm_tools.people import person_of_user
from ..recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from ..references.attribute_checking import recorder_metadata_ids

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Iterator

    from sqlalchemy.orm import Session

    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant, State
    from homeassistant.util.json import JsonObjectType

# How many steps back `why` follows a chain. Five covers a script called by
# an automation that reacted to a button somebody pressed, and then some.
MAX_DEPTH: Final = 5

# Where a finding comes from, so a model can say how sure it is.
FROM_LIVE_STATE: Final = "live_state"
FROM_RECORDER_STATE: Final = "recorder_state"
FROM_RECORDER_EVENT: Final = "recorder_event"
FROM_TRACE: Final = "trace"
FROM_CONFIGURATION: Final = "configuration"

DEFAULT_WINDOW: Final = timedelta(days=1)

# How much is read of one context. A scene can change a lot of entities at
# once, all in one context, and none of that many is needed to tell why.
_ROWS_PER_CONTEXT: Final = 100

# How many states of one entity `why_not` reads in a window. A sensor can
# change every few seconds; a summary of the first this many does the job.
_STATES_PER_WINDOW: Final = 2000

# How many runs of the automations `why_not` reads in a window.
_RUNS_PER_WINDOW: Final = 5000

# How long after Home Assistant started a first state still counts as one
# that came with the start. Integrations take a while to set up. Also how
# long the setup before the start may take.
_STARTED_WITHIN: Final = timedelta(minutes=10)

# How much later than a change a run may start and still be its cause. The
# trace starts before the action runs, but the clocks of the recorder and of
# a trace are read at slightly different moments.
_RUN_SLACK: Final = timedelta(seconds=1)

# How far apart two records of one write may be. They keep the same moment,
# down to the float the recorder stores it as.
_SAME_WRITE: Final = timedelta(milliseconds=1)

# How far apart the moments of one row may read, as a datetime and as the
# float the recorder stores. A removal and the state that follows it can be
# well under a millisecond apart.
_SAME_ROW: Final = timedelta(microseconds=10)

# How long before an entity is set up again a reload may be on record and
# still be what did it, and how long after. A reload is called before the
# entities go, and Home Assistant says an automation reload is done after
# they are back.
_RELOAD_BEFORE: Final = timedelta(minutes=1)
_RELOAD_AFTER: Final = timedelta(seconds=10)

# The events Home Assistant fires once a reload of a domain is done.
_RELOADED: Final = {
    EVENT_AUTOMATION_RELOADED: AUTOMATION_DOMAIN,
    "scene_reloaded": "scene",
}

_UNAVAILABLE: Final = frozenset({STATE_UNAVAILABLE, STATE_UNKNOWN})
_TARGET_KEYS: Final = (
    CONF_EXCLUDE,
    ATTR_ENTITY_ID,
    ATTR_DEVICE_ID,
    ATTR_AREA_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
)
_TOP_LEVEL_CONDITION: Final = re.compile(r"condition/(\d+)")

# The events of Home Assistant itself that a context can start with.
_STARTING: Final = frozenset({EVENT_HOMEASSISTANT_START, EVENT_HOMEASSISTANT_STARTED})

# Runs are told apart from the events that started them.
_RUN_EVENTS: Final = {
    EVENT_AUTOMATION_TRIGGERED: AUTOMATION_DOMAIN,
    EVENT_SCRIPT_STARTED: SCRIPT_DOMAIN,
}

DEVICE_ITSELF: Final = (
    "The change came in with a context of its own and no user: the device "
    "itself, or somebody at the device. Home Assistant cannot tell these apart."
)

NOT_LOADED: Final = (
    "Home Assistant marked it unavailable itself, as restored: the entity is "
    "registered, but what provides it is not loaded, like while its "
    "integration is reloaded, unloaded or not set up yet."
)

SET_UP_AGAIN: Final = (
    "It is the first state after the entity was added again, like after a "
    "reload of its integration: right before it, Home Assistant held no "
    "state of it at all. Whether the value came from the device or was "
    "restored from before, Home Assistant does not record."
)

SET_UP_AT_START: Final = (
    "It is the first state of the entity after Home Assistant restarted: it "
    "was set up while Home Assistant started. Whether the value came from the "
    "device or was restored from before the restart, Home Assistant does not "
    "record."
)

BACK_FROM_UNAVAILABLE: Final = (
    "It came back from unavailable, in a context of its own and without a "
    "user: the device reconnecting, or its integration being set up again, "
    "like after a reload or a restart. Home Assistant writes both the same "
    "way, and the recorder does not keep the mark that tells them apart."
)


class WhyError(Exception):
    """Raised when there is nothing to explain. The message is for a model.

    The reason is the same in one word, for who words it in another language.
    """

    def __init__(self, message: str, reason: str) -> None:
        """Keep the reason next to the message."""
        super().__init__(message)
        self.reason = reason


def entity_id_argument(value: str) -> str:
    """Return the entity ID a model asked about, without stray spaces or capitals.

    Done here and not with probatio's Strip and Lower: once Home Assistant
    converts the schema for a model, those turn a plain string into an
    `allOf` with formats no JSON Schema knows.
    """
    entity_id = value.strip().lower()
    if not valid_entity_id(entity_id):
        msg = f"Not an entity ID: {value}"
        raise probatio.Invalid(msg)
    return entity_id


def time_argument(value: str) -> datetime:
    """Return a moment a model gave, in local time when it gives no offset."""
    try:
        moment = dt_util.parse_datetime(value.strip(), raise_on_error=True)
    except ValueError:
        msg = f"Not an ISO 8601 datetime: {value}"
        raise probatio.Invalid(msg) from None

    # Home Assistant reads a moment without an offset as its own time.
    return dt_util.as_utc(moment)


# The window a tool looks in, as both `why_not` and `timeline` take it.
WINDOW_ARGUMENTS: Final = {
    probatio.Optional(
        "start_time",
        description=(
            "Start of the window as an ISO 8601 datetime. Local time is "
            "used when no UTC offset is given (default: 24 hours before "
            "end_time). No earlier than the recorder keeps."
        ),
    ): probatio.All(str, time_argument),
    probatio.Optional(
        "end_time",
        description=(
            "End of the window as an ISO 8601 datetime. Local time is "
            "used when no UTC offset is given (default: now)."
        ),
    ): probatio.All(str, time_argument),
}


def as_time(moment: datetime) -> str:
    """Return a moment as a local ISO 8601 time, the way the history tool does."""
    return dt_util.as_local(moment).isoformat(timespec="seconds")


def spoken_time(moment: datetime | str | None) -> str:
    """Return a moment the way people say it, in the time zone of the house.

    Today and yesterday by name, anything older by its date. For the
    summaries: the fields keep the ISO time, which a model can count with.
    """
    if isinstance(moment, str):
        moment = dt_util.parse_datetime(moment)
    if moment is None:
        return "at an unknown moment"

    local = dt_util.as_local(moment)
    clock = local.strftime("%H:%M")
    days_ago = (dt_util.now().date() - local.date()).days
    if days_ago == 0:
        return f"today at {clock}"
    if days_ago == 1:
        return f"yesterday at {clock}"
    return f"on {local.date().isoformat()} at {clock}"


def _moment(value: Any) -> datetime | None:
    """Return a moment from a trace, which holds it as a datetime or a string."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        return dt_util.parse_datetime(value)
    return None


def _plain(value: Any) -> Any:
    """Return a trace as JSON would hold it, the way trace__get_trace does.

    A trace in memory holds states and datetimes as objects, a restored one
    as what JSON made of them. Read one way, both are the same.
    """
    return json.loads(
        json.dumps(value, cls=ExtendedJSONEncoder), parse_constant=lambda _: None
    )


def _name(hass: HomeAssistant, entity_id: str) -> str:
    """Return what an entity is called, its ID when it has no name anymore."""
    if (state := hass.states.get(entity_id)) is not None:
        return state.name
    if (entry := er.async_get(hass).async_get(entity_id)) is not None and (
        name := entry.name or entry.original_name
    ):
        return name
    return entity_id


def sources(*found: Iterable[str]) -> list[str]:
    """Return where something was read, in a fixed order."""
    order = (
        FROM_LIVE_STATE,
        FROM_RECORDER_STATE,
        FROM_RECORDER_EVENT,
        FROM_TRACE,
        FROM_CONFIGURATION,
    )
    seen = set().union(*found)
    return [source for source in order if source in seen]


@dataclass(slots=True)
class _Context:
    """A context, as far as it is known, and where that came from."""

    id: str
    parent_id: str | None = None
    user_id: str | None = None
    found_in: set[str] = field(default_factory=set)

    def learn(self, parent_id: str | None, user_id: str | None, source: str) -> None:
        """Take in what another record of this context says about it."""
        self.parent_id = self.parent_id or parent_id
        self.user_id = self.user_id or user_id
        self.found_in.add(source)


# A change is told by several records, each adding to it.
@dataclass(slots=True)
class _Change:  # pylint: disable=too-many-instance-attributes
    """A state change of one entity."""

    entity_id: str
    to: str | None
    when: datetime
    context: _Context
    old: str | None = None
    old_known: bool = False
    found_in: set[str] = field(default_factory=set)
    # A write that only changed attributes, told as itself.
    attributes_only: bool = False


def _record_of(changes: list[_Change], change: _Change) -> tuple[_Change | None, bool]:
    """Return the record of the same write as a change, and if more could be it.

    A context can hold several writes of one entity, like on, off and on
    again in one run, so the moment counts too. The state now, the recorder
    and a trace keep the same moment of one write, to the microsecond, so
    that is matched first. Only when none matches exactly is a record a
    moment off taken, and only when it is the one record that close.
    """
    same = [
        known
        for known in changes
        if known.entity_id == change.entity_id and known.to == change.to
    ]
    if exact := next((known for known in same if known.when == change.when), None):
        return exact, False

    near = [known for known in same if abs(known.when - change.when) <= _SAME_WRITE]
    if len(near) == 1:
        return near[0], False
    return None, len(near) > 1


@dataclass(slots=True)
class _Event:
    """An event the recorder kept, or a trace held."""

    event_type: str
    when: datetime
    data: dict[str, Any]
    context: _Context
    found_in: set[str] = field(default_factory=set)


# A run is told by many records, each adding to it.
@dataclass(slots=True)
class _Run:  # pylint: disable=too-many-instance-attributes
    """One run of an automation or script."""

    domain: str
    entity_id: str | None
    name: str | None
    when: datetime
    run_id: str | None = None
    trigger: dict[str, Any] | None = None
    trigger_description: str | None = None
    steps: list[dict[str, Any]] = field(default_factory=list)
    # The configuration the run ran, as its trace keeps it.
    config: Any = None
    found_in: set[str] = field(default_factory=set)


@dataclass(slots=True)
class _Recorded:
    """What the recorder holds of one context."""

    changes: list[_Change] = field(default_factory=list)
    events: list[_Event] = field(default_factory=list)


def _context_from_row(
    id_bin: bytes | None, parent_bin: bytes | None, user_bin: bytes | None
) -> tuple[str | None, str | None, str | None]:
    """Return a context the recorder kept as bytes, as Home Assistant has it."""
    return (
        bytes_to_ulid_or_none(id_bin),
        bytes_to_ulid_or_none(parent_bin),
        bytes_to_uuid_hex_or_none(user_bin),
    )


def _change_from_row(
    entity_id: str,
    state: str | None,
    old_state: str | None,
    old_state_id: int | None,
    updated_ts: float | None,
    *context_bins: bytes | None,
) -> _Change | None:
    """Return a state change from a row of the recorder."""
    context_id, parent_id, user_id = _context_from_row(*context_bins)
    if context_id is None or updated_ts is None:
        return None
    return _Change(
        entity_id=entity_id,
        to=state,
        when=dt_util.utc_from_timestamp(updated_ts),
        context=_Context(context_id, parent_id, user_id, {FROM_RECORDER_STATE}),
        old=old_state,
        old_known=old_state_id is not None,
        found_in={FROM_RECORDER_STATE},
    )


def _event_from_row(
    event_type: str,
    fired_ts: float | None,
    shared_data: str | None,
    *context_bins: bytes | None,
) -> _Event | None:
    """Return an event from a row of the recorder."""
    context_id, parent_id, user_id = _context_from_row(*context_bins)
    if context_id is None or fired_ts is None:
        return None
    try:
        data = json_loads_object(shared_data) if shared_data else {}
    except ValueError:
        data = {}
    return _Event(
        event_type=event_type,
        when=dt_util.utc_from_timestamp(fired_ts),
        data=dict(data),
        context=_Context(context_id, parent_id, user_id, {FROM_RECORDER_EVENT}),
        found_in={FROM_RECORDER_EVENT},
    )


def _read_contexts(hass: HomeAssistant, context_ids: list[str]) -> dict[str, _Recorded]:
    """Return the states and events the recorder kept of these contexts.

    Runs in the recorder's threads. Read by the index the recorder keeps on
    context, the same lookup the logbook makes for "triggered by".
    """
    found = {context_id: _Recorded() for context_id in context_ids}
    wanted = [
        binary
        for context_id in context_ids
        if (binary := ulid_to_bytes_or_none(context_id)) is not None
    ]
    if not wanted:
        return found

    old = aliased(States)
    with session_scope(hass=hass, read_only=True) as session:
        state_rows = session.execute(
            select(
                StatesMeta.entity_id,
                States.state,
                old.state,
                States.old_state_id,
                States.last_updated_ts,
                States.context_id_bin,
                States.context_parent_id_bin,
                States.context_user_id_bin,
            )
            .join(StatesMeta, States.metadata_id == StatesMeta.metadata_id)
            .outerjoin(old, States.old_state_id == old.state_id)
            .where(States.context_id_bin.in_(wanted))
            .order_by(States.last_updated_ts)
            .limit(_ROWS_PER_CONTEXT)
        ).all()
        event_rows = session.execute(
            select(
                EventTypes.event_type,
                Events.time_fired_ts,
                EventData.shared_data,
                Events.context_id_bin,
                Events.context_parent_id_bin,
                Events.context_user_id_bin,
            )
            .join(EventTypes, Events.event_type_id == EventTypes.event_type_id)
            .outerjoin(EventData, Events.data_id == EventData.data_id)
            .where(Events.context_id_bin.in_(wanted))
            .order_by(Events.time_fired_ts)
            .limit(_ROWS_PER_CONTEXT)
        ).all()

    for row in state_rows:
        if (change := _change_from_row(*row)) is not None and (
            change.context.id in found
        ):
            found[change.context.id].changes.append(change)

    for row in event_rows:
        if (event := _event_from_row(*row)) is not None and event.context.id in found:
            found[event.context.id].events.append(event)

    return found


def _read_change(
    hass: HomeAssistant, entity_id: str, at_or_before: float
) -> _Change | None:
    """Return the newest state change of an entity at or before a moment.

    Runs in the recorder's threads. A row that only changed attributes
    keeps its last changed apart; the one that changed the state does not.
    """
    instance = get_instance(hass)
    old = aliased(States)
    with session_scope(hass=hass, read_only=True) as session:
        metadata_ids = recorder_metadata_ids(
            session, [entity_id], instance.max_bind_vars
        )
        if not metadata_ids:
            return None

        row = session.execute(
            select(
                States.state,
                old.state,
                States.old_state_id,
                States.last_updated_ts,
                States.context_id_bin,
                States.context_parent_id_bin,
                States.context_user_id_bin,
            )
            .outerjoin(old, States.old_state_id == old.state_id)
            .where(
                States.metadata_id == next(iter(metadata_ids)),
                States.last_updated_ts <= at_or_before,
                or_(
                    States.last_changed_ts.is_(None),
                    States.last_changed_ts == States.last_updated_ts,
                ),
            )
            .order_by(States.last_updated_ts.desc())
            .limit(1)
        ).first()

    return None if row is None else _change_from_row(entity_id, *row)


def _read_start_of(hass: HomeAssistant, moment: float) -> float | None:
    """Return when Home Assistant started, if a change came with that start.

    Runs in the recorder's threads. Home Assistant sets up its integrations
    before it fires its start, and the slow ones go on after it. So a state
    written during setup is older than the start event of its own run. The
    recorder starts a run of its own before any of that, and that run says
    which start event a state belongs to. A run without a start event, like
    after the recorder lost its database, is not Home Assistant starting.
    """
    within = _STARTED_WITHIN.total_seconds()
    with session_scope(hass=hass, read_only=True) as session:
        run_started = session.execute(
            select(RecorderRuns.start)
            .where(RecorderRuns.start <= dt_util.utc_from_timestamp(moment))
            .order_by(RecorderRuns.start.desc())
            .limit(1)
        ).scalar()
        if run_started is None:
            return None

        run_start = process_timestamp(run_started).timestamp()
        # A start event of the next run is not this one's: a run that never
        # got to its start, cut short by a restart, has none.
        next_run_started = session.execute(
            select(RecorderRuns.start)
            .where(RecorderRuns.start > run_started)
            .order_by(RecorderRuns.start)
            .limit(1)
        ).scalar()
        in_this_run = [
            Events.time_fired_ts >= run_start,
            Events.time_fired_ts <= run_start + within,
        ]
        if next_run_started is not None:
            next_run_start = process_timestamp(next_run_started).timestamp()
            in_this_run.append(Events.time_fired_ts < next_run_start)
        started = session.execute(
            select(Events.time_fired_ts)
            .join(EventTypes, Events.event_type_id == EventTypes.event_type_id)
            .where(EventTypes.event_type == EVENT_HOMEASSISTANT_START, *in_this_run)
            .order_by(Events.time_fired_ts)
            .limit(1)
        ).scalar()

    if started is None or moment - started > within:
        return None
    return started


@dataclass(slots=True, frozen=True)
class _Reload:
    """A reload on record that sets an entity up again."""

    when: datetime
    what: str


def _reloads_its_entry(data: dict[str, Any], entry: er.RegistryEntry | None) -> bool:
    """Return whether a reload of config entries names the entity's own one.

    By its ID, or by the entity. One by device or area is not followed.
    """
    service_data = data.get("service_data")
    if entry is None or not isinstance(service_data, dict):
        return False
    if entry.config_entry_id and service_data.get("entry_id") == entry.config_entry_id:
        return True
    return entry.entity_id in _list(service_data.get(ATTR_ENTITY_ID))


def _reloads_entity(
    event_type: str, data: dict[str, Any], entry: er.RegistryEntry | None, domain: str
) -> str | None:
    """Return what a recorded event reloaded, when that sets the entity up again.

    Only what names the entity's own domain, integration or config entry
    counts, or everything at once.
    """
    if _RELOADED.get(event_type) == domain:
        return event_type
    if event_type != EVENT_CALL_SERVICE:
        return None

    called_domain, service = data.get("domain"), data.get("service")
    action = f"{called_domain}.{service}"
    if service == SERVICE_RELOAD:
        platform = None if entry is None else entry.platform
        return action if called_domain in (domain, platform) else None
    if called_domain != HOMEASSISTANT_DOMAIN:
        return None
    if service == "reload_all" or (
        service == "reload_config_entry" and _reloads_its_entry(data, entry)
    ):
        return action
    return None


def _read_reload_around(
    hass: HomeAssistant,
    entity_id: str,
    entry: er.RegistryEntry | None,
    moment: float,
) -> _Reload | None:
    """Return the reload on record around a moment that set an entity up again.

    Runs in the recorder's threads. The newest one before the moment wins,
    else the first one right after it. Only an event that says a reload is
    done can be after it: the call of a reload action comes first.
    """
    domain = entity_id.partition(".")[0]
    with session_scope(hass=hass, read_only=True) as session:
        rows = session.execute(
            select(EventTypes.event_type, Events.time_fired_ts, EventData.shared_data)
            .join(EventTypes, Events.event_type_id == EventTypes.event_type_id)
            .outerjoin(EventData, Events.data_id == EventData.data_id)
            .where(
                or_(
                    EventTypes.event_type.in_(list(_RELOADED)),
                    # Only the calls of a reload action, in a busy house
                    # most calls in a minute are something else.
                    and_(
                        EventTypes.event_type == EVENT_CALL_SERVICE,
                        EventData.shared_data.like('%"reload%'),
                    ),
                ),
                Events.time_fired_ts >= moment - _RELOAD_BEFORE.total_seconds(),
                Events.time_fired_ts <= moment + _RELOAD_AFTER.total_seconds(),
            )
            .order_by(Events.time_fired_ts)
            .limit(_ROWS_PER_CONTEXT)
        ).all()

    found: list[_Reload] = []
    for event_type, fired_ts, shared_data in rows:
        if event_type == EVENT_CALL_SERVICE and fired_ts > moment:
            continue
        try:
            data = json_loads_object(shared_data) if shared_data else {}
        except ValueError:
            continue
        if what := _reloads_entity(event_type, dict(data), entry, domain):
            found.append(_Reload(dt_util.utc_from_timestamp(fired_ts), what))

    before = [reload for reload in found if reload.when.timestamp() <= moment]
    if before:
        return before[-1]
    return next(iter(found), None)


def _read_removed_before(
    hass: HomeAssistant, entity_id: str, before: float
) -> datetime | None:
    """Return when an entity was removed, if that is its last row before a moment.

    Runs in the recorder's threads. The recorder keeps a removal from the
    state machine as a row without a state: NULL, not an empty string,
    which is a state like any other, of a text for example.
    """
    instance = get_instance(hass)
    with session_scope(hass=hass, read_only=True) as session:
        metadata_ids = recorder_metadata_ids(
            session, [entity_id], instance.max_bind_vars
        )
        if not metadata_ids:
            return None

        row = session.execute(
            select(States.last_updated_ts, States.state)
            .where(
                States.metadata_id == next(iter(metadata_ids)),
                States.last_updated_ts < before,
            )
            .order_by(States.last_updated_ts.desc())
            .limit(1)
        ).first()

    if row is None or row.state is not None:
        return None
    return dt_util.utc_from_timestamp(row.last_updated_ts)


async def _async_traces(hass: HomeAssistant) -> dict[str, list[BaseTrace]]:
    """Return the stored traces, of runs and of triggers that did not fire.

    By the key the trace integration keeps them under: the domain and the
    unique ID of the automation or script. Restored from disk first, as the
    trace tools of Home Assistant do: until somebody asks, the traces of
    before the last restart are not loaded.
    """
    if DATA_TRACE not in hass.data:
        return {}

    await async_restore_traces(hass)
    return {
        key: list(buckets.all_traces())
        for key, buckets in list(hass.data[DATA_TRACE].items())
    }


def _told(trace: BaseTrace) -> tuple[dict[str, Any], bool]:
    """Return a trace as JSON would hold it, and whether nothing triggered."""
    return _plain(trace.as_extended_dict()), trace.not_triggered


def _trace_entity_id(hass: HomeAssistant, key: str) -> str | None:
    """Return the automation or script a trace is of."""
    domain, _, item_id = key.partition(".")
    return er.async_get(hass).async_get_entity_id(domain, domain, item_id)


def _steps(extended: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the steps of a trace in the order they ran."""
    steps = [
        step for elements in (extended.get("trace") or {}).values() for step in elements
    ]
    steps.sort(key=lambda step: str(step.get("timestamp")))
    return steps


def _trigger_of(steps: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the trigger variables a run started with, if any."""
    for step in steps:
        if str(step.get("path", "")).startswith("trigger"):
            trigger = (step.get("changed_variables") or {}).get("trigger")
            return trigger if isinstance(trigger, dict) else None
    return None


def _run_from_trace(hass: HomeAssistant, key: str, trace: BaseTrace) -> _Run:
    """Return a run, as its trace tells it."""
    extended = _plain(trace.as_extended_dict())
    steps = _steps(extended)
    trigger = _trigger_of(steps)
    entity_id = _trace_entity_id(hass, key)
    domain = key.partition(".")[0]
    return _Run(
        domain=domain,
        entity_id=entity_id,
        name=None if entity_id is None else _name(hass, entity_id),
        when=_moment(extended["timestamp"]["start"]) or dt_util.utcnow(),
        run_id=trace.run_id,
        trigger=trigger,
        trigger_description=extended.get("trigger")
        or (trigger or {}).get("description"),
        steps=steps,
        config=extended.get("config"),
        found_in={FROM_TRACE},
    )


def entities_targeted(
    hass: HomeAssistant, target: dict[str, Any], action: str | None = None
) -> set[str]:
    """Return the entities a target reaches, the way an action call reads it.

    Through Home Assistant's own helper: an area reaches the entities in it
    and on its devices, and so on, as the registries are now. An action of
    an entity domain, like `switch.turn_on`, only reaches the entities of
    that domain. Other actions, like `homeassistant.turn_on` or those of an
    integration, are taken to reach whatever they target.
    """
    domain = None if action is None else action.partition(".")[0]
    entity_domain = domain in hass.data.get(DATA_INSTANCES, {})

    # All of them: Home Assistant reads this itself, before its target
    # helper, as every entity of the action's domain.
    # What an exclusion takes out, Home Assistant resolves with rules of its
    # own: hidden entities in an excluded area go too.
    if ENTITY_MATCH_ALL in _list(target.get(ATTR_ENTITY_ID)):
        try:
            excluded = async_extract_excluded_entity_ids(
                hass,
                TargetSelection(
                    {key: target[key] for key in _TARGET_KEYS if key in target}
                ),
            )
        except TypeError, ValueError:
            excluded = set()
        return (
            set(hass.states.async_entity_ids(domain if entity_domain else None))
            - excluded
        )

    entity_ids = _targeted(hass, target)
    if entity_domain:
        return {
            entity_id for entity_id in entity_ids if entity_id.startswith(f"{domain}.")
        }
    return entity_ids


def _targeted(hass: HomeAssistant, target: dict[str, Any]) -> set[str]:
    """Return every entity a target reaches, of any domain."""
    selection = TargetSelection(
        {key: target[key] for key in _TARGET_KEYS if key in target}
    )
    if not selection.has_any_target:
        return set()
    try:
        selected = async_extract_referenced_entity_ids(hass, selection)
    except TypeError, ValueError:
        return set()
    return selected.referenced | selected.indirectly_referenced


def _step_action(step: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """Return the action a step called and its target, None if it called none."""
    params = (step.get("result") or {}).get("params")
    if not isinstance(params, dict):
        return None
    target: dict[str, Any] = {}
    for part in (params.get("service_data"), params.get("target")):
        if isinstance(part, dict):
            target.update(part)
    return f"{params.get('domain')}.{params.get('service')}", target


def _config_at(config: Any, path: str) -> Any:
    """Return the step of a configuration a trace path points at, if any.

    A trace says "action/0/parallel/1/sequence/0" where the configuration as
    written can say `actions`, can hold one step where a list goes, and can
    leave out a `sequence` around a step of its own, or around a list of
    steps that is a branch of a parallel.
    """
    node = config
    for part in path.split("/"):
        if isinstance(node, list) and part.isdigit():
            index = int(part)
            node = node[index] if index < len(node) else None
        elif isinstance(node, dict) and part.isdigit():
            node = node if part == "0" else None
        elif isinstance(node, list) and part == "sequence":
            continue
        elif isinstance(node, dict):
            key = "actions" if part == "action" and part not in node else part
            if key not in node and key == "sequence":
                continue
            node = node.get(key)
        else:
            return None
    return node


def _step_call(
    hass: HomeAssistant, step: dict[str, Any], config: Any
) -> tuple[str, dict[str, Any]] | None:
    """Return the action a trace step called and its target, None if none.

    A device action leaves no call in its step, so what it calls is read
    from the configuration at that step.
    """
    # Skipped as disabled: Home Assistant keeps the step in the trace,
    # without running it.
    result = step.get("result") or {}
    if isinstance(result, dict) and result.get("enabled") is False:
        return None

    if (called := _step_action(step)) is not None:
        return called
    device_step = _config_at(config, str(step.get("path", "")))
    if (
        isinstance(device_step, dict)
        and _kind(device_step) == cv.SCRIPT_ACTION_DEVICE_AUTOMATION
    ):
        return _call_of(hass, device_step)
    return None


def acting_steps(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    steps: list[dict[str, Any]],
    entity_id: str,
    traces: dict[str, list[BaseTrace]],
    *,
    config: Any = None,
    depth: int = 0,
) -> list[tuple[str, str, datetime | None]]:
    """Return the steps that called an action on the entity: path, action, when.

    A step that started a script is followed into that script's own trace,
    as long as it is still stored. A device action leaves no call in its
    step, so what it calls is read from its configuration, at that step.
    """
    acted: list[tuple[str, str, datetime | None]] = []
    for step in steps:
        path = str(step.get("path", ""))
        called = _step_call(hass, step, config)
        if called is not None and entity_id in (
            entities_targeted(hass, called[1], called[0])
        ):
            acted.append((path, called[0], _moment(step.get("timestamp"))))

        child = step.get("child_id")
        if not isinstance(child, dict) or depth >= MAX_DEPTH:
            continue
        key = f"{child.get('domain')}.{child.get('item_id')}"
        for trace in traces.get(key, []):
            if trace.run_id == child.get("run_id"):
                child_trace = _plain(trace.as_extended_dict())
                acted.extend(
                    (f"{path} > {key}: {child_path}", action, when)
                    for child_path, action, when in acting_steps(
                        hass,
                        _steps(child_trace),
                        entity_id,
                        traces,
                        config=child_trace.get("config"),
                        depth=depth + 1,
                    )
                )
    return acted


def _change_from_state(
    state: State, found_in: str, *, attributes_only: bool = False
) -> _Change:
    """Return the last change of a state Home Assistant holds now.

    Or its last write, when that only changed attributes: the context of
    the state now is of that write, so it is told with its own moment.
    """
    context = state.context
    return _Change(
        entity_id=state.entity_id,
        to=state.state,
        when=state.last_updated if attributes_only else state.last_changed,
        context=_Context(context.id, context.parent_id, context.user_id, {found_in}),
        found_in={found_in},
        attributes_only=attributes_only,
    )


def _calls_before(
    hass: HomeAssistant,
    run: _Run,
    change: _Change,
    traces: dict[str, list[BaseTrace]],
) -> list[tuple[str, str, datetime | None]]:
    """Return the calls of a run on the entity that can have made a change.

    The ones before it, and the ones the trace keeps no moment of.
    """
    return [
        (path, action, when)
        for path, action, when in acting_steps(
            hass, run.steps, change.entity_id, traces, config=run.config
        )
        if when is None or when <= change.when
    ]


def _acted_on(
    hass: HomeAssistant,
    run: _Run,
    change: _Change,
    traces: dict[str, list[BaseTrace]],
) -> tuple[str, str] | None:
    """Return the action and step of a run that made a change, if one did.

    The last call on the entity before the change: a run can turn a light
    on and later off, and only one of those made the change asked about.
    When a call has no moment in the trace, or two share the last one, the
    order says nothing, and then no call is named.
    """
    calls = _calls_before(hass, run, change, traces)
    if not calls or (len(calls) > 1 and any(when is None for *_, when in calls)):
        return None

    # Two calls at the same last moment: their order says nothing either.
    latest = max(when or change.when for *_, when in calls)
    last = [
        (path, action)
        for path, action, when in calls
        if (when or change.when) == latest
    ]
    if len(last) > 1:
        return None
    path, action = last[0]
    return action, path


def _change_from_trigger(trigger: dict[str, Any]) -> _Change | None:
    """Return the state change a state trigger fired on, as its trace keeps it."""
    to_state = trigger.get("to_state")
    if (
        not isinstance(to_state, dict)
        or not isinstance(context := to_state.get("context"), dict)
        or not context.get("id")
    ):
        return None
    from_state = trigger.get("from_state")
    when = _moment(to_state.get("last_updated")) or _moment(
        to_state.get("last_changed")
    )
    if (entity_id := to_state.get(ATTR_ENTITY_ID)) is None or when is None:
        return None
    return _Change(
        entity_id=entity_id,
        to=to_state.get("state"),
        when=when,
        context=_Context(
            context.get("id"),
            context.get("parent_id"),
            context.get("user_id"),
            {FROM_TRACE},
        ),
        old=from_state.get("state") if isinstance(from_state, dict) else None,
        old_known=True,
        found_in={FROM_TRACE},
    )


def _event_from_trigger(trigger: dict[str, Any]) -> _Event | None:
    """Return the event an event trigger fired on, as its trace keeps it."""
    event = trigger.get("event")
    if (
        not isinstance(event, dict)
        or not isinstance(context := event.get("context"), dict)
        or not context.get("id")
    ):
        return None
    return _Event(
        event_type=str(event.get("event_type")),
        when=_moment(event.get("time_fired")) or dt_util.utcnow(),
        data=event.get("data") if isinstance(event.get("data"), dict) else {},
        context=_Context(
            context.get("id"),
            context.get("parent_id"),
            context.get("user_id"),
            {FROM_TRACE},
        ),
        found_in={FROM_TRACE},
    )


@dataclass(slots=True)
class _Facts:
    """All that is known of one context."""

    context: _Context
    changes: list[_Change] = field(default_factory=list)
    events: list[_Event] = field(default_factory=list)
    runs: list[_Run] = field(default_factory=list)
    # Records of a write that more than one record could be, kept apart.
    undecided: list[_Change] = field(default_factory=list)

    @property
    def anything(self) -> bool:
        """Return whether any record of this context was found."""
        return bool(self.changes or self.events or self.runs)

    def causes(self) -> list[_Change]:
        """Return the changes that can be a cause, oldest first.

        Not the automations and scripts that ran: they write their own state
        in the context they run in. Not a write that only changed attributes
        either.
        """
        running = {run.entity_id for run in self.runs}
        return sorted(
            (
                change
                for change in self.changes
                if change.entity_id not in running
                and not (change.old_known and change.old == change.to)
            ),
            key=lambda change: change.when,
        )


class _Investigation:
    """What `why` and `why_not` share: asking the recorder, and the traces."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Start, with or without a recorder to ask."""
        self.hass = hass
        self.notes: list[str] = []
        # The same as the notes, each in one word.
        self.limits: list[str] = []
        self.recorder = recorder_can_answer(hass)
        self.traces: dict[str, list[BaseTrace]] = {}
        if not self.recorder:
            self.note(
                "no_recorder",
                "The recorder is not loaded, or busy: only the state now and "
                "the stored traces were read.",
            )

    def note(self, limit: str, words: str) -> None:
        """Note what the answer could not take in, or is unsure about."""
        self.limits.append(limit)
        self.notes.append(words)

    async def async_start(self) -> None:
        """Read the traces."""
        self.traces = await _async_traces(self.hass)

    async def async_ask[AnswerT](
        self, job: Callable[..., AnswerT], *args: Any
    ) -> AnswerT | None:
        """Ask the recorder, None when there is none or it did not answer."""
        if not self.recorder:
            return None
        try:
            return await async_ask_in_time(self.hass, job, self.hass, *args)
        # A database error is logged by the recorder already.
        except SQLAlchemyError, RecorderDidNotAnswer:
            LOGGER.debug("Spook could not ask the recorder why", exc_info=True)
            self.recorder = False
            self.note(
                "recorder_silent",
                "The recorder did not answer: from there on, only the state "
                "now and the stored traces were read.",
            )
            return None

    @property
    def keep_days(self) -> int | None:
        """Return how many days the recorder keeps, None without one."""
        if not recorder_can_answer(self.hass):
            return None
        return get_instance(self.hass).keep_days


class _Why(_Investigation):
    """Follows a change back to where it came from."""

    async def async_first_change(
        self, entity_id: str, when: datetime | None
    ) -> _Change:
        """Return the change to explain: the last one, or the one at a moment."""
        state = self.hass.states.get(entity_id)

        if when is None and state is not None:
            if state.last_updated == state.last_changed:
                return _change_from_state(state, FROM_LIVE_STATE)

            # Attributes changed since the state did, and the context of the
            # state now is of that later write.
            if (
                change := await self.async_ask(
                    _read_change, entity_id, state.last_changed_timestamp + 0.001
                )
            ) is not None:
                return change
            self.note(
                "attributes_only",
                "An attribute changed after the state did, and without the "
                "recorder the state change itself cannot be read. What is "
                "explained here is that later attribute change.",
            )
            return _change_from_state(state, FROM_LIVE_STATE, attributes_only=True)

        moment = when or dt_util.utcnow()
        if (
            state is not None
            and when is not None
            and state.last_changed <= when
            and state.last_updated == state.last_changed
        ):
            return _change_from_state(state, FROM_LIVE_STATE)

        if (
            change := await self.async_ask(_read_change, entity_id, moment.timestamp())
        ) is not None:
            return change

        if state is None and not self.recorder:
            msg = (
                f"{entity_id} has no state now, and without the recorder "
                "there is no earlier one to read."
            )
            raise WhyError(msg, "no_state")
        if not self.recorder:
            msg = (
                f"Without the recorder, only the last change of {entity_id} "
                "can be explained, and that is after the moment asked about."
            )
            raise WhyError(msg, "only_the_last_change")
        msg = (
            f"The recorder has no state change of {entity_id} at or before "
            f"{as_time(moment)}. It keeps {self.keep_days} days, and what it "
            "does not keep cannot be explained."
        )
        raise WhyError(msg, "not_on_record")

    async def async_facts(self, context: _Context, hint: Any = None) -> _Facts:
        """Gather what the recorder, the states and the traces hold of a context."""
        facts = _Facts(context)
        recorded = (await self.async_ask(_read_contexts, [context.id]) or {}).get(
            context.id, _Recorded()
        )

        for change in recorded.changes:
            context.learn(
                change.context.parent_id, change.context.user_id, FROM_RECORDER_STATE
            )
            facts.changes.append(change)
        for event in recorded.events:
            context.learn(
                event.context.parent_id, event.context.user_id, FROM_RECORDER_EVENT
            )
            facts.events.append(event)

        # A change too fresh for the recorder to have written yet, or one
        # without a recorder, is still in the states.
        for state in self.hass.states.async_all():
            if state.context.id != context.id:
                continue
            context.learn(
                state.context.parent_id, state.context.user_id, FROM_LIVE_STATE
            )
            self._merge_change(facts, _change_from_state(state, FROM_LIVE_STATE))

        # What the trigger of the automation after it said about it.
        # Or the change asked about itself, which says where it was read.
        if isinstance(hint, (_Change, _Event)) and hint.context.id == context.id:
            for source in hint.found_in:
                context.learn(hint.context.parent_id, hint.context.user_id, source)
            if isinstance(hint, _Change):
                self._merge_change(facts, hint)
            elif not any(event.event_type == hint.event_type for event in facts.events):
                facts.events.insert(0, hint)

        facts.runs = self._runs(context, facts.events)
        return facts

    @staticmethod
    def _merge_change(facts: _Facts, change: _Change) -> None:
        """Add a change, or what this record adds to one already known."""
        known, undecided = _record_of(facts.changes, change)
        if undecided:
            # Not merged, and not added as a write of its own either: then
            # it would match itself, and nobody would hear it is unclear.
            facts.undecided.append(change)
            return
        if known is None:
            facts.changes.append(change)
            return
        known.found_in |= change.found_in
        if not known.old_known and change.old_known:
            known.old, known.old_known = change.old, True

    def _runs(self, context: _Context, events: list[_Event]) -> list[_Run]:
        """Return the automation and script runs in a context, oldest first.

        From the stored traces, and from the events that announced them. One
        run in both is one run, matched by its run ID.
        """
        runs: list[_Run] = []
        for key, traces in self.traces.items():
            for trace in traces:
                if trace.context.id != context.id or trace.not_triggered:
                    continue
                context.learn(
                    trace.context.parent_id, trace.context.user_id, FROM_TRACE
                )
                runs.append(_run_from_trace(self.hass, key, trace))

        for event in events:
            if (domain := _RUN_EVENTS.get(event.event_type)) is None:
                continue
            run_id = event.data.get("run_id")
            entity_id = event.data.get(ATTR_ENTITY_ID)
            if matched := next(
                (
                    run
                    for run in runs
                    if (run_id is not None and run.run_id == run_id)
                    or (run_id is None and run.entity_id == entity_id)
                ),
                None,
            ):
                matched.found_in.add(FROM_RECORDER_EVENT)
                continue
            runs.append(
                _Run(
                    domain=domain,
                    entity_id=entity_id,
                    name=event.data.get("name"),
                    when=event.when,
                    run_id=run_id,
                    trigger_description=event.data.get("source"),
                    found_in={FROM_RECORDER_EVENT},
                )
            )

        runs.sort(key=lambda run: run.when)
        return runs

    async def async_follow(
        self, change: _Change
    ) -> tuple[list[JsonObjectType], JsonObjectType]:
        """Follow a change back. Returns the chain and where it ended."""
        chain: list[JsonObjectType] = []
        current = change
        context = change.context
        hint: Any = change
        seen: set[str] = set()

        for depth in range(MAX_DEPTH + 1):
            if context.id in seen:
                return chain, {
                    "kind": "loop",
                    "explanation": (
                        "The chain points back at a step it already passed, "
                        "so it stops here."
                    ),
                }
            seen.add(context.id)

            facts = await self.async_facts(context, hint)
            if depth and not facts.anything:
                return chain, self._gone(context.id)

            # The change itself, or what in this context set the next off.
            if depth == 0:
                current = self._enriched(facts, change)
                chain.append(self._change_link(current))
            elif (cause := self._cause(facts, hint)) is not None:
                chain.append(self._cause_link(cause))
                if isinstance(cause, _Change):
                    current = cause

            runs = self._causal_runs(
                [run for run in facts.runs if run.when <= current.when + _RUN_SLACK],
                current,
            )
            chain.extend(self._run_link(run, current) for run in reversed(runs))

            end, hint, parent_id = await self._end_or_parent(
                facts, current, runs[0] if runs else None, chain
            )
            if end is not None:
                return chain, end
            context = _Context(parent_id)

        return chain, {
            "kind": "depth_limit",
            "explanation": (
                f"The chain goes on, but Spook stops after {MAX_DEPTH} steps back."
            ),
        }

    async def _end_or_parent(
        self,
        facts: _Facts,
        current: _Change,
        starter: _Run | None,
        chain: list[JsonObjectType],
    ) -> tuple[JsonObjectType | None, Any, str]:
        """Return where the chain ends, or what to look for in the context before.

        An automation starts a context of its own, with the context of what
        triggered it as its parent. A script runs in the context it was
        started in, so the oldest run in a context is the one that matters.
        """
        context = facts.context
        hint: Any = None

        if starter is not None and starter.domain == AUTOMATION_DOMAIN:
            if context.parent_id is None:
                return self._trigger_end(starter), None, ""
            if starter.trigger is not None:
                hint = _change_from_trigger(starter.trigger) or _event_from_trigger(
                    starter.trigger
                )
        elif context.user_id is not None:
            return await self._person_end(context, context.user_id), None, ""
        elif context.parent_id is None:
            return await self._fresh_end(facts, current, starter, chain), None, ""

        return None, hint, str(context.parent_id)

    def _causal_runs(self, runs: list[_Run], change: _Change) -> list[_Run]:
        """Return the runs in a context that led to the change, oldest first.

        A context is shared by everything one automation run starts: two
        scripts it calls run in the same one. Only the run that called an
        action on the entity, the runs that started it, and the run that
        started the context are kept. When no trace tells which run acted,
        all of them stay: there is nothing to tell them apart by.
        """
        acting = {
            run.run_id
            for run in runs
            if _calls_before(self.hass, run, change, self.traces)
        }
        if not acting:
            return runs

        # The runs that started these, through the child runs their steps
        # point at, until no new one turns up.
        while added := {
            run.run_id
            for run in runs
            if run.run_id not in acting
            and any(
                isinstance(child := step.get("child_id"), dict)
                and child.get("run_id") in acting
                for step in run.steps
            )
        }:
            acting |= added

        return [
            run for index, run in enumerate(runs) if not index or run.run_id in acting
        ]

    def _cause_link(self, cause: _Change | _Event) -> JsonObjectType:
        """Return a cause as a link in the chain."""
        if isinstance(cause, _Change):
            return self._change_link(cause)
        return self._event_link(cause)

    def _enriched(self, facts: _Facts, change: _Change) -> _Change:
        """Return the change, with what the records of its context add."""
        if change.attributes_only:
            return change
        known, undecided = _record_of(facts.changes, change)
        if undecided or change in facts.undecided:
            self.note(
                "written_twice",
                f"{change.entity_id} was written more than once within a "
                "millisecond, and the records do not tell which write this is.",
            )
        return change if undecided or change in facts.undecided else known or change

    @staticmethod
    def _cause(facts: _Facts, hint: Any) -> _Change | _Event | None:
        """Return what in a context set off the step after it.

        The entity or event a trigger names comes first. Otherwise an action
        somebody called, then the first change.
        """
        if isinstance(hint, _Change):
            # The write the trigger fired on, or the trigger's own record of
            # it: never an earlier write of the same entity.
            known, _undecided = _record_of(facts.changes, hint)
            return known or hint
        if isinstance(hint, _Event):
            # The event the trigger fired on: a context can hold several of
            # one type, so the moment counts too. Not on record, the trigger's
            # own record of it stays.
            return next(
                (
                    event
                    for event in facts.events
                    if event.event_type == hint.event_type
                    and abs(event.when - hint.when) <= _SAME_WRITE
                ),
                hint,
            )
        for event in facts.events:
            if event.event_type not in _RUN_EVENTS:
                return event
        return next(iter(facts.causes()), None)

    def _gone(self, context_id: str) -> JsonObjectType:
        """Return the end of a chain whose next step is not on record anymore."""
        if self.recorder:
            explanation = (
                "What came before is not on record anymore. The recorder keeps "
                f"{self.keep_days} days, and traces keep only the last runs of "
                "each automation and script."
            )
        else:
            explanation = (
                "What came before is not on record: without the recorder, only "
                "the state now and the stored traces were read, and these do "
                "not reach it."
            )
        return {
            "kind": "records_gone",
            "context_id": context_id,
            "explanation": explanation,
        }

    def _change_link(self, change: _Change) -> JsonObjectType:
        """Return a state change as a link in the chain."""
        link: JsonObjectType = {
            "step": "attribute_change" if change.attributes_only else "state_change",
            "when": as_time(change.when),
            ATTR_ENTITY_ID: change.entity_id,
            "name": _name(self.hass, change.entity_id),
        }
        if change.old_known:
            link["from"] = change.old
        link["to"] = change.to
        link["rests_on"] = sources(change.found_in)
        return link

    @staticmethod
    def _event_link(event: _Event) -> JsonObjectType:
        """Return an event as a link in the chain."""
        if event.event_type == EVENT_CALL_SERVICE:
            return {
                "step": "action_call",
                "when": as_time(event.when),
                "action": f"{event.data.get('domain')}.{event.data.get('service')}",
                "rests_on": sources(event.found_in),
            }
        return {
            "step": "event",
            "when": as_time(event.when),
            "event_type": event.event_type,
            "rests_on": sources(event.found_in),
        }

    def _run_link(self, run: _Run, change: _Change) -> JsonObjectType:
        """Return a run of an automation or script as a link in the chain."""
        link: JsonObjectType = {
            "step": run.domain,
            "when": as_time(run.when),
            ATTR_ENTITY_ID: run.entity_id,
            "name": run.name,
        }
        if run.domain == AUTOMATION_DOMAIN and run.trigger_description:
            link["trigger"] = run.trigger_description
        if (acted := _acted_on(self.hass, run, change, self.traces)) is not None:
            link["called"], link["at_step"] = acted
        elif len(calls := _calls_before(self.hass, run, change, self.traces)) > 1:
            link["calls_on_it"] = len(calls)
            link["note"] = (
                f"One of {len(calls)} calls in this run made the change; the "
                "trace does not tell which."
            )
        if FROM_TRACE in run.found_in and run.run_id:
            # The form trace__get_trace of Home Assistant takes. A full run
            # ID is the longest suffix there is, so it always finds it.
            link["trace_id"] = f"{run.domain}:{run.run_id}"
        link["rests_on"] = sources(run.found_in)
        return link

    @staticmethod
    def _trigger_end(run: _Run) -> JsonObjectType:
        """Return the end of a chain at an automation that started on its own."""
        trigger = run.trigger or {}
        end: JsonObjectType = {
            "kind": "trigger",
            ATTR_ENTITY_ID: run.entity_id,
            "name": run.name,
            "trigger": run.trigger_description,
        }
        if platform := trigger.get("platform"):
            end["platform"] = platform
        end["explanation"] = (
            f"The automation started on a trigger of its own, not on anything "
            f"recorded before it: {run.trigger_description or 'its trigger'}."
        )
        end["rests_on"] = sources(run.found_in)
        return end

    async def _person_end(self, context: _Context, user_id: str) -> JsonObjectType:
        """Return the end of a chain at the user who asked."""
        user = await self.hass.auth.async_get_user(user_id)
        person = person_of_user(self.hass, user_id)
        end: JsonObjectType = {
            "kind": "person",
            "user": {
                "user_id": user_id,
                "name": None if user is None else user.name,
                "system_generated": None if user is None else user.system_generated,
            },
            "person": (
                None
                if person is None
                else {ATTR_ENTITY_ID: person.entity_id, "name": person.name}
            ),
        }
        if user is None:
            explanation = "A user asked for it, one that does not exist anymore."
        elif user.system_generated:
            explanation = (
                f"Asked for by {user.name}, a user Home Assistant made for "
                "itself, not a person."
            )
        elif person is None:
            explanation = (
                f"Asked for by the user {user.name}, who is not linked to a person."
            )
        elif person.name == user.name:
            explanation = f"Asked for by {person.name}."
        else:
            explanation = f"Asked for by {person.name}, signed in as {user.name}."
        end["explanation"] = explanation
        end["rests_on"] = sources(context.found_in)
        return end

    async def _fresh_end(
        self,
        facts: _Facts,
        change: _Change,
        starter: _Run | None,
        chain: list[JsonObjectType],
    ) -> JsonObjectType:
        """Return the end of a chain at a context that came from nowhere.

        No user and no parent. That is Home Assistant starting, an action
        something not signed in called, the entity being loaded, or what the
        device reported itself.
        """
        if event := next(
            (event for event in facts.events if event.event_type in _STARTING), None
        ):
            return self._started_end(event.when, event.found_in)

        if starter is not None or any(
            event.event_type == EVENT_CALL_SERVICE for event in facts.events
        ):
            return {
                "kind": "integration",
                "explanation": (
                    "An action was called without a user and without anything "
                    "on record before it: an integration, or something else "
                    "that is not signed in. Home Assistant does not record what."
                ),
                "rests_on": sources(facts.context.found_in),
            }

        # Something like a template entity writes in the context of what it
        # follows. Then the first change in the context is the device's.
        first = next(iter(facts.causes()), change)
        if first.entity_id != change.entity_id and first.when <= change.when:
            chain.append({**self._change_link(first), "step": "same_moment"})
            change = first

        if not change.old_known and (
            started := await self.async_ask(_read_start_of, change.when.timestamp())
        ):
            return self._started_end(
                dt_util.utc_from_timestamp(started),
                {FROM_RECORDER_EVENT},
                SET_UP_AT_START,
            )

        if (set_up := await self._set_up_end(facts, change)) is not None:
            return set_up

        return {
            "kind": "device",
            ATTR_ENTITY_ID: change.entity_id,
            "explanation": DEVICE_ITSELF,
            "rests_on": sources(facts.context.found_in),
        }

    async def _set_up_end(
        self, facts: _Facts, change: _Change
    ) -> JsonObjectType | None:
        """Return the end of a chain at the entity being loaded, if it was.

        Home Assistant writes a state of its own for a registered entity
        whose integration is not loaded: unavailable, marked as restored.
        For an entity without a registry entry, it removes the state. The
        first state after that is the entity's own again, in a fresh context,
        the same as what a device reports. Only what came before tells.
        """
        state = self.hass.states.get(change.entity_id)
        if (
            state is not None
            and state.last_updated == change.when
            and state.state == STATE_UNAVAILABLE
            and state.attributes.get(ATTR_RESTORED) is True
        ):
            return {
                "kind": "not_loaded",
                ATTR_ENTITY_ID: change.entity_id,
                "explanation": NOT_LOADED,
                "rests_on": [FROM_LIVE_STATE],
            }

        # The recorder links a state to the one before it, never to a
        # removal: a change from a known state came after something else,
        # however close the removal is.
        if change.old is None and (
            removed := await self.async_ask(
                _read_removed_before,
                change.entity_id,
                change.when.timestamp() - _SAME_ROW.total_seconds(),
            )
        ):
            if reloaded := await self._reload_end(change):
                return {**reloaded, "removed": as_time(removed)}
            return {
                "kind": "set_up_again",
                ATTR_ENTITY_ID: change.entity_id,
                "removed": as_time(removed),
                "explanation": SET_UP_AGAIN,
                "rests_on": sources(facts.context.found_in, {FROM_RECORDER_STATE}),
            }

        # The recorder leaves out the mark of the placeholder, so after the
        # fact a reload and a device that reconnects look the same. Unless
        # a reload is on record right then.
        if change.old_known and change.old == STATE_UNAVAILABLE:
            if reloaded := await self._reload_end(change):
                return reloaded
            return {
                "kind": "back_from_unavailable",
                ATTR_ENTITY_ID: change.entity_id,
                "explanation": BACK_FROM_UNAVAILABLE,
                "rests_on": sources(facts.context.found_in, change.found_in),
            }

        return None

    async def _reload_end(self, change: _Change) -> JsonObjectType | None:
        """Return the end of a chain at a reload, if one is on record right then."""
        entry = er.async_get(self.hass).async_get(change.entity_id)
        reload = await self.async_ask(
            _read_reload_around, change.entity_id, entry, change.when.timestamp()
        )
        if reload is None:
            return None
        return {
            "kind": "reload",
            ATTR_ENTITY_ID: change.entity_id,
            "reload": reload.what,
            "when": as_time(reload.when),
            "explanation": (
                f"A reload is on record right around it, {reload.what} "
                f"{spoken_time(reload.when)}, and a reload sets the entities "
                "it covers up again, which writes a state like this one. "
                "Whether the value came from the device or was restored from "
                "before, Home Assistant does not record."
            ),
            "rests_on": [FROM_RECORDER_EVENT],
        }

    @staticmethod
    def _started_end(
        when: datetime,
        found_in: set[str],
        explanation: str = "It came with Home Assistant starting.",
    ) -> JsonObjectType:
        """Return the end of a chain at Home Assistant starting."""
        return {
            "kind": "home_assistant_started",
            "when": as_time(when),
            "explanation": explanation,
            "rests_on": sources(found_in),
        }


def _summary(chain: list[JsonObjectType], end: JsonObjectType) -> str:
    """Return the chain as one plain line."""
    parts: list[str] = []
    for link in chain:
        step = link["step"]
        if step == "attribute_change":
            parts.append(
                f"{link['name']} had its attributes changed {spoken_time(link['when'])}"
            )
        elif step in ("state_change", "same_moment"):
            changed = (
                f"{link['name']} went from {link['from']} to {link['to']}"
                if "from" in link
                else f"{link['name']} became {link['to']}"
            )
            parts.append(f"{changed} {spoken_time(link['when'])}")
        elif step in (AUTOMATION_DOMAIN, SCRIPT_DOMAIN):
            parts.append(f"{step} {link['name'] or link[ATTR_ENTITY_ID]}")
        elif step == "action_call":
            parts.append(f"a call of {link['action']}")
        else:
            parts.append(f"the event {link['event_type']}")

    first, *rest = parts
    line = f"{first}." if not rest else f"{first}, because of {', after '.join(rest)}."
    return f"{line} {end['explanation']}"


async def async_why(
    hass: HomeAssistant, entity_id: str, when: datetime | None
) -> JsonObjectType:
    """Explain a state change of an entity: what caused it, back to its root."""
    why = _Why(hass)
    await why.async_start()
    change = await why.async_first_change(entity_id, when)
    chain, end = await why.async_follow(change)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "summary": _summary(chain, end),
        "chain": chain,
        "end": end,
    }
    if why.notes:
        answer["notes"] = why.notes
    return answer


# Why not.


@dataclass(slots=True)
class _History:
    """What an entity did in a window, as the recorder kept it."""

    before: str | None
    changes: list[tuple[datetime, str | None]]
    # Until when it is known: the end of the window, or, when there were
    # more states than were read, the first one that was not.
    read_until: datetime
    complete: bool

    def state_at(self, moment: datetime) -> str | None:
        """Return the state at a moment, None when that is past what was read.

        A cut history ends at the first row not read, which can be a change
        right at that moment: that moment is not known either. A whole one
        is known up to and with the end of the window.
        """
        if moment > self.read_until or (
            not self.complete and moment == self.read_until
        ):
            return None
        state = self.before
        for when, changed in self.changes:
            if when > moment:
                break
            state = changed
        return state

    def periods(
        self, start: datetime, end: datetime
    ) -> list[tuple[str | None, datetime, datetime]]:
        """Return the stretches of one state each, from start to end.

        What comes after what was read is a stretch of None: not known.
        """
        stretches: list[tuple[str | None, datetime, datetime]] = []
        state, since = self.before, start
        for when, changed in self.changes:
            if changed == state:
                continue
            if when > since:
                stretches.append((state, since, when))
            state, since = changed, max(when, start)

        known_until = min(end, self.read_until)
        stretches.append((state, since, known_until))
        if known_until < end:
            stretches.append((None, known_until, end))
        return stretches

    def distinct_changes(self) -> list[tuple[datetime, str | None]]:
        """Return the changes, without the writes that kept the same state."""
        distinct: list[tuple[datetime, str | None]] = []
        state = self.before
        for when, changed in self.changes:
            if changed != state:
                distinct.append((when, changed))
                state = changed
        return distinct


def _history(session: Session, metadata_id: int, start: float, end: float) -> _History:
    """Return what one entity did in a window, and its state before it."""
    before = session.execute(
        select(States.state)
        .where(States.metadata_id == metadata_id, States.last_updated_ts < start)
        .order_by(States.last_updated_ts.desc())
        .limit(1)
    ).scalar()
    rows = session.execute(
        select(States.last_updated_ts, States.state)
        .where(
            States.metadata_id == metadata_id,
            States.last_updated_ts >= start,
            States.last_updated_ts <= end,
        )
        .order_by(States.last_updated_ts)
        .limit(_STATES_PER_WINDOW + 1)
    ).all()
    complete = len(rows) <= _STATES_PER_WINDOW
    return _History(
        before=before,
        changes=[
            (dt_util.utc_from_timestamp(updated), state)
            for updated, state in rows[:_STATES_PER_WINDOW]
        ],
        read_until=dt_util.utc_from_timestamp(
            end if complete else rows[_STATES_PER_WINDOW][0]
        ),
        complete=complete,
    )


@dataclass(slots=True)
class _RecordedRun:
    """A run of an automation the recorder saw start its actions."""

    when: datetime
    # The run its trace is of. None for an automation without an id, which
    # keeps no traces.
    run_id: str | None


def _runs_in_window(
    session: Session, automation_ids: list[str], start: float, end: float
) -> tuple[dict[str, list[_RecordedRun]], bool]:
    """Return the runs each automation started its actions in, in a window.

    And whether that is all of them: there can be more than are read.
    """
    runs: dict[str, list[_RecordedRun]] = {
        entity_id: [] for entity_id in automation_ids
    }
    if not automation_ids:
        return runs, True

    # Narrowed in the query by the text of the event data, then checked for
    # real: an underscore in an entity ID matches any character there.
    rows = session.execute(
        select(Events.time_fired_ts, EventData.shared_data)
        .join(EventTypes, Events.event_type_id == EventTypes.event_type_id)
        .join(EventData, Events.data_id == EventData.data_id)
        .where(
            EventTypes.event_type == EVENT_AUTOMATION_TRIGGERED,
            Events.time_fired_ts >= start,
            Events.time_fired_ts <= end,
            or_(
                *(
                    EventData.shared_data.like(f'%"entity_id":{json.dumps(entity_id)}%')
                    for entity_id in automation_ids
                )
            ),
        )
        .order_by(Events.time_fired_ts)
        .limit(_RUNS_PER_WINDOW + 1)
    ).all()

    complete = len(rows) <= _RUNS_PER_WINDOW
    for fired, shared_data in rows[:_RUNS_PER_WINDOW]:
        try:
            data = json_loads_object(shared_data or "{}")
        except ValueError:
            continue
        if (entity_id := data.get(ATTR_ENTITY_ID)) in runs:
            run_id = data.get("run_id")
            runs[entity_id].append(
                _RecordedRun(
                    when=dt_util.utc_from_timestamp(fired),
                    run_id=run_id if isinstance(run_id, str) else None,
                )
            )
    return runs, complete


def _read_window(
    hass: HomeAssistant,
    entity_ids: list[str],
    automation_ids: list[str],
    start: float,
    end: float,
) -> tuple[dict[str, _History], tuple[dict[str, list[_RecordedRun]], bool]]:
    """Return what entities did in a window, and when automations ran.

    Runs in the recorder's threads, as one job in one session. A run is the
    event an automation fires once its conditions passed and its actions
    start: a run its conditions turned down is not one.
    """
    with session_scope(hass=hass, read_only=True) as session:
        metadata_ids = recorder_metadata_ids(
            session, entity_ids, get_instance(hass).max_bind_vars
        )
        histories = {
            entity_id: _history(session, metadata_id, start, end)
            for metadata_id, entity_id in metadata_ids.items()
        }
        return histories, _runs_in_window(session, automation_ids, start, end)


def _list(value: Any) -> list[Any]:
    """Return a value from a configuration as a list."""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


# What the device actions of Home Assistant call on their entity, by domain
# and type, as their own device_action modules call them. A type that turns
# its entity on, off or over calls the action of that name in any domain.
# Any other device action is not named: guessed, it would be an action that
# does not exist, or one that does not act on an entity at all, like a
# notification to a phone.
_DEVICE_ACTIONS: Final[dict[tuple[str, str], str]] = {
    ("light", "brightness_decrease"): "turn_on",
    ("light", "brightness_increase"): "turn_on",
    ("light", "flash"): "turn_on",
    ("cover", "open"): "open_cover",
    ("cover", "close"): "close_cover",
    ("cover", "stop"): "stop_cover",
    ("cover", "open_tilt"): "open_cover_tilt",
    ("cover", "close_tilt"): "close_cover_tilt",
    ("cover", "set_position"): "set_cover_position",
    ("cover", "set_tilt_position"): "set_cover_tilt_position",
    ("lock", "lock"): "lock",
    ("lock", "unlock"): "unlock",
    ("lock", "open"): "open",
}
_TOGGLE_TYPES: Final = frozenset({"turn_on", "turn_off", "toggle"})

# What a call of a script by its own action name does not run.
_NOT_A_RUN: Final = frozenset({"turn_off", "reload"})


def _kind(step: dict[str, Any]) -> str | None:
    """Return what kind of step a step is, the way Home Assistant tells."""
    try:
        return cv.determine_script_action(step)
    except ValueError:
        return None


def _call_of(
    hass: HomeAssistant, step: dict[str, Any]
) -> tuple[str, dict[str, Any]] | None:
    """Return the action a step calls and its target, as written.

    An action call, or a device action, the kind the automation editor
    writes: it names its entity by the ID of its registry entry, and calls
    the action of its domain all the same. Not an action named by a
    template: what that calls is only known once it runs.
    """
    kind = _kind(step)
    if kind == cv.SCRIPT_ACTION_CALL_SERVICE:
        action = step.get(CONF_ACTION, step.get(CONF_SERVICE))
        if not isinstance(action, str):
            return None
        target: dict[str, Any] = {}
        for part in (step.get(CONF_SERVICE_DATA), step.get(CONF_TARGET)):
            if isinstance(part, dict):
                target.update(part)
        if ATTR_ENTITY_ID in step:
            target[ATTR_ENTITY_ID] = step[ATTR_ENTITY_ID]
        return action, target

    if kind != cv.SCRIPT_ACTION_DEVICE_AUTOMATION:
        return None
    return _device_call(hass, step)


def _device_call(
    hass: HomeAssistant, step: dict[str, Any]
) -> tuple[str, dict[str, Any]] | None:
    """Return the action a device action calls on its entity, if it is known."""
    domain, action_type = step.get(CONF_DOMAIN), step.get(CONF_TYPE)
    if not isinstance(domain, str) or not isinstance(action_type, str):
        return None
    if action_type in _TOGGLE_TYPES:
        called = action_type
    elif (called := _DEVICE_ACTIONS.get((domain, action_type))) is None:
        return None

    # The actions above call their action on the one entity named.
    if not isinstance(entity := step.get(ATTR_ENTITY_ID), str):
        return None
    target = {
        ATTR_ENTITY_ID: er.async_resolve_entity_id(er.async_get(hass), entity) or entity
    }
    return f"{domain}.{called}", target


def _nested(step: dict[str, Any], kind: str | None) -> Iterator[Any]:
    """Yield the sequences a step runs, as Home Assistant's script schema has them.

    Only those: variables, event data and the data of an action are values,
    whatever they look like.
    """
    if kind == cv.SCRIPT_ACTION_CHOOSE:
        for option in _list(step.get("choose")):
            if isinstance(option, dict):
                yield option.get("sequence")
        yield step.get("default")
    elif kind == cv.SCRIPT_ACTION_IF:
        yield step.get("then")
        yield step.get("else")
    elif kind == cv.SCRIPT_ACTION_PARALLEL:
        # Each branch is a step of its own, which can be disabled, or a list
        # of steps as written.
        yield _list(step.get("parallel"))
    elif kind == cv.SCRIPT_ACTION_REPEAT and isinstance(step.get("repeat"), dict):
        yield step["repeat"].get("sequence")
    elif kind == cv.SCRIPT_ACTION_SEQUENCE:
        yield step.get("sequence")


def _calls(hass: HomeAssistant, sequence: Any) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield the actions a sequence calls, with their targets, as written.

    Every step, also the ones nested in a choose, an if, a repeat or a
    parallel. Not a disabled step. Conditions are left alone: a condition
    reads an entity, it does not act on it.
    """
    stack = [sequence]
    while stack:
        for step in _list(stack.pop()):
            if not isinstance(step, dict) or step.get(CONF_ENABLED) is False:
                continue
            if (called := _call_of(hass, step)) is not None:
                yield called
            stack.extend(_nested(step, _kind(step)))


def _scripts_called(
    hass: HomeAssistant, action: str, target: dict[str, Any]
) -> set[str]:
    """Return the scripts an action call runs, by entity ID.

    `script.turn_on` reaches its scripts the way any action reaches its
    target: by entity, and through areas, devices, floors and labels. So
    does `homeassistant.turn_on`, which starts the scripts it targets.
    """
    domain, _, name = action.partition(".")
    if domain == HOMEASSISTANT_DOMAIN and name in ("turn_on", "toggle"):
        # Home Assistant calls script.turn_on for the scripts among them.
        return {
            entity_id
            for entity_id in entities_targeted(hass, target, action)
            if entity_id.startswith(f"{SCRIPT_DOMAIN}.")
        }
    if domain != SCRIPT_DOMAIN or name in _NOT_A_RUN:
        return set()
    if name in ("turn_on", "toggle"):
        return {
            entity_id
            for entity_id in entities_targeted(hass, target, action)
            if entity_id.startswith(f"{SCRIPT_DOMAIN}.")
        }
    return {f"{SCRIPT_DOMAIN}.{name}"}


def _sequence_reaches(
    hass: HomeAssistant, entity_id: str, sequence: Any
) -> tuple[bool, set[str]]:
    """Return whether a sequence acts on the entity, and the scripts it runs."""
    acts, runs = False, set()
    for action, target in _calls(hass, sequence):
        acts = acts or entity_id in entities_targeted(hass, target, action)
        runs |= _scripts_called(hass, action, target)
    return acts, runs


def automations_acting_on(
    hass: HomeAssistant, entity_id: str
) -> list[tuple[Any, str | None]]:
    """Return the automations whose actions reach the entity, and through what.

    Read from the actions they call, as written: entities, devices, areas,
    floors and labels, resolved the way an action call resolves them, its
    exclusions too. A script that acts on it, itself or through the scripts
    it calls, counts for every automation that calls it. Templates are not
    read: what they render to is only known once they run.
    """
    instances = hass.data.get(DATA_INSTANCES, {})

    scripts: dict[str, tuple[bool, set[str]]] = {}
    if (script_component := instances.get(SCRIPT_DOMAIN)) is not None:
        scripts = {
            script.entity_id: _sequence_reaches(hass, entity_id, loaded.sequence)
            for script in list(script_component.entities)
            if (loaded := getattr(script, "script", None)) is not None
        }

    # A script calling a script calling a script: followed until nothing new
    # turns up. Each round adds at least one, so a loop of scripts ends too.
    acting_scripts = {script for script, (acts, _runs) in scripts.items() if acts}
    while added := {
        script
        for script, (_acts, runs) in scripts.items()
        if script not in acting_scripts and runs & acting_scripts
    }:
        acting_scripts |= added

    acting: list[tuple[Any, str | None]] = []
    if (automations := instances.get(AUTOMATION_DOMAIN)) is None:
        return acting

    for automation in list(automations.entities):
        if (action_script := getattr(automation, "action_script", None)) is None:
            continue
        acts, runs = _sequence_reaches(hass, entity_id, action_script.sequence)
        if acts:
            acting.append((automation, None))
        elif via := sorted(runs & acting_scripts):
            acting.append((automation, via[0]))

    acting.sort(key=lambda found: (found[0].name or found[0].entity_id).casefold())
    return acting


# What of a trigger, a condition or its result an answer may show. A
# trigger or condition as written can hold a secret, like the ID of a
# webhook that anyone who knows it can call, or a template with one in it.
# So only these, and nothing else.
_SHOWN: Final = frozenset(
    {
        "above",
        "after",
        "alias",
        "at",
        "attribute",
        "before",
        "below",
        "condition",
        "conditions",
        "device_id",
        "entity_id",
        "event",
        "event_type",
        "for",
        "from",
        "id",
        "match",
        "not_from",
        "not_to",
        "offset",
        "platform",
        "result",
        "state",
        "to",
        "trigger",
        "wanted_state",
        "weekday",
        "zone",
        # The parts of a duration, like the `for` of a trigger.
        "days",
        "hours",
        "minutes",
        "seconds",
        "milliseconds",
    }
)

# What stands in for a template.
_A_TEMPLATE: Final = "(a template)"

# Parts of a finding that come from a configuration or a trace as written.
_AS_WRITTEN: Final = ("condition", "triggers", "result", "reason")


def shown(value: Any) -> Any:
    """Return a trigger, condition or result with only what may be shown.

    Nested conditions, like the ones of an `and`, the same way. A template
    is never shown, wherever it sits, also as a condition of its own: it
    can read anything.
    """
    if isinstance(value, str) and is_template_string(value):
        return _A_TEMPLATE
    if isinstance(value, list):
        return [shown(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {key: shown(item) for key, item in value.items() if key in _SHOWN}


def _finding(
    kind: str, detail: str, rests_on: Iterable[str], **extra: Any
) -> JsonObjectType:
    """Return one finding, and what it rests on."""
    for key in _AS_WRITTEN:
        if key in extra:
            extra[key] = shown(extra[key])
    return {"finding": kind, **extra, "detail": detail, "rests_on": sources(rests_on)}


def _number(value: Any) -> float | None:
    """Return a state or a configured limit as a number, None if it is none."""
    if isinstance(value, bool):
        return None
    try:
        return float(value)
    except TypeError, ValueError:
        return None


class _AutomationsInWindow(_Investigation):
    """Looks at what automations did in a window, and what stopped them.

    Whoever asks says what a run that went ahead means to them: `why_not`
    asks what it did to one entity.
    """

    def __init__(self, hass: HomeAssistant, start: datetime, end: datetime) -> None:
        """Start, for a window."""
        super().__init__(hass)
        self.start = start
        self.end = end
        self.histories: dict[str, _History] = {}
        self.runs: dict[str, list[_RecordedRun]] | None = None
        self.runs_complete = True

    def keep_to_what_is_kept(self) -> None:
        """Start the window where the recorder starts, when it asks for more.

        Raises when nothing of the window is left then.
        """
        if (keep_days := self.keep_days) is None or self.start >= (
            kept_from := dt_util.utcnow() - timedelta(days=keep_days)
        ):
            return

        if self.end <= kept_from:
            msg = (
                f"The recorder keeps {keep_days} days, from {as_time(kept_from)}. "
                "The whole window is before that, and what it does not keep "
                "cannot be looked at."
            )
            raise WhyError(msg, "not_kept")

        self.start = kept_from
        self.note(
            "window_cut",
            f"The recorder keeps {keep_days} days, so the window starts at "
            f"{as_time(kept_from)}.",
        )

    async def async_read(self, automations: list[Any], *also: str) -> None:
        """Read the histories and the runs in the window, all in one go."""
        await self.async_start()

        watched: set[str] = set()
        for automation in automations:
            for trigger in self.triggers_of(automation):
                if _platform(trigger) in ("state", "numeric_state"):
                    watched.update(
                        entity
                        for entity in _list(trigger.get(ATTR_ENTITY_ID))
                        if isinstance(entity, str) and valid_entity_id(entity)
                    )

        automation_ids = [automation.entity_id for automation in automations]
        answer = await self.async_ask(
            _read_window,
            sorted({*also, *automation_ids, *watched}),
            automation_ids,
            self.start.timestamp(),
            self.end.timestamp(),
        )
        if answer is not None:
            self.histories, (self.runs, self.runs_complete) = answer

    def triggers_of(self, automation: Any) -> list[dict[str, Any]]:
        """Return the triggers of an automation, as written."""
        return _triggers(automation)

    def traces_of(self, automation: Any) -> list[BaseTrace]:
        """Return the stored traces of an automation, in any order."""
        return self.traces.get(f"{AUTOMATION_DOMAIN}.{automation.unique_id}", [])

    def analyze_traces(
        self,
        automation: Any,
        traces: list[tuple[dict[str, Any], bool]],
        via: str | None = None,
    ) -> JsonObjectType:
        """Return what the records say about one automation in the window."""
        findings: list[JsonObjectType] = []
        findings.extend(self._on_or_off(automation))

        traces = sorted(
            traces,
            key=lambda found: str(found[0]["timestamp"]["start"]),
            reverse=True,
        )
        in_window = [
            (extended, not_triggered)
            for extended, not_triggered in traces
            if (started := _moment(extended["timestamp"]["start"])) is not None
            and self.start <= started <= self.end
        ]
        findings.extend(
            self._from_trace(extended, not_triggered=not_triggered)
            for extended, not_triggered in in_window
        )

        runs = None if self.runs is None else self.runs.get(automation.entity_id, [])
        ran_in_window = [
            extended for extended, not_triggered in in_window if not not_triggered
        ]

        stored = _stored_traces(automation)
        covered = automation.unique_id is not None and self._covered(stored, traces)
        if automation.unique_id is None or not stored:
            findings.append(
                _finding(
                    "no_traces",
                    "It has no id, so Home Assistant keeps no traces of it."
                    if automation.unique_id is None
                    else "It is set to keep no traces.",
                    {FROM_CONFIGURATION},
                )
            )
        else:
            findings.extend(self._reach_back(stored, traces, runs))

        # The recorder saw it start its actions, but no trace of those runs
        # is kept: lost in a crash, or never kept. That it ran is on record,
        # what it did is not.
        if untraced := self._untraced(runs, traces, covered=covered):
            findings.append(self._ran_without_trace(untraced))

        if not ran_in_window and not runs:
            findings.extend(self._never_triggered(automation, runs, covered=covered))

        row: JsonObjectType = {
            ATTR_ENTITY_ID: automation.entity_id,
            "name": automation.name or automation.entity_id,
        }
        if via is not None:
            row["acts_through"] = via
        row["runs_in_window"] = None if runs is None else len(runs)
        if runs is not None and not self.runs_complete:
            # More runs were in the window than were read: a lower bound.
            row["runs_incomplete"] = True
        row["findings"] = findings
        return row

    @staticmethod
    def _untraced(
        runs: list[_RecordedRun] | None,
        traces: list[tuple[dict[str, Any], bool]],
        *,
        covered: bool,
    ) -> list[_RecordedRun]:
        """Return the recorded runs without a trace, past what retention drops.

        Matched by the run each trace is of, not by there being a trace in
        the window: a later run its conditions turned down keeps a trace
        too, and says nothing of the run that lost its own. When the traces
        do not reach back, the runs before the oldest are told by that
        finding already.
        """
        if not runs:
            return []

        traced = {extended.get("run_id") for extended, _not_triggered in traces}
        oldest = None if covered else min(_kept_starts(traces), default=None)
        return [
            run
            for run in runs
            if (run.run_id is None or run.run_id not in traced)
            and (oldest is None or run.when >= oldest)
        ]

    def _ran_without_trace(self, runs: list[_RecordedRun]) -> JsonObjectType:
        """Return a finding for runs the recorder saw and no trace keeps."""
        times = "once" if len(runs) == 1 else f"{len(runs)} times"
        if not self.runs_complete:
            times = f"at least {times}"
        return _finding(
            "ran_without_trace",
            f"It started its actions {times} in the window, and no trace of "
            f"those runs is kept, so what they did{self._to_whom()} is not known.",
            {FROM_RECORDER_EVENT, FROM_TRACE},
        )

    def _to_whom(self) -> str:
        """Return what the runs are asked about, as the end of a sentence."""
        return ""

    def _on_or_off(self, automation: Any) -> list[JsonObjectType]:
        """Return when the automation was off in the window."""
        history = self.histories.get(automation.entity_id)
        if history is None:
            state = self.hass.states.get(automation.entity_id)
            if state is not None and state.state != "on":
                return [
                    _finding(
                        "is_off_now",
                        f"It is {state.state} now, and without its history "
                        "whether it was in the window is not known.",
                        {FROM_LIVE_STATE},
                    )
                ]
            return []

        stretches = [
            (state, since, until)
            for state, since, until in history.periods(self.start, self.end)
            # Before its first record, nobody knows.
            if state not in ("on", None)
        ]
        if not stretches:
            return []
        return [
            _finding(
                "was_off" if state == STATE_OFF else "was_not_on",
                f"It was {state} from {spoken_time(since)} to "
                f"{spoken_time(until)}, and an automation that is not on does "
                "not trigger.",
                {FROM_RECORDER_STATE},
                state=state,
                start=as_time(since),
                end=as_time(until),
            )
            for state, since, until in stretches
        ]

    def _from_trace(
        self, extended: dict[str, Any], *, not_triggered: bool
    ) -> JsonObjectType:
        """Return what one stored run says."""
        when = as_time(_moment(extended["timestamp"]["start"]) or self.start)
        steps = _steps(extended)
        execution = extended.get("script_execution")
        trace_id = f"{AUTOMATION_DOMAIN}:{extended.get('run_id')}"

        if not_triggered:
            reason = next(
                (
                    step.get("result")
                    for step in steps
                    if str(step.get("path", "")).startswith("trigger")
                ),
                None,
            )
            return _finding(
                "trigger_did_not_fire",
                "It had a trigger look at a change, and that trigger did not fire.",
                {FROM_TRACE},
                when=when,
                reason=reason,
                trace_id=trace_id,
            )

        if execution == "failed_conditions":
            return _condition_said_no(self.hass, extended, steps, when, trace_id)

        if execution == "failed_single":
            return _finding(
                "still_running",
                "It triggered while an earlier run was still going, and its "
                "mode is single, so this run did not start.",
                {FROM_TRACE},
                when=when,
                trace_id=trace_id,
            )
        if execution == "failed_max_runs":
            return _finding(
                "too_many_runs",
                "It triggered while as many runs were going as its mode "
                "allows, so this run did not start.",
                {FROM_TRACE},
                when=when,
                trace_id=trace_id,
            )

        if extended.get("error") or execution == "error":
            failed_at = next(
                (step.get("path") for step in steps if step.get("error")), None
            )
            # Not the error itself: Home Assistant quotes the template that
            # failed in it, and whatever the template held.
            return _finding(
                "error",
                f"It stopped with an error at {failed_at}."
                if failed_at
                else "It stopped with an error.",
                {FROM_TRACE},
                when=when,
                at_step=failed_at,
                trace_id=trace_id,
            )

        return self._ran(steps, when, trace_id, execution, extended.get("config"))

    def _ran(  # pylint: disable=too-many-arguments,too-many-positional-arguments
        self,
        steps: list[dict[str, Any]],
        when: str,
        trace_id: str,
        execution: str | None,
        config: Any,
    ) -> JsonObjectType:
        """Return what a run that went ahead means to whoever asks."""
        raise NotImplementedError

    def _covered(self, stored: int, traces: list[tuple[dict[str, Any], bool]]) -> bool:
        """Return whether the stored traces cover the whole window.

        They do when fewer runs are kept than could be, or the oldest kept
        is from before the window. A trace is kept of a run its conditions
        turned down too, so then no trace in the window means no trigger.
        """
        if not stored:
            return False
        kept = _kept_starts(traces)
        return len(kept) < stored or min(kept) <= self.start

    def _reach_back(
        self,
        stored: int,
        traces: list[tuple[dict[str, Any], bool]],
        runs: list[_RecordedRun] | None,
    ) -> list[JsonObjectType]:
        """Return a finding when the stored traces do not cover the window."""
        if self._covered(stored, traces):
            return []

        oldest = min(_kept_starts(traces))
        detail = (
            f"It keeps a trace of its last {stored} runs only, and the oldest "
            f"is from {spoken_time(oldest)}: what happened before that in the "
            "window is not in a trace."
        )
        extra: dict[str, Any] = {"oldest_trace": as_time(oldest)}
        found_in = {FROM_TRACE}
        if runs is not None:
            untraced = sum(1 for run in runs if run.when < oldest)
            found_in.add(FROM_RECORDER_EVENT)
            # Not every run in the window was read: the count is a floor.
            if self.runs_complete:
                detail += f" {untraced} runs started their actions in that time."
                extra["runs_without_trace"] = untraced
            else:
                detail += (
                    f" At least {untraced} run{'' if untraced == 1 else 's'} "
                    "started their actions in that time."
                )
                extra["runs_without_trace_at_least"] = untraced
        return [_finding("traces_do_not_reach_back", detail, found_in, **extra)]

    def _never_triggered(
        self, automation: Any, runs: list[_RecordedRun] | None, *, covered: bool
    ) -> list[JsonObjectType]:
        """Return what the automation waits for, and what that did.

        It started no actions in the window. That it never triggered only
        follows when its traces cover the window: a run its conditions turned
        down starts no actions, and only a trace keeps it.
        """
        triggers = self.triggers_of(automation)
        waits_for = [describe_trigger(self.hass, trigger) for trigger in triggers]

        if runs is None or not self.runs_complete:
            state = self.hass.states.get(automation.entity_id)
            last = None if state is None else state.attributes.get("last_triggered")
            detail = (
                "It has no stored trace in the window, and without the recorder "
                "whether it ran is not known."
                if runs is None
                else "It has no stored trace in the window, and the window "
                "held more runs than Spook reads, so whether it ran is not known."
            )
            if isinstance(last, datetime):
                detail += f" It last ran {spoken_time(last)}."
            return [
                _finding(
                    "no_runs_seen",
                    detail,
                    {FROM_TRACE, FROM_LIVE_STATE, FROM_CONFIGURATION},
                    waits_for=waits_for,
                    triggers=triggers,
                )
            ]

        watched = [
            summary for trigger in triggers for summary in self._watched(trigger)
        ]
        missed = [summary["deduction"] for summary in watched if "deduction" in summary]

        kind, detail = "never_triggered", "It did not trigger in the window"
        if not covered:
            kind = "no_action_starts"
            detail = (
                "It started no actions in the window, and its traces do not "
                "tell whether it triggered and a condition said no"
            )
        if waits_for:
            detail += f": it waits for {' or '.join(waits_for)}"
        if missed:
            detail += f", and {' and '.join(missed)}"
        return [
            _finding(
                kind,
                f"{detail}.",
                {FROM_RECORDER_EVENT, FROM_TRACE, FROM_CONFIGURATION}
                | ({FROM_RECORDER_STATE} if watched else set()),
                waits_for=waits_for,
                triggers=triggers,
                watched=watched,
            )
        ]

    def _watched(self, trigger: dict[str, Any]) -> list[JsonObjectType]:
        """Return what the entities a state trigger watches did in the window."""
        platform = _platform(trigger)
        if platform not in ("state", "numeric_state"):
            return []

        summaries: list[JsonObjectType] = []
        for entity_id in _list(trigger.get(ATTR_ENTITY_ID)):
            if (history := self.histories.get(entity_id)) is None:
                continue
            changes = history.distinct_changes()
            states = [state for _when, state in changes]
            summary: JsonObjectType = {
                ATTR_ENTITY_ID: entity_id,
                "at_start": history.before,
                "changes": len(changes),
                "last_changes": [
                    {"when": as_time(when), "to": state} for when, state in changes[-5:]
                ],
            }
            if not history.complete:
                summary["incomplete"] = True

            summary.update(
                _reached(
                    trigger,
                    _name(self.hass, entity_id),
                    history.before,
                    states,
                    complete=history.complete,
                )
            )
            summaries.append(summary)
        return summaries


class _WhyNot(_AutomationsInWindow):
    """Looks at the automations that could have acted on an entity."""

    def __init__(
        self, hass: HomeAssistant, entity_id: str, start: datetime, end: datetime
    ) -> None:
        """Start, for an entity and a window."""
        super().__init__(hass, start, end)
        self.entity_id = entity_id

    def analyze(self, automation: Any, via: str | None) -> JsonObjectType:
        """Return what the records say about one automation, and what that means."""
        traces = [_told(trace) for trace in self.traces_of(automation)]
        row = self.analyze_traces(automation, traces, via)
        row["verdict"] = _verdict(row)
        return row

    @override
    def _to_whom(self) -> str:
        """Return the entity asked about, as the end of a sentence."""
        return f" to {_name(self.hass, self.entity_id)}"

    @override
    def _ran(
        self,
        steps: list[dict[str, Any]],
        when: str,
        trace_id: str,
        execution: str | None,
        config: Any,
    ) -> JsonObjectType:
        """Return what a run that went ahead did to the entity."""
        acted = acting_steps(
            self.hass, steps, self.entity_id, self.traces, config=config
        )
        if acted:
            path, action, moment = acted[0]
            target = self.histories.get(self.entity_id)
            state = (
                None if target is None or moment is None else target.state_at(moment)
            )
            if state in _UNAVAILABLE:
                return _finding(
                    "target_unavailable",
                    f"It ran and called {action} at {path}, but "
                    f"{_name(self.hass, self.entity_id)} was {state} then.",
                    {FROM_TRACE, FROM_RECORDER_STATE},
                    when=when,
                    action=action,
                    at_step=path,
                    trace_id=trace_id,
                )
            detail = f"It ran and called {action} at {path}"
            detail += (
                f", and {_name(self.hass, self.entity_id)} was {state} right before."
                if state is not None
                else "."
            )
            return _finding(
                "acted",
                detail,
                {FROM_TRACE} | ({FROM_RECORDER_STATE} if state is not None else set()),
                when=when,
                action=action,
                at_step=path,
                trace_id=trace_id,
            )

        choices = [
            {"at_step": step.get("path"), "choice": step["result"]["choice"]}
            for step in steps
            if isinstance(step.get("result"), dict) and "choice" in step["result"]
        ]
        detail = f"It ran, but called nothing on {_name(self.hass, self.entity_id)}"
        detail += ": it took another branch." if choices else "."
        if execution not in (None, "finished"):
            detail += f" The run ended as {execution}."
        return _finding(
            "other_branch" if choices else "did_not_act",
            detail,
            {FROM_TRACE},
            when=when,
            branches=choices,
            last_step=steps[-1].get("path") if steps else None,
            trace_id=trace_id,
        )

    def target_changes(
        self,
    ) -> tuple[bool | None, list[tuple[datetime, str | None]], bool]:
        """Return whether the entity itself changed in the window, and how.

        None when that is not known: without its history, without a single
        state on record for the window, or when not all of it was read and
        what was read held no change. Last, whether the changes are all of
        them.
        """
        if (history := self.histories.get(self.entity_id)) is None:
            return None, [], False
        # Nothing before the window and nothing in it, like a window from
        # before the recorder first saw it: nothing says it stayed the same.
        if history.before is None and not history.changes:
            return None, [], False
        changes = history.distinct_changes()
        # Without a state before the window, the first one is where it
        # started, like when it was set up, not a change.
        if history.before is None:
            changes = changes[1:]
        if not changes and not history.complete:
            return None, [], False
        return bool(changes), changes, history.complete

    def target_unavailable(self) -> list[JsonObjectType]:
        """Return when the entity itself could not be reached in the window."""
        if (history := self.histories.get(self.entity_id)) is None:
            return []
        return [
            {"state": state, "start": as_time(since), "end": as_time(until)}
            for state, since, until in history.periods(self.start, self.end)
            if state in _UNAVAILABLE
        ]


def _missed(
    trigger: dict[str, Any],
    before: str | None,
    states: list[str | None],
    *,
    complete: bool = True,
) -> dict[str, Any] | None:
    """Return what a trigger waited for that a watched entity never did.

    The states it did not get to, or the limit it did not pass. Only for
    what can be read without running anything: a template or another entity
    as a limit is left alone. So is a trigger on an attribute, or on what a
    template makes of the state: the history holds the state only. And a
    "never" needs all of the window read.
    """
    if not complete or "attribute" in trigger or "value_template" in trigger:
        return None
    if _platform(trigger) == "state":
        return _missed_state(trigger, states)
    return _missed_limit(trigger, _numbers_of([before, *states]))


def _missed_state(
    trigger: dict[str, Any], states: list[str | None]
) -> dict[str, Any] | None:
    """Return the states a state trigger waits for, when none was reached."""
    wanted = [str(to) for to in _list(trigger.get("to"))]
    # A template says what it waits for only once it renders.
    if (
        not wanted
        or any(is_template_string(to) for to in wanted)
        or any(state in wanted for state in states)
    ):
        return None
    return {"to": wanted}


def _missed_limit(
    trigger: dict[str, Any], numbers: list[float]
) -> dict[str, Any] | None:
    """Return the limit a numeric state trigger waits for, when never passed."""
    if not numbers:
        return None
    above, below = _number(trigger.get("above")), _number(trigger.get("below"))
    if above is not None and max(numbers) <= above:
        return {"above": trigger["above"]}
    if below is not None and min(numbers) >= below:
        return {"below": trigger["below"]}
    return None


def _numbers_of(states: list[str | None]) -> list[float]:
    """Return the states that are numbers."""
    return [number for state in states if (number := _number(state)) is not None]


def _reached(
    trigger: dict[str, Any],
    name: str,
    before: str | None,
    states: list[str | None],
    *,
    complete: bool = True,
) -> JsonObjectType:
    """Return whether a watched entity got where a state trigger waits for it."""
    reached: JsonObjectType = {}
    if (
        complete
        and "attribute" not in trigger
        and "value_template" not in trigger
        and _platform(trigger) != "state"
        and (numbers := _numbers_of([before, *states]))
    ):
        reached |= {"lowest": min(numbers), "highest": max(numbers)}

    missed = _missed(trigger, before, states, complete=complete)
    if missed is None:
        return reached
    if "to" in missed:
        return {"deduction": f"{name} never became {' or '.join(missed['to'])}"}
    [(side, limit)] = missed.items()
    return {**reached, "deduction": f"{name} never went {side} {limit}"}


def _said(value: Any) -> str:
    """Return a value from a shown configuration as words.

    The words are made from what `shown` left, so a template is never in
    them: it is only ever said to be one.
    """
    if isinstance(value, dict):
        return " and ".join(f"{_said(amount)} {unit}" for unit, amount in value.items())
    return "a template" if value == _A_TEMPLATE else str(value)


def _names(hass: HomeAssistant, entity_ids: Any) -> list[str]:
    """Return the names of the entities a configuration names."""
    return [
        _said(entity_id) if entity_id == _A_TEMPLATE else _name(hass, entity_id)
        for entity_id in _list(entity_ids)
    ]


def _either(values: Any) -> str:
    """Return one value, or several as alternatives."""
    return " or ".join(_said(value) for value in _list(values))


def _between(config: dict[str, Any], above: str, below: str) -> str:
    """Return the limits of a numeric state, or the times of a time condition."""
    limits = [
        f"{word} {_said(config[key])}"
        for key, word in ((above, "above"), (below, "below"))
        if config.get(key) is not None
    ]
    return " and ".join(limits)


def _clock(value: Any) -> str:
    """Return a time from a trace, which keeps it as text or as an object."""
    if isinstance(value, dict):
        value = value.get("isoformat", value)
    return str(value)[:5]


def _when(config: dict[str, Any]) -> str:
    """Return the after, before and weekdays of a time or sun condition."""
    when = [
        f"{key} {_said(config[key])}" for key in ("after", "before") if key in config
    ]
    if "weekday" in config:
        when.append(f"on {_either(config['weekday'])}")
    return f" ({', '.join(when)})" if when else ""


def _state_condition(hass: HomeAssistant, condition: dict[str, Any]) -> str:
    """Return a state condition in words."""
    entities = " and ".join(_names(hass, condition.get(ATTR_ENTITY_ID)))
    if attribute := condition.get("attribute"):
        entities = f"the {_said(attribute)} of {entities}"
    return f"the condition that {entities} is {_either(condition.get('state'))}"


def _numeric_state_condition(hass: HomeAssistant, condition: dict[str, Any]) -> str:
    """Return a numeric state condition in words."""
    entities = " and ".join(_names(hass, condition.get(ATTR_ENTITY_ID)))
    return f"the condition that {entities} is {_between(condition, 'above', 'below')}"


_CONDITION_WORDS: Final[dict[str, Callable[[HomeAssistant, dict[str, Any]], str]]] = {
    "state": _state_condition,
    "numeric_state": _numeric_state_condition,
    "time": lambda _hass, condition: f"the time condition{_when(condition)}",
    "sun": lambda _hass, condition: f"the sun condition{_when(condition)}",
    "template": lambda _hass, _condition: "a template",
    "and": lambda _hass, _condition: "the and of its conditions",
    "or": lambda _hass, _condition: "the or of its conditions",
    "not": lambda _hass, _condition: "the not of its conditions",
}


def describe_condition(hass: HomeAssistant, condition: Any) -> str:
    """Return a condition in a few words, the way somebody would say it."""
    if isinstance(condition, str):
        return "a template"
    if not isinstance(condition, dict):
        return "a condition"

    condition = shown(condition)
    kind = condition.get("condition")
    if (words := _CONDITION_WORDS.get(str(kind))) is None:
        return f"the {kind} condition"
    return words(hass, condition)


def _seen(
    condition: Any, steps: list[dict[str, Any]], path: str
) -> dict[str, Any] | None:
    """Return what a condition saw when it said no, if its trace kept that.

    The entity and the state it had then, or the time it was. The path is
    where the condition itself is in the trace.
    """
    if not isinstance(condition, dict):
        return None

    entity_ids = _list(condition.get(ATTR_ENTITY_ID))
    for step in steps:
        at = str(step.get("path", ""))
        result = step.get("result") or {}
        if not at.startswith(path) or result.get("result") is not False:
            continue
        if (
            "state" in result
            and (matched := re.search(r"/entity_id/(\d+)$", at)) is not None
        ):
            position = int(matched.group(1))
            if position < len(entity_ids) and not is_template_string(
                str(entity_ids[position])
            ):
                return {ATTR_ENTITY_ID: entity_ids[position], "state": result["state"]}
        if "now_time" in result:
            return {"time": _clock(result["now_time"])}
    return None


def _observed(
    hass: HomeAssistant, condition: Any, steps: list[dict[str, Any]], index: int
) -> str | None:
    """Return what a condition saw when it said no, in words."""
    if (seen := _seen(condition, steps, f"condition/{index}")) is None:
        return None
    if "time" in seen:
        return f"it was {seen['time']}"
    return f"{_name(hass, seen[ATTR_ENTITY_ID])} was {seen['state']}"


def _condition_said_no(
    hass: HomeAssistant,
    extended: dict[str, Any],
    steps: list[dict[str, Any]],
    when: str,
    trace_id: str,
) -> JsonObjectType:
    """Return which condition turned a run down, in words, as its trace says."""
    config = extended.get("config") or {}
    conditions = _list(config.get("conditions", config.get("condition")))
    for step in steps:
        if (
            matched := _TOP_LEVEL_CONDITION.fullmatch(str(step.get("path", "")))
        ) is None or (step.get("result") or {}).get("result") is not False:
            continue

        index = int(matched.group(1))
        condition = conditions[index] if index < len(conditions) else None
        detail = f"It ran, but {describe_condition(hass, condition)} said no"
        if (observed := _observed(hass, condition, steps, index)) is not None:
            detail += f": {observed}"
        return _finding(
            "condition_said_no",
            f"{detail}.",
            {FROM_TRACE},
            when=when,
            condition=condition,
            at_step=step["path"],
            result=step.get("result"),
            trace_id=trace_id,
        )

    return _finding(
        "condition_said_no",
        "It ran, but its conditions said no.",
        {FROM_TRACE},
        when=when,
        trace_id=trace_id,
    )


def _state_words(state: Any) -> str:
    """Return what reaching a state is called."""
    if state in ("on", "off"):
        return f"turn {state}"
    return f"become {_said(state)}"


def _state_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a state trigger waits for."""
    entities = " or ".join(_names(hass, trigger.get(ATTR_ENTITY_ID)))
    to, came_from = trigger.get("to"), trigger.get("from")
    if to is not None and came_from is not None:
        words = f"{entities} to go from {_either(came_from)} to {_either(to)}"
    elif to is not None:
        words = (
            f"{entities} to {' or '.join(_state_words(state) for state in _list(to))}"
        )
    elif came_from is not None:
        words = f"{entities} to change from {_either(came_from)}"
    else:
        words = f"{entities} to change"

    if (duration := trigger.get("for")) is not None:
        words += f" for {_said(duration)}"
    return words


def _numeric_state_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a numeric state trigger waits for."""
    entities = " or ".join(_names(hass, trigger.get(ATTR_ENTITY_ID)))
    return f"{entities} to go {_between(trigger, 'above', 'below')}"


def _time_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a time trigger waits for: a time, or the time an entity holds."""
    times = [
        _name(hass, at) if isinstance(at, str) and valid_entity_id(at) else _said(at)
        for at in _list(trigger.get("at"))
    ]
    return f"the time to be {' or '.join(times)}"


def _sun_trigger(_hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a sun trigger waits for."""
    offset = f" (offset {_said(trigger['offset'])})" if trigger.get("offset") else ""
    return f"{trigger.get('event', 'the sun')}{offset}"


def _home_assistant_trigger(_hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a trigger on Home Assistant itself waits for."""
    if trigger.get("event") == "shutdown":
        return "Home Assistant to shut down"
    return "Home Assistant to start"


_TRIGGER_WORDS: Final[dict[str, Callable[[HomeAssistant, dict[str, Any]], str]]] = {
    "state": _state_trigger,
    "numeric_state": _numeric_state_trigger,
    "time": _time_trigger,
    "sun": _sun_trigger,
    "homeassistant": _home_assistant_trigger,
    "event": lambda _hass, trigger: f"the event {_either(trigger.get('event_type'))}",
    "template": lambda _hass, _trigger: "a template to turn true",
    "time_pattern": lambda _hass, _trigger: "a time pattern",
}


def describe_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a trigger waits for, in a few words."""
    trigger = shown(trigger)
    platform = _platform(trigger)
    if (words := _TRIGGER_WORDS.get(str(platform))) is None:
        return f"a {platform} trigger"
    return words(hass, trigger)


def _stored_traces(automation: Any) -> int:
    """Return how many runs of an automation keep a trace."""
    trace = (getattr(automation, "raw_config", None) or {}).get("trace") or {}
    return int(trace.get("stored_traces", DEFAULT_STORED_TRACES))


def _kept_starts(traces: list[tuple[dict[str, Any], bool]]) -> list[datetime]:
    """Return when the runs with a stored trace started, not the non-triggers."""
    return [
        started
        for extended, not_triggered in traces
        if not not_triggered
        and (started := _moment(extended["timestamp"]["start"])) is not None
    ]


def _triggers(automation: Any) -> list[dict[str, Any]]:
    """Return the triggers of an automation, as written."""
    config = getattr(automation, "raw_config", None) or {}
    return [
        trigger
        for trigger in _list(config.get("triggers", config.get("trigger")))
        if isinstance(trigger, dict)
    ]


def _platform(trigger: dict[str, Any]) -> str | None:
    """Return what kind of trigger a trigger is."""
    return trigger.get("trigger", trigger.get("platform"))


# Which finding tells most about why it did not act, the first found first.
# What the automation did when it ran comes before what it was waiting for.
_TELLING: Final = (
    "condition_said_no",
    "still_running",
    "too_many_runs",
    "error",
    "target_unavailable",
    "other_branch",
    "did_not_act",
    "was_off",
    "was_not_on",
    "never_triggered",
    "no_action_starts",
    "no_runs_seen",
    "ran_without_trace",
    "acted",
    "trigger_did_not_fire",
    "traces_do_not_reach_back",
    "is_off_now",
    "no_traces",
)

_FIRST_SENTENCE: Final = re.compile(r"(?<=\.)\s")

# What the most telling finding about an automation comes down to. A fixed
# list, so a model can rely on it. What is not in here cannot be told.
_VERDICTS: Final = {
    "condition_said_no": "condition_failed",
    "still_running": "blocked_by_mode",
    "too_many_runs": "blocked_by_mode",
    "error": "error",
    "target_unavailable": "acted_while_unavailable",
    "other_branch": "ran_without_acting",
    "did_not_act": "ran_without_acting",
    "was_off": "off",
    "was_not_on": "off",
    "never_triggered": "did_not_trigger",
    "acted": "acted",
}
CANNOT_TELL: Final = "cannot_tell"


def _lead(row: JsonObjectType) -> JsonObjectType | None:
    """Return the finding that tells most about one automation."""
    return min(
        row["findings"],
        key=lambda finding: _TELLING.index(finding["finding"]),
        default=None,
    )


def _verdict(row: JsonObjectType) -> str:
    """Return the verdict about one automation, from its most telling finding.

    The same finding the summary tells, so the two never disagree.
    """
    if (lead := _lead(row)) is None:
        return CANNOT_TELL
    return _VERDICTS.get(str(lead["finding"]), CANNOT_TELL)


def _changed_summary(
    name: str,
    changes: list[tuple[datetime, str | None]],
    *,
    changed: bool | None,
    complete: bool,
) -> str:
    """Return one sentence on whether the entity changed in the window."""
    if changed is None:
        return f"Whether {name} changed in the window is not on record."
    if not changed:
        return f"{name} did not change in the window."
    when, to = changes[-1]
    times = "once" if len(changes) == 1 else f"{len(changes)} times"
    if not complete:
        # More was in the window than was read: a floor, and not the last.
        return f"{name} did change in the window, at least {times}."
    return (
        f"{name} did change in the window, {times}, the last time to {to} "
        f"{spoken_time(when)}."
    )


def _entity_changed(why_not: _WhyNot, name: str) -> tuple[JsonObjectType, str]:
    """Return whether the entity changed in the window, as fields and in words."""
    changed, changes, complete = why_not.target_changes()
    fields: JsonObjectType = {"entity_changed": changed}
    if changes:
        last_changes = changes[-5:]
        fields["entity_changes"] = [
            {"when": as_time(when), "to": state} for when, state in last_changes
        ]
        # Only the last ones are listed: say how many there were in all.
        if len(changes) > len(last_changes):
            fields["entity_changes_count"] = len(changes)
        if not complete:
            fields["entity_changes_incomplete"] = True
    return fields, _changed_summary(name, changes, changed=changed, complete=complete)


def _summary_of_rows(rows: list[JsonObjectType]) -> str:
    """Return one sentence per automation, the most telling automation first."""
    ranked = sorted(
        rows,
        key=lambda row: (
            len(_TELLING)
            if (lead := _lead(row)) is None
            else _TELLING.index(lead["finding"])
        ),
    )
    return " ".join(_row_summary(row) for row in ranked)


def _row_summary(row: JsonObjectType) -> str:
    """Return one sentence about one automation, from its most telling finding.

    Every detail is written about "it", so the name of the automation takes
    its place.
    """
    if (told := _lead(row)) is None:
        return f"{row['name']} has nothing on record in the window."

    sentence = _FIRST_SENTENCE.split(told["detail"], maxsplit=1)[0]
    return f"{row['name']}{sentence.removeprefix('It')}"


async def async_why_not(
    hass: HomeAssistant, entity_id: str, start: datetime | None, end: datetime | None
) -> JsonObjectType:
    """Deduce why the automations that act on an entity did not, in a window."""
    end = end or dt_util.utcnow()
    start = start or end - DEFAULT_WINDOW
    if start >= end:
        msg = "The start of the window has to be before its end."
        raise WhyError(msg, "no_window")

    why_not = _WhyNot(hass, entity_id, start, end)
    why_not.keep_to_what_is_kept()

    name = _name(hass, entity_id)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "name": name,
        "window": {"start": as_time(why_not.start), "end": as_time(end)},
    }

    automations = automations_acting_on(hass, entity_id)
    await why_not.async_read(
        [automation for automation, _via in automations], entity_id
    )

    # First whether it changed at all: then the question may be another.
    changed, changed_summary = _entity_changed(why_not, name)
    answer.update(changed)

    if not automations:
        answer["automations"] = []
        answer["summary"] = (
            f"{changed_summary} No automation acts on {name}: none has it as a "
            "target, directly, through its device, area, floor or label, or "
            "through a script it calls. A target written as a template is not "
            "read."
        )
        if why_not.notes:
            answer["notes"] = why_not.notes
        return answer

    rows = [why_not.analyze(automation, via) for automation, via in automations]

    answer["deduction"] = (
        "This is a deduction from the records. Each finding says what it rests on."
    )
    if unavailable := why_not.target_unavailable():
        answer["entity_unavailable"] = unavailable
    answer["automations"] = rows
    answer["summary"] = f"{changed_summary} {_summary_of_rows(rows)}"
    if why_not.notes:
        answer["notes"] = why_not.notes
    return answer

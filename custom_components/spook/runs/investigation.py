"""Spook - Your homie. What is on record of a change, an event or a run.

Home Assistant writes a context with every change: an ID, the ID of the
context it came from, and the user who asked, if anybody did. These read what
the state now, the recorder and the traces of automations and scripts hold of
one, and keep where each part came from.

For `why` and `why_not`, and for the editor, which asks the same.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import json
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import aliased

from homeassistant.components.automation import (
    DOMAIN as AUTOMATION_DOMAIN,
    EVENT_AUTOMATION_RELOADED,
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
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.components.trace.util import async_restore_traces
from homeassistant.const import (
    ATTR_ENTITY_ID,
    EVENT_CALL_SERVICE,
    EVENT_HOMEASSISTANT_START,
    SERVICE_RELOAD,
)
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.json import ExtendedJSONEncoder
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.util import dt as dt_util
from homeassistant.util.json import json_loads_object

from ..const import LOGGER
from ..recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from ..references.attribute_checking import recorder_metadata_ids
from .calls import as_list, call_of, entities_targeted, step_kind

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant, State

# How many steps back `why` follows a chain. Five covers a script called by
# an automation that reacted to a button somebody pressed, and then some.
MAX_DEPTH: Final = 5

# Where a finding comes from, so a model can say how sure it is.
FROM_LIVE_STATE: Final = "live_state"
FROM_RECORDER_STATE: Final = "recorder_state"
FROM_RECORDER_EVENT: Final = "recorder_event"
FROM_TRACE: Final = "trace"
FROM_CONFIGURATION: Final = "configuration"

# How much is read of one context. A scene can change a lot of entities at
# once, all in one context, and none of that many is needed to tell why.
_ROWS_PER_CONTEXT: Final = 100

# How long after Home Assistant started a first state still counts as one
# that came with the start. Integrations take a while to set up. Also how
# long the setup before the start may take.
_STARTED_WITHIN: Final = timedelta(minutes=10)

# How far apart two records of one write may be. They keep the same moment,
# down to the float the recorder stores it as.
SAME_WRITE: Final = timedelta(milliseconds=1)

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


class WhyError(Exception):
    """Raised when there is nothing to explain. The message is for a model.

    The reason is the same in one word, for who words it in another language.
    """

    def __init__(self, message: str, reason: str) -> None:
        """Keep the reason next to the message."""
        super().__init__(message)
        self.reason = reason


def moment_of(value: Any) -> datetime | None:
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


def name_of(hass: HomeAssistant, entity_id: str) -> str:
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
class Context:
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
class Change:  # pylint: disable=too-many-instance-attributes
    """A state change of one entity."""

    entity_id: str
    to: str | None
    when: datetime
    context: Context
    old: str | None = None
    old_known: bool = False
    found_in: set[str] = field(default_factory=set)
    # A write that only changed attributes, told as itself.
    attributes_only: bool = False


def record_of(changes: list[Change], change: Change) -> tuple[Change | None, bool]:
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

    near = [known for known in same if abs(known.when - change.when) <= SAME_WRITE]
    if len(near) == 1:
        return near[0], False
    return None, len(near) > 1


@dataclass(slots=True)
class Event:
    """An event the recorder kept, or a trace held."""

    event_type: str
    when: datetime
    data: dict[str, Any]
    context: Context
    found_in: set[str] = field(default_factory=set)


# A run is told by many records, each adding to it.
@dataclass(slots=True)
class Run:  # pylint: disable=too-many-instance-attributes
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
class Recorded:
    """What the recorder holds of one context."""

    changes: list[Change] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)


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
) -> Change | None:
    """Return a state change from a row of the recorder."""
    context_id, parent_id, user_id = _context_from_row(*context_bins)
    if context_id is None or updated_ts is None:
        return None
    return Change(
        entity_id=entity_id,
        to=state,
        when=dt_util.utc_from_timestamp(updated_ts),
        context=Context(context_id, parent_id, user_id, {FROM_RECORDER_STATE}),
        old=old_state,
        old_known=old_state_id is not None,
        found_in={FROM_RECORDER_STATE},
    )


def _event_from_row(
    event_type: str,
    fired_ts: float | None,
    shared_data: str | None,
    *context_bins: bytes | None,
) -> Event | None:
    """Return an event from a row of the recorder."""
    context_id, parent_id, user_id = _context_from_row(*context_bins)
    if context_id is None or fired_ts is None:
        return None
    try:
        data = json_loads_object(shared_data) if shared_data else {}
    except ValueError:
        data = {}
    return Event(
        event_type=event_type,
        when=dt_util.utc_from_timestamp(fired_ts),
        data=dict(data),
        context=Context(context_id, parent_id, user_id, {FROM_RECORDER_EVENT}),
        found_in={FROM_RECORDER_EVENT},
    )


def read_contexts(hass: HomeAssistant, context_ids: list[str]) -> dict[str, Recorded]:
    """Return the states and events the recorder kept of these contexts.

    Runs in the recorder's threads. Read by the index the recorder keeps on
    context, the same lookup the logbook makes for "triggered by".
    """
    found = {context_id: Recorded() for context_id in context_ids}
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


def read_change(
    hass: HomeAssistant, entity_id: str, at_or_before: float
) -> Change | None:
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


def read_start_of(hass: HomeAssistant, moment: float) -> float | None:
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
    return entry.entity_id in as_list(service_data.get(ATTR_ENTITY_ID))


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


def read_reload_around(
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


def read_removed_before(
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


def read_trace(trace: BaseTrace) -> tuple[dict[str, Any], bool]:
    """Return a trace as JSON would hold it, and whether nothing triggered."""
    return _plain(trace.as_extended_dict()), trace.not_triggered


def _trace_entity_id(hass: HomeAssistant, key: str) -> str | None:
    """Return the automation or script a trace is of."""
    domain, _, item_id = key.partition(".")
    return er.async_get(hass).async_get_entity_id(domain, domain, item_id)


def steps_of(extended: dict[str, Any]) -> list[dict[str, Any]]:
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


def run_from_trace(hass: HomeAssistant, key: str, trace: BaseTrace) -> Run:
    """Return a run, as its trace tells it."""
    extended = _plain(trace.as_extended_dict())
    steps = steps_of(extended)
    trigger = _trigger_of(steps)
    entity_id = _trace_entity_id(hass, key)
    domain = key.partition(".")[0]
    return Run(
        domain=domain,
        entity_id=entity_id,
        name=None if entity_id is None else name_of(hass, entity_id),
        when=moment_of(extended["timestamp"]["start"]) or dt_util.utcnow(),
        run_id=trace.run_id,
        trigger=trigger,
        trigger_description=extended.get("trigger")
        or (trigger or {}).get("description"),
        steps=steps,
        config=extended.get("config"),
        found_in={FROM_TRACE},
    )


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
        and step_kind(device_step) == cv.SCRIPT_ACTION_DEVICE_AUTOMATION
    ):
        return call_of(hass, device_step)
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
            acted.append((path, called[0], moment_of(step.get("timestamp"))))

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
                        steps_of(child_trace),
                        entity_id,
                        traces,
                        config=child_trace.get("config"),
                        depth=depth + 1,
                    )
                )
    return acted


def change_from_state(
    state: State, found_in: str, *, attributes_only: bool = False
) -> Change:
    """Return the last change of a state Home Assistant holds now.

    Or its last write, when that only changed attributes: the context of
    the state now is of that write, so it is told with its own moment.
    """
    context = state.context
    return Change(
        entity_id=state.entity_id,
        to=state.state,
        when=state.last_updated if attributes_only else state.last_changed,
        context=Context(context.id, context.parent_id, context.user_id, {found_in}),
        found_in={found_in},
        attributes_only=attributes_only,
    )


def calls_before(
    hass: HomeAssistant,
    run: Run,
    change: Change,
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


def acted_on(
    hass: HomeAssistant,
    run: Run,
    change: Change,
    traces: dict[str, list[BaseTrace]],
) -> tuple[str, str] | None:
    """Return the action and step of a run that made a change, if one did.

    The last call on the entity before the change: a run can turn a light
    on and later off, and only one of those made the change asked about.
    When a call has no moment in the trace, or two share the last one, the
    order says nothing, and then no call is named.
    """
    calls = calls_before(hass, run, change, traces)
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


def change_from_trigger(trigger: dict[str, Any]) -> Change | None:
    """Return the state change a state trigger fired on, as its trace keeps it."""
    to_state = trigger.get("to_state")
    if (
        not isinstance(to_state, dict)
        or not isinstance(context := to_state.get("context"), dict)
        or not context.get("id")
    ):
        return None
    from_state = trigger.get("from_state")
    when = moment_of(to_state.get("last_updated")) or moment_of(
        to_state.get("last_changed")
    )
    if (entity_id := to_state.get(ATTR_ENTITY_ID)) is None or when is None:
        return None
    return Change(
        entity_id=entity_id,
        to=to_state.get("state"),
        when=when,
        context=Context(
            context.get("id"),
            context.get("parent_id"),
            context.get("user_id"),
            {FROM_TRACE},
        ),
        old=from_state.get("state") if isinstance(from_state, dict) else None,
        old_known=True,
        found_in={FROM_TRACE},
    )


def event_from_trigger(trigger: dict[str, Any]) -> Event | None:
    """Return the event an event trigger fired on, as its trace keeps it."""
    event = trigger.get("event")
    if (
        not isinstance(event, dict)
        or not isinstance(context := event.get("context"), dict)
        or not context.get("id")
    ):
        return None
    return Event(
        event_type=str(event.get("event_type")),
        when=moment_of(event.get("time_fired")) or dt_util.utcnow(),
        data=event.get("data") if isinstance(event.get("data"), dict) else {},
        context=Context(
            context.get("id"),
            context.get("parent_id"),
            context.get("user_id"),
            {FROM_TRACE},
        ),
        found_in={FROM_TRACE},
    )


@dataclass(slots=True)
class Facts:
    """All that is known of one context."""

    context: Context
    changes: list[Change] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    runs: list[Run] = field(default_factory=list)
    # Records of a write that more than one record could be, kept apart.
    undecided: list[Change] = field(default_factory=list)

    @property
    def anything(self) -> bool:
        """Return whether any record of this context was found."""
        return bool(self.changes or self.events or self.runs)

    def causes(self) -> list[Change]:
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


class Investigation:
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

"""Spook - Your homie. What happened, as the logbook tells it.

The logbook already reads the recorder the way people want it read: state
changes and events in order, each with what caused it where the context
says so. An automation, a script, an action, another entity, a person. This
asks it the way its websocket does, and hands back a short list a model can
read without drowning in it.

What the logbook does not keep is said, not shown as a quiet day: a sensor
that measures all the time, an entity left out of the recorder or the
logbook, a window the recorder no longer reaches.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.automation import EVENT_AUTOMATION_TRIGGERED
from homeassistant.components.logbook import DOMAIN as LOGBOOK_DOMAIN
from homeassistant.components.logbook.helpers import (
    async_determine_event_types,
    async_filter_entities,
)
from homeassistant.components.logbook.processor import EventProcessor
from homeassistant.components.script import EVENT_SCRIPT_STARTED
from homeassistant.const import ATTR_ENTITY_ID, EVENT_CALL_SERVICE
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from ..const import LOGGER
from ..house.integration_diagnostics import without_secrets
from ..llm_tools.people import person_of_user
from ..recorder_database.questions import (
    RECORDER_ANSWERS_WITHIN,
    RecorderDidNotAnswer,
    async_ask_in_time,
    async_queue_barrier,
    recorder_can_answer,
    recorder_stopped,
)
from .arguments import DEFAULT_WINDOW, as_time

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# How long an error from the logbook may be quoted. The rest is in the
# logbook itself.
_MESSAGE_LENGTH: Final = 200

# How much of an area or the whole house is read at once. The logbook reads
# a whole window before Spook can cut it short, and a busy house fills ten
# days with a lot. A long read holds up every other question Spook has for
# the recorder, so one day at a time.
MAX_WIDE_WINDOW: Final = timedelta(days=1)

# Why the logbook has nothing of an entity.
LEFT_OUT_MEASURED: Final = "measured"
LEFT_OUT_BY_RECORDER: Final = "recorder"
LEFT_OUT_BY_LOGBOOK: Final = "logbook"


class TimelineError(Exception):
    """Raised when the logbook could not be asked. The message is for a model."""


@dataclass(slots=True)
class _Subject:
    """What the timeline is about: one entity, one area, or the whole house."""

    entity_ids: list[str] | None = None
    device_ids: list[str] | None = None
    about: JsonObjectType = field(default_factory=dict)
    # The entity every entry is about, so it is not repeated on each one.
    single_entity_id: str | None = None
    # Whether Home Assistant knows the entity asked about. A removed one can
    # still have rows, so this is no reason to refuse, but nothing found is
    # then no proof that nothing happened.
    known: bool = True
    # How long a window is read at once, None for as long as is kept.
    max_window: timedelta | None = MAX_WIDE_WINDOW
    # The entities the logbook is set to keep, when Spook has to apply that
    # itself. The logbook only does so for the whole house.
    logbook_filter: Callable[[str], bool] | None = None


@callback
def logbook_leaves_out(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return why the logbook has nothing of an entity, None when it has.

    `LEFT_OUT_MEASURED` for an entity that measures all the time, which the
    logbook never shows. `LEFT_OUT_BY_RECORDER` and `LEFT_OUT_BY_LOGBOOK`
    for one that is set to be left out of either.
    """
    if not async_filter_entities(hass, [entity_id]):
        return LEFT_OUT_MEASURED

    if (recorder_filter := get_instance(hass).entity_filter) is not None and (
        not recorder_filter(entity_id)
    ):
        return LEFT_OUT_BY_RECORDER

    if (logbook_filter := hass.data[LOGBOOK_DOMAIN].entity_filter) is not None and (
        not logbook_filter(entity_id)
    ):
        return LEFT_OUT_BY_LOGBOOK

    return None


@callback
def _entity_subject(hass: HomeAssistant, entity_id: str) -> _Subject:
    """Return one entity to look at, or why the logbook has nothing of it."""
    if (left_out := logbook_leaves_out(hass, entity_id)) == LEFT_OUT_MEASURED:
        msg = (
            f"The logbook leaves out {entity_id}: it measures continuously, "
            "like a temperature or a power sensor. Its values are in its "
            "history, not in the logbook."
        )
        raise TimelineError(msg)

    if left_out == LEFT_OUT_BY_RECORDER:
        msg = f"The recorder is set to leave out {entity_id}, so nothing of it is kept."
        raise TimelineError(msg)

    if left_out == LEFT_OUT_BY_LOGBOOK:
        msg = f"The logbook is set to leave out {entity_id}, so it shows nothing of it."
        raise TimelineError(msg)

    about: JsonObjectType = {ATTR_ENTITY_ID: entity_id}
    if (state := hass.states.get(entity_id)) is not None:
        about["name"] = state.name
    return _Subject(
        entity_ids=[entity_id],
        about=about,
        single_entity_id=entity_id,
        known=state is not None or er.async_get(hass).async_get(entity_id) is not None,
        max_window=None,
    )


@callback
def _area_subject(hass: HomeAssistant, area: str) -> _Subject:
    """Return the entities and devices in an area, found by its ID or name."""
    area_registry = ar.async_get(hass)
    entry = area_registry.async_get_area(area) or area_registry.async_get_area_by_name(
        area
    )
    if entry is None:
        msg = f"No area with the ID or name {area}. spook__manifest lists the areas."
        raise TimelineError(msg)

    entity_registry = er.async_get(hass)
    device_registry = dr.async_get(hass)
    # Home Assistant's own list of the devices in an area has the child
    # devices that are there through their parent already.
    devices = dr.async_entries_for_area(device_registry, entry.id)

    # An entity without an area of its own is where its device is, and a
    # child device without one is where its parent is.
    entity_ids = {
        registered.entity_id
        for registered in entity_registry.entities.values()
        if er.async_get_effective_area_id(hass, registered) == entry.id
    }

    device_ids = [device.id for device in devices]
    kept_entity_ids = async_filter_entities(hass, sorted(entity_ids))

    # The logbook reads the entities it is asked for, also the ones it is
    # set to leave out. Asked for one, Spook refuses; in an area, they go.
    if (logbook_filter := hass.data[LOGBOOK_DOMAIN].entity_filter) is not None:
        kept_entity_ids = [
            entity_id for entity_id in kept_entity_ids if logbook_filter(entity_id)
        ]

    if not kept_entity_ids and not device_ids:
        msg = (
            f"Nothing in {entry.name} is in the logbook: it has no devices, "
            "and its entities, if any, all measure continuously or are left "
            "out of the logbook."
        )
        raise TimelineError(msg)

    return _Subject(
        entity_ids=kept_entity_ids or None,
        device_ids=device_ids or None,
        about={"area_id": entry.id, "name": entry.name},
        logbook_filter=logbook_filter,
    )


@dataclass(slots=True)
class _Window:
    """The moments to look between, and what was said about moving them."""

    start: datetime
    end: datetime
    notes: list[str] = field(default_factory=list)


def _window(
    hass: HomeAssistant,
    start: datetime | None,
    end: datetime | None,
    max_window: timedelta | None,
) -> _Window:
    """Return the window to read, inside what the recorder still keeps.

    No longer than the subject allows: the most recent part of the window
    is read, and a note says how to read the part before it.
    """
    now = dt_util.utcnow()
    end = min(end or now, now)
    if start is None:
        try:
            start = end - DEFAULT_WINDOW
        except OverflowError as err:
            # An end in the first day of the year 1 has no day before it.
            msg = "The end of the window is too far back to look before it."
            raise TimelineError(msg) from err

    if start >= end:
        msg = "The start of the window has to be before its end, and before now."
        raise TimelineError(msg)

    window = _Window(start, end)
    keep_days = get_instance(hass).keep_days
    kept_from = now - timedelta(days=keep_days)
    if start < kept_from:
        if end <= kept_from:
            msg = (
                f"The recorder keeps {keep_days} days, from {as_time(kept_from)}. "
                "The whole window is before that, and what it does not keep "
                "cannot be looked at."
            )
            raise TimelineError(msg)
        window.start = kept_from
        window.notes.append(
            f"The recorder keeps {keep_days} days, so the window starts at "
            f"{as_time(kept_from)}."
        )

    if max_window is not None and window.end - window.start > max_window:
        # The start asked for stays in the next call, or the day before
        # would be read from a default instead.
        asked_start = window.start
        window.start = window.end - max_window
        window.notes.append(
            "An area or the whole house is read one day at a time, so the "
            f"window starts at {as_time(window.start)}. Ask again with "
            f"start_time '{_exact_time(asked_start)}' and end_time "
            f"'{_exact_time(window.start)}' for the part before."
        )
    return window


def _exact_time(moment: datetime) -> str:
    """Return a moment as local ISO 8601, down to the microsecond."""
    return dt_util.as_local(moment).isoformat()


def _not_after(timestamp: float) -> datetime:
    """Return the moment of a timestamp, never later than it.

    The recorder keeps a moment as a float. Turned back into a moment it is
    rounded to the microsecond, which can be just after it: a page that
    ends there would show that entry again.
    """
    moment = dt_util.utc_from_timestamp(timestamp)
    if moment.timestamp() > timestamp:
        moment -= timedelta(microseconds=1)
    return moment


async def _async_who(
    hass: HomeAssistant, user_ids: set[str]
) -> dict[str, JsonObjectType]:
    """Return who each user is: the person they are, or their user name."""
    who: dict[str, JsonObjectType] = {}
    for user_id in user_ids:
        if (person := person_of_user(hass, user_id)) is not None:
            who[user_id] = {"person": person.name}
        elif (user := await hass.auth.async_get_user(user_id)) is not None:
            who[user_id] = {"user": user.name}
        else:
            who[user_id] = {"user": "a user that no longer exists"}
    return who


def caused_by(
    entry: dict[str, Any], who: dict[str, JsonObjectType]
) -> JsonObjectType | None:
    """Return what the logbook says caused an entry, None when it does not say."""
    cause: JsonObjectType = {}
    event_type = entry.get("context_event_type")

    if event_type == EVENT_AUTOMATION_TRIGGERED:
        cause["automation"] = entry.get("context_entity_id")
        cause["name"] = entry.get("context_name")
        if source := entry.get("context_source"):
            cause["trigger"] = str(without_secrets(str(source)))
    elif event_type == EVENT_SCRIPT_STARTED:
        cause["script"] = entry.get("context_entity_id")
        cause["name"] = entry.get("context_name")
    elif event_type == EVENT_CALL_SERVICE:
        cause["action"] = (
            f"{entry.get('context_domain')}.{entry.get('context_service')}"
        )
    elif "context_state" in entry:
        cause[ATTR_ENTITY_ID] = entry.get("context_entity_id")
        cause["name"] = entry.get("context_entity_id_name")
        cause["state"] = entry["context_state"]
    elif event_type is not None:
        cause["event"] = event_type
        cause["integration"] = entry.get("context_domain")
        if context_entity_id := entry.get("context_entity_id"):
            cause[ATTR_ENTITY_ID] = context_entity_id
        if message := entry.get("context_message"):
            cause["message"] = str(without_secrets(str(message)))[:_MESSAGE_LENGTH]

    if (user_id := entry.get("context_user_id")) is not None:
        cause.update(who.get(user_id, {}))

    return {key: value for key, value in cause.items() if value is not None} or None


def _entry_row(
    entry: dict[str, Any], subject: _Subject, who: dict[str, JsonObjectType]
) -> JsonObjectType:
    """Return one logbook entry, short."""
    row: JsonObjectType = {
        # To the microsecond: spook__why takes this moment, and a moment
        # cut to the second can be before the change it is about.
        "when": _exact_time(dt_util.utc_from_timestamp(entry["when"])),
    }

    entity_id = entry.get(ATTR_ENTITY_ID)
    if entity_id is not None and entity_id != subject.single_entity_id:
        row[ATTR_ENTITY_ID] = entity_id
        if name := entry.get("name"):
            row["name"] = name
    elif entity_id is None and (name := entry.get("name")):
        row["name"] = name

    if "state" in entry:
        row["state"] = entry["state"]
    else:
        if domain := entry.get("domain"):
            row["integration"] = domain
        if message := entry.get("message"):
            # Anything can write to the logbook, a URL with its password too.
            row["message"] = str(without_secrets(str(message)))[:_MESSAGE_LENGTH]

    # What an event entity saw, like a button pressed twice.
    if event_type := (entry.get("attributes") or {}).get("event_type"):
        row["event_type"] = event_type

    if (cause := caused_by(entry, who)) is not None:
        row["by"] = cause
    return row


def _cut(entries: list[dict[str, Any]], limit: int) -> int:
    """Return where to cut the oldest off, keeping the most recent ones.

    Never between two entries of the same moment: the next page ends right
    before the oldest shown, and would miss the others of that moment.
    Fewer than the limit are shown rather than split a moment.
    """
    if len(entries) <= limit:
        return 0

    # A moment as the next page sees it: to the microsecond. Two entries
    # apart by less than that are one moment to it.
    moments = [_not_after(entry["when"]) for entry in entries]

    cut = len(entries) - limit
    while cut < len(entries) and moments[cut] == moments[cut - 1]:
        cut += 1
    if cut < len(entries):
        return cut

    # The most recent moment alone has more entries than the limit. All of
    # it, then, over the limit: half of it would be lost to every page.
    cut = len(entries) - limit
    while cut > 0 and moments[cut] == moments[cut - 1]:
        cut -= 1
    return cut


def _next(left_out: int, oldest_shown: dict[str, Any], window: _Window) -> str:
    """Return how to read the entries before the ones shown.

    With the start of this window: left out, the next call would count a
    day back from its own end, and leave the window that was asked about.
    """
    moment = _exact_time(_not_after(oldest_shown["when"]))
    entries = "entry is" if left_out == 1 else "entries are"
    return (
        f"{left_out} earlier {entries} left out, the most recent are shown. "
        f"Ask again with start_time '{_exact_time(window.start)}' and end_time "
        f"'{moment}' for the ones before these, or narrow the window."
    )


@callback
def _subject(hass: HomeAssistant, entity_id: str | None, area: str | None) -> _Subject:
    """Return what to look at: an entity, an area, or the whole house."""
    if entity_id is not None and area is not None:
        msg = "Ask about an entity or an area, not both."
        raise TimelineError(msg)

    if entity_id is not None:
        return _entity_subject(hass, entity_id)
    if area is not None:
        return _area_subject(hass, area)
    return _Subject(about={"house": True})


async def _async_wait_for_commit(hass: HomeAssistant) -> None:
    """Wait until what happened so far is in the database, the way the logbook does.

    The recorder writes in batches, every few seconds. An automation that
    asks right after the door unlocked would read the logbook without that
    very change in it. Asked to, the recorder writes what it has now. Never
    waited on for longer than Spook waits for any answer of the recorder:
    then what is in the database already is read.
    """
    # A recorder that stopped writes nothing more, and works no barrier.
    if recorder_stopped(hass):
        return

    commit = async_queue_barrier(hass)
    try:
        async with asyncio.timeout(RECORDER_ANSWERS_WITHIN):
            await commit
    except TimeoutError:
        LOGGER.debug("The recorder did not write in time, reading what it has")


async def _async_read(
    hass: HomeAssistant, subject: _Subject, window: _Window
) -> list[dict[str, Any]]:
    """Return the logbook entries of a subject in a window, oldest first.

    Built on the event loop and read in the recorder's threads, the way the
    logbook's own websocket does it.

    The logbook leaves out both ends of a window. An entry right on the
    start goes to this window, then, and not to the one before it, which
    ends there: read from a microsecond earlier, and drop what is before.
    """
    await _async_wait_for_commit(hass)

    processor = EventProcessor(
        hass,
        async_determine_event_types(hass, subject.entity_ids, subject.device_ids),
        subject.entity_ids,
        subject.device_ids,
        timestamp=True,
        include_entity_name=True,
    )
    try:
        entries = await async_ask_in_time(
            hass,
            processor.get_events,
            window.start - timedelta(microseconds=1),
            window.end,
        )
    except RecorderDidNotAnswer as err:
        LOGGER.debug("Spook could not read the logbook", exc_info=True)
        msg = f"The logbook could not be read: {err}"
        raise TimelineError(msg) from err
    # A database error is logged by the recorder already. Its text can hold
    # the query and what was in it, so it stays in the log.
    except SQLAlchemyError as err:
        LOGGER.debug("Spook could not read the logbook", exc_info=True)
        msg = "The logbook could not be read: the database gave an error."
        raise TimelineError(msg) from err

    start = window.start.timestamp()
    entries = [entry for entry in entries if entry["when"] >= start]

    # What a device did can be about an entity the logbook leaves out.
    if (logbook_filter := subject.logbook_filter) is not None:
        entries = [
            entry
            for entry in entries
            if (entity_id := entry.get(ATTR_ENTITY_ID)) is None
            or logbook_filter(entity_id)
        ]

    entries.sort(key=lambda entry: entry["when"])
    return entries


@callback
def logbook_can_answer(hass: HomeAssistant) -> bool:
    """Return whether the logbook can be read: the recorder is there, and free."""
    return recorder_can_answer(hass) and LOGBOOK_DOMAIN in hass.data


async def async_read_logbook(
    hass: HomeAssistant, entity_ids: list[str], start: datetime, end: datetime
) -> list[dict[str, Any]]:
    """Return the logbook entries of entities between two moments, oldest first.

    Read the same way the timeline reads one entity: an entry right on the
    start is in, one right on the end is not. Ask `logbook_leaves_out` and
    `logbook_can_answer` first; raises `TimelineError` when the logbook
    could not be read.
    """
    return await _async_read(
        hass, _Subject(entity_ids=entity_ids, max_window=None), _Window(start, end)
    )


async def async_timeline(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    *,
    entity_id: str | None,
    area: str | None,
    start: datetime | None,
    end: datetime | None,
    limit: int,
) -> JsonObjectType:
    """Return what the logbook has for an entity, an area or the house."""
    if not logbook_can_answer(hass):
        msg = (
            "The recorder is not loaded, or busy upgrading its database, so "
            "the logbook cannot be read right now."
        )
        raise TimelineError(msg)

    subject = _subject(hass, entity_id, area)
    window = _window(hass, start, end, subject.max_window)
    entries = await _async_read(hass, subject, window)

    cut = _cut(entries, limit)
    shown = entries[cut:]
    who = await _async_who(
        hass,
        {user_id for entry in shown if (user_id := entry.get("context_user_id"))},
    )

    answer: JsonObjectType = {
        **subject.about,
        "window": {"start": as_time(window.start), "end": as_time(window.end)},
        "total": len(entries),
        "entries": [_entry_row(entry, subject, who) for entry in shown],
    }

    if not subject.known:
        window.notes.append(
            f"Home Assistant does not know {entity_id}: it has no state and is "
            "not in the entity registry. Check the entity ID. A removed entity "
            "can still have rows in the logbook."
        )
    elif not entries:
        answer["hint"] = (
            "The logbook has no entries in this window. That is not proof "
            "nothing changed: sensors that measure continuously, and "
            "entities left out of the logbook, never show in it."
        )

    if cut:
        answer["next"] = _next(cut, shown[0], window)
        # The same two moments, for whoever pages on without reading.
        answer["next_page"] = {
            "start_time": _exact_time(window.start),
            "end_time": _exact_time(_not_after(shown[0]["when"])),
        }

    if len(shown) > limit:
        answer["over_limit"] = (
            f"{len(shown)} entries share the moment {as_time(_not_after(shown[0]['when']))}"
            ", more than the limit. All of them are shown, so none is lost."
        )

    if window.notes:
        answer["notes"] = window.notes
    return answer

"""Spook - Your homie. Finding calendar events to change or remove."""

from __future__ import annotations

import dataclasses
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.calendar.const import (
    EVENT_RECURRENCE_ID,
    EVENT_SUMMARY,
    EVENT_UID,
    CalendarServiceArgument,
)
from homeassistant.components.calendar.helper import list_events_dict_factory
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ...const import DOMAIN

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.calendar import CalendarEntity, CalendarEvent
    from homeassistant.core import ServiceCall

ATTR_SEARCH = "search"

# How far `calendar.find_events` looks when it is not told: a week, the
# same as Home Assistant's own calendar tool for assistants looks.
SEARCH_WINDOW: Final = timedelta(days=7)

# And how far at most: a year. A calendar works out every occurrence of a
# repeating event in the window, so a daily one is 366 events already.
LONGEST_SEARCH_WINDOW: Final = timedelta(days=366)

# Where to look. Read the way `calendar.get_events` reads it: from a start,
# which is now unless given, until an end or for a duration.
WINDOW_SCHEMA = {
    vol.Optional(CalendarServiceArgument.START_DATE_TIME): cv.datetime,
    vol.Exclusive(CalendarServiceArgument.END_DATE_TIME, "end"): cv.datetime,
    vol.Exclusive(CalendarServiceArgument.DURATION, "end"): vol.All(
        cv.time_period, cv.positive_timedelta
    ),
}

# Which events, and where to look for them. A recurrence ID picks one
# occurrence of a repeating event: they all share its uid. An empty one is
# what find events hands back for an event that does not repeat, passed
# on by a template.
FIND_SCHEMA = {
    vol.Optional(EVENT_SUMMARY): cv.string,
    vol.Optional(EVENT_UID): cv.string,
    vol.Optional(EVENT_RECURRENCE_ID): vol.Any(None, cv.string),
    **WINDOW_SCHEMA,
}


def _window_of(
    call: ServiceCall,
    *,
    default: timedelta | None = None,
    longest: timedelta | None = None,
) -> tuple[datetime, datetime]:
    """Return the stretch of time to look in, in local time.

    There is no looking through a calendar without saying how far, unless
    there is a default for it. Worked out and compared in UTC: in local
    time, the hour the clocks go back happens twice, and Python compares
    two local times by what the clock says. A time written without a zone
    is Home Assistant's own.
    """
    start = dt_util.as_utc(
        call.data.get(CalendarServiceArgument.START_DATE_TIME) or dt_util.utcnow()
    )

    if (duration := call.data.get(CalendarServiceArgument.DURATION)) is not None:
        end = start + duration
    elif (end_at := call.data.get(CalendarServiceArgument.END_DATE_TIME)) is not None:
        end = dt_util.as_utc(end_at)
    elif default is not None:
        end = start + default
    else:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="calendar_range_required",
        )

    if end <= start:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="calendar_range_backwards",
        )

    if longest is not None and end - start > longest:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="calendar_range_too_long",
            translation_placeholders={"days": str(longest.days)},
        )

    return dt_util.as_local(start), dt_util.as_local(end)


async def async_find_events(
    entity: CalendarEntity, call: ServiceCall
) -> list[CalendarEvent]:
    """Return the events a call is about, by their title, their uid, or both.

    `calendar.get_events` leaves the uid out of what it returns, so an
    automation that wants to change an event has no way to learn it. Looking
    events up by their title, inside a stretch of time, is what it can do.
    A recurrence ID narrows it to that one occurrence of a repeating event.

    A title or a uid is required. "Everything in the next week" is not a
    question this answers: that is how a calendar gets emptied by accident.
    """
    summary: str | None = call.data.get(EVENT_SUMMARY)
    uid: str | None = call.data.get(EVENT_UID)
    recurrence_id: str | None = call.data.get(EVENT_RECURRENCE_ID) or None
    if summary is None and uid is None:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="calendar_events_which",
        )

    start, end = _window_of(call)
    events = await entity.async_get_events(entity.hass, start, end)

    return [
        event
        for event in events
        if (summary is None or event.summary == summary)
        and (uid is None or event.uid == uid)
        and (recurrence_id is None or event.recurrence_id == recurrence_id)
    ]


async def async_search_events(
    entity: CalendarEntity, call: ServiceCall
) -> list[CalendarEvent]:
    """Return the events in a stretch of time that mention what is searched.

    Searched in the title, the description and the place, without minding
    capitals, as one piece of text: "bin day" finds "Bin day (green)", not
    "Bin collection day". Nothing searched for is every event.

    Soonest first, by the moment it starts rather than what the clock says,
    which is the same but for the hour the clocks go back. Most calendars
    hand them over like that already; some do not, and `events[0]` is then
    still the next one.
    """
    start, end = _window_of(call, default=SEARCH_WINDOW, longest=LONGEST_SEARCH_WINDOW)
    events = await entity.async_get_events(entity.hass, start, end)

    # An empty search is a field left out, the way a blueprint passes an
    # input nobody filled in.
    if search := (call.data.get(ATTR_SEARCH) or "").strip().casefold():
        events = [event for event in events if _mentions(event, search)]

    return sorted(events, key=lambda event: dt_util.as_utc(event.start_datetime_local))


def _mentions(event: CalendarEvent, search: str) -> bool:
    """Return whether the title, description or place of an event has a text."""
    return any(
        search in text.casefold()
        for text in (event.summary, event.description, event.location)
        if text
    )


def describe(event: CalendarEvent) -> dict[str, Any]:
    """Return an event the way an action hands it back, uid included."""
    return {
        "uid": event.uid,
        "recurrence_id": event.recurrence_id,
        "summary": event.summary,
        "start": event.start.isoformat(),
        "end": event.end.isoformat(),
    }


def describe_in_full(event: CalendarEvent) -> dict[str, Any]:
    """Return an event as `calendar.get_events` does, with what it leaves out.

    The same fields, made the same way, so a template written for one reads
    the other. Then what `calendar.update_event` and `calendar.delete_event`
    need to find it again, and whether it lasts whole days. Those are always
    there, empty when the calendar does not say: a calendar that gives its
    events no uid hands back `null`.
    """
    return {
        **dataclasses.asdict(event, dict_factory=list_events_dict_factory),
        "uid": event.uid,
        "recurrence_id": event.recurrence_id,
        "rrule": event.rrule,
        "all_day": event.all_day,
    }

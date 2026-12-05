"""Tests for the calendar.find_events action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.calendar import CalendarEvent
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.ectoplasms.calendar.services import (
    delete_event,
    find_events,
    update_event,
)

from .conftest import AGENDA, READ_ONLY, an_event, async_set_up_calendars, at

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import FakeCalendar


async def _setup(hass: HomeAssistant) -> dict[str, FakeCalendar]:
    """Set up the calendars, and the action with update and delete next to it."""
    assert await async_setup_component(hass, "homeassistant", {})
    calendars = await async_set_up_calendars(hass)
    for module in (find_events, update_event, delete_event):
        module.SpookService(hass).async_register()
    await hass.async_block_till_done()
    return calendars


async def _find(
    hass: HomeAssistant,
    entity_id: str | list[str] = AGENDA,
    context: Context | None = None,
    **data: Any,
) -> dict[str, Any]:
    """Find events, and return what was handed back, per calendar."""
    return await hass.services.async_call(  # type: ignore[return-value]
        "calendar",
        "find_events",
        {"entity_id": entity_id, **data},
        blocking=True,
        return_response=True,
        context=context,
    )


def _summaries(response: dict[str, Any], entity_id: str = AGENDA) -> list[str]:
    """Return the titles of the events found in one calendar, in order."""
    return [event["summary"] for event in response[entity_id]["events"]]


async def test_text_is_found_in_the_title_description_or_place(
    hass: HomeAssistant,
) -> None:
    """Test a search finds the text anywhere in those three, any capitals."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        an_event("Put the BINS out", 2, "title"),
        an_event("Chores", 3, "description", description="Bins and recycling"),
        an_event("Walk", 4, "location", location="Along the bins"),
        an_event("Dentist", 5, "miss", description="Bring the card"),
    ]

    response = await _find(hass, search="bins")

    assert _summaries(response) == ["Put the BINS out", "Chores", "Walk"]


async def test_the_search_is_one_piece_of_text(hass: HomeAssistant) -> None:
    """Test the words of a search are found together, not each on their own."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        an_event("Bin day (green)", 2, "together"),
        an_event("Bin collection day", 3, "apart"),
    ]

    response = await _find(hass, search="  bin day ")

    assert _summaries(response) == ["Bin day (green)"]


@pytest.mark.parametrize("search", [None, ""])
async def test_without_a_search_every_event_is_found(
    hass: HomeAssistant, search: str | None
) -> None:
    """Test no search, or an empty one, finds everything in the window.

    An empty one is what a blueprint passes for an input left empty.
    """
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Dentist", 2, "a"), an_event("Dinner", 3, "b")]

    data = {} if search is None else {"search": search}
    response = await _find(hass, **data)

    assert _summaries(response) == ["Dentist", "Dinner"]


async def test_soonest_first_whatever_order_the_calendar_gives(
    hass: HomeAssistant,
) -> None:
    """Test the events come soonest first, so the first one is the next one."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Later", 30, "b"), an_event("Sooner", 2, "a")]

    response = await _find(hass)

    assert _summaries(response) == ["Sooner", "Later"]


async def test_a_week_ahead_when_not_told(hass: HomeAssistant) -> None:
    """Test the window is a week from now, without an end or a duration."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        an_event("Six days out", 6 * 24, "in"),
        an_event("Eight days out", 8 * 24, "out"),
    ]

    response = await _find(hass)

    assert _summaries(response) == ["Six days out"]


async def test_an_end_or_a_duration_sets_the_window(hass: HomeAssistant) -> None:
    """Test the window is read like `calendar.get_events` reads it."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Soon", 2, "a"), an_event("Next month", 24 * 30, "b")]

    by_duration = await _find(hass, duration={"days": 40})
    by_end = await _find(hass, end_date_time=at(3).isoformat())
    from_a_start = await _find(
        hass, start_date_time=at(24 * 29).isoformat(), duration={"days": 2}
    )

    assert _summaries(by_duration) == ["Soon", "Next month"]
    assert _summaries(by_end) == ["Soon"]
    assert _summaries(from_a_start) == ["Next month"]


async def test_an_end_without_a_time_zone_is_local(hass: HomeAssistant) -> None:
    """Test an end written without a zone is read against now, which has one.

    Comparing the two as they came would fail: Python does not compare a
    time with a zone to one without.
    """
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Soon", 2, "a")]

    end = (dt_util.now() + timedelta(hours=5)).replace(tzinfo=None)
    response = await _find(hass, end_date_time=end.isoformat())

    assert _summaries(response) == ["Soon"]


def _amsterdam(utc_hour: int, utc_minute: int) -> datetime:
    """Return a moment of the night the clocks go back, in Amsterdam's time.

    From 00:00 to 01:00 UTC it is 02:00 to 03:00 summer time, and from 01:00
    to 02:00 UTC it is 02:00 to 03:00 winter time: the same hour, twice.
    """
    return dt_util.as_local(
        datetime(2026, 10, 25, utc_hour, utc_minute, tzinfo=dt_util.UTC)
    )


async def test_a_window_across_the_hour_the_clocks_go_back(
    hass: HomeAssistant,
) -> None:
    """Test a window is measured in time that passes, not on the clock.

    From 02:45 summer time to 02:15 winter time is half an hour, though the
    clock says it ends before it starts. And half an hour from 02:45 summer
    time is 02:15 winter time, not 03:15.
    """
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        CalendarEvent(
            start=_amsterdam(0, 50), end=_amsterdam(0, 55), summary="In", uid="in"
        ),
        CalendarEvent(
            start=_amsterdam(1, 30), end=_amsterdam(1, 40), summary="Out", uid="out"
        ),
    ]

    by_end = await _find(
        hass,
        start_date_time="2026-10-25T02:45:00+02:00",
        end_date_time="2026-10-25T02:15:00+01:00",
    )
    by_duration = await _find(
        hass, start_date_time="2026-10-25T02:45:00+02:00", duration={"minutes": 30}
    )

    assert _summaries(by_end) == ["In"]
    assert _summaries(by_duration) == ["In"]


async def test_soonest_first_across_the_hour_the_clocks_go_back(
    hass: HomeAssistant,
) -> None:
    """Test 02:45 summer time comes before 02:30 winter time.

    On the clock it is the other way around.
    """
    await hass.config.async_set_time_zone("Europe/Amsterdam")
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        CalendarEvent(
            start=_amsterdam(1, 30), end=_amsterdam(1, 40), summary="Winter", uid="w"
        ),
        CalendarEvent(
            start=_amsterdam(0, 45), end=_amsterdam(0, 55), summary="Summer", uid="s"
        ),
    ]

    response = await _find(
        hass, start_date_time="2026-10-25T00:00:00+02:00", duration={"hours": 6}
    )

    assert _summaries(response) == ["Summer", "Winter"]


async def test_a_year_at_most(hass: HomeAssistant) -> None:
    """Test a window of a year is looked in, and one longer is refused."""
    await _setup(hass)

    await _find(hass, duration={"days": 366})

    with pytest.raises(ServiceValidationError) as raised:
        await _find(hass, duration={"days": 367})
    assert raised.value.translation_key == "calendar_range_too_long"
    assert raised.value.translation_placeholders == {"days": "366"}


async def test_an_end_before_the_start_is_refused(hass: HomeAssistant) -> None:
    """Test a window that ends before it starts is refused, not empty."""
    await _setup(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _find(hass, end_date_time=at(-2).isoformat())
    assert raised.value.translation_key == "calendar_range_backwards"


async def test_the_shape_is_get_events_with_the_uid_added(
    hass: HomeAssistant,
) -> None:
    """Test each event has what `calendar.get_events` gives, made the same way.

    Plus the uid, the recurrence ID, the rule and whether it is all day,
    which `calendar.get_events` leaves out.
    """
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        an_event("Dentist", 2, "a", description="Checkup", location="Main Street"),
        CalendarEvent(
            start=at(48),
            end=at(49),
            summary="Standup",
            uid="s",
            recurrence_id="20261206T090000",
            rrule="FREQ=DAILY",
        ),
    ]
    window = {"duration": {"days": 3}}

    found = (await _find(hass, **window))[AGENDA]["events"]
    listed = (
        await hass.services.async_call(
            "calendar",
            "get_events",
            {"entity_id": AGENDA, **window},
            blocking=True,
            return_response=True,
        )
    )[AGENDA]["events"]

    extras = {"uid", "recurrence_id", "rrule", "all_day"}
    assert [
        {key: value for key, value in event.items() if key not in extras}
        for event in found
    ] == listed
    assert [{key: event[key] for key in extras} for event in found] == [
        {"uid": "a", "recurrence_id": None, "rrule": None, "all_day": False},
        {
            "uid": "s",
            "recurrence_id": "20261206T090000",
            "rrule": "FREQ=DAILY",
            "all_day": False,
        },
    ]


async def test_an_all_day_event_says_so(hass: HomeAssistant) -> None:
    """Test an event of whole days has dates, and says it is all day."""
    agenda = (await _setup(hass))[AGENDA]
    tomorrow = dt_util.now().date() + timedelta(days=1)
    agenda.events = [
        CalendarEvent(
            start=tomorrow,
            end=tomorrow + timedelta(days=1),
            summary="Bin day",
            uid="bins",
        )
    ]

    [event] = (await _find(hass, search="bin"))[AGENDA]["events"]

    assert event["all_day"] is True
    assert event["start"] == tomorrow.isoformat()
    assert event["end"] == (tomorrow + timedelta(days=1)).isoformat()


async def test_a_calendar_without_uids_hands_back_none(hass: HomeAssistant) -> None:
    """Test events of a calendar that gives no uid are found, uid empty.

    There, rather than left out: a template can check it.
    """
    holidays = (await _setup(hass))[READ_ONLY]
    holidays.events = [CalendarEvent(start=at(2), end=at(3), summary="Holiday")]

    [event] = (await _find(hass, READ_ONLY))[READ_ONLY]["events"]

    assert event["uid"] is None
    assert event["recurrence_id"] is None


async def test_a_read_only_calendar_can_be_searched(hass: HomeAssistant) -> None:
    """Test every calendar can be searched, also one that cannot change.

    Finding asks for no feature: reading is what every calendar does.
    """
    calendars = await _setup(hass)
    calendars[AGENDA].events = [an_event("Dentist", 2, "a")]
    calendars[READ_ONLY].events = [an_event("Dentist day", 3, "h")]

    response = await _find(hass, [AGENDA, READ_ONLY], search="dentist")

    assert _summaries(response, AGENDA) == ["Dentist"]
    assert _summaries(response, READ_ONLY) == ["Dentist day"]


@pytest.mark.usefixtures("hass_owner_user")
async def test_a_user_who_is_not_an_admin_may_search(hass: HomeAssistant) -> None:
    """Test a user who is not an admin may search, as they may read events.

    Not an admin action: `calendar.get_events` is not one either. The owner
    is there first, or the user made here would be the owner.
    """
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Dentist", 2, "a")]
    user = await hass.auth.async_create_user("Guest", group_ids=["system-users"])
    assert not user.is_admin

    response = await _find(hass, context=Context(user_id=user.id))

    assert _summaries(response) == ["Dentist"]


async def test_the_uid_found_moves_the_event(hass: HomeAssistant) -> None:
    """Test the bin day found by searching is moved a day by its uid."""
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [an_event("Bin day", 2, "bins"), an_event("Bin day", 3, "other")]

    [bin_day, _other] = (await _find(hass, search="bin day"))[AGENDA]["events"]
    await hass.services.async_call(
        "calendar",
        "update_event",
        {
            "entity_id": AGENDA,
            "uid": bin_day["uid"],
            "start_date_time": bin_day["start"],
            "duration": {"minutes": 1},
            "shift": {"days": 1},
        },
        blocking=True,
    )

    assert [(uid, recurrence) for uid, recurrence, _event in agenda.updated] == [
        ("bins", None)
    ]
    moved = next(event for event in agenda.events if event.uid == "bins")
    assert moved.start == at(2) + timedelta(days=1)


async def test_the_uid_found_deletes_one_occurrence(hass: HomeAssistant) -> None:
    """Test an occurrence found by searching is deleted, and the series stays.

    The occurrences last two days, so the window on the second also holds
    the first: the recurrence ID found picks the one.
    """
    agenda = (await _setup(hass))[AGENDA]
    agenda.events = [
        CalendarEvent(
            start=at(hours),
            end=at(hours + 48),
            summary="Holiday cover",
            uid="cover",
            recurrence_id=rid,
        )
        for hours, rid in ((2, "1"), (26, "2"))
    ]

    found = (await _find(hass, search="holiday cover"))[AGENDA]["events"]
    second = found[1]
    await hass.services.async_call(
        "calendar",
        "delete_event",
        {
            "entity_id": AGENDA,
            "uid": second["uid"],
            "recurrence_id": second["recurrence_id"],
            "start_date_time": second["start"],
            "duration": {"minutes": 1},
        },
        blocking=True,
    )

    assert agenda.deleted == [("cover", "2")]
    assert [event.recurrence_id for event in agenda.events] == ["1"]


async def test_an_all_day_uid_found_deletes_the_event(hass: HomeAssistant) -> None:
    """Test the date an all day event hands back works as a start to find it."""
    agenda = (await _setup(hass))[AGENDA]
    day = dt_util.now().date() + timedelta(days=2)
    agenda.events = [
        CalendarEvent(
            start=day, end=day + timedelta(days=1), summary="Holiday", uid="h"
        ),
    ]

    [holiday] = (await _find(hass, search="holiday"))[AGENDA]["events"]
    await hass.services.async_call(
        "calendar",
        "delete_event",
        {
            "entity_id": AGENDA,
            "uid": holiday["uid"],
            "start_date_time": holiday["start"],
            "duration": {"minutes": 1},
        },
        blocking=True,
    )

    assert agenda.deleted == [("h", None)]

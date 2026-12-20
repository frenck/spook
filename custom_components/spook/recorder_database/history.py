"""Spook - Your homie. The history of one entity, and four questions about it.

Was it in a state, for how long, how often did it go into it, and when was
it last in it. The conditions answer from a buffer kept in memory (see
`history_buffer.py`), the action and the AI tool ask the recorder directly.
Both come here for the window, for whether the recorder can know, and for
the answers themselves.

Unknown is not no. When the recorder cannot know, because the entity is not
recorded or the window starts before what it keeps, this raises
`HistoryNotKnownError` instead of answering. Under a `not`, a no would turn
"no data" into a yes.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.recorder import DATA_INSTANCE, get_instance
from homeassistant.util import dt as dt_util

from ..const import DOMAIN
from .questions import (
    RECORDER_ANSWERS_WITHIN,
    RecorderDidNotAnswer,
    async_ask_in_time,
    async_queue_barrier,
    recorder_can_answer,
    recorder_stopped,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from homeassistant.core import HomeAssistant, State

WINDOW_IN_THE_LAST: Final = "in_the_last"
WINDOW_PERIOD: Final = "period"

# How much longer than its days a period can be when the clocks change.
# Mostly an hour, but two at the Troll station in Antarctica: three is safe.
CLOCK_CHANGE: Final = timedelta(hours=3)

# The calendar periods, each with the furthest back it can ever reach: the
# start of the period seen from its last moment, and a clock change.
PERIOD_REACH: Final = {
    "today": timedelta(days=1) + CLOCK_CHANGE,
    "yesterday": timedelta(days=2) + CLOCK_CHANGE,
    "this_week": timedelta(days=7) + CLOCK_CHANGE,
    "last_week": timedelta(days=14) + CLOCK_CHANGE,
    "this_month": timedelta(days=31) + CLOCK_CHANGE,
    "last_month": timedelta(days=62) + CLOCK_CHANGE,
    "this_year": timedelta(days=366) + CLOCK_CHANGE,
}

# How much earlier than asked the recorder is read from. See
# `async_read_changes`.
READ_EARLIER: Final = timedelta(seconds=1)

# States that mean "Home Assistant could not tell", not something the entity
# did. A door that was open, went unavailable for a minute and came back open
# was open all along, and opened once.
NOT_TOLD: Final = frozenset({STATE_UNAVAILABLE, STATE_UNKNOWN})

# Read a moment past the end of a window that runs until now: the recorder
# leaves out a change at exactly the end, and that one is the state now.
READ_LATER: Final = timedelta(seconds=1)

# How many changes at a time are read back, looking for the state before an
# unavailable or unknown one at the start of a window.
LOOK_BACK_PAGE: Final = 20


class HistoryNotKnownError(ServiceValidationError):
    """Raised when the history cannot answer, saying why in its message.

    A validation error, so the action hands it to whoever called it as it
    is. The conditions turn it into a condition error with the same words.
    """


@dataclass(frozen=True, slots=True)
class Change:
    """The entity went into a state at a moment. `None` is removed.

    `before_kept` stands in for the state before an unavailable or unknown
    one that is older than what the recorder keeps. Not a state anything is
    in: what it was is not known, so a question about an ordinary state that
    reaches it cannot be answered. A flag, so no state can be taken for it.
    """

    timestamp: float
    state: str | None
    before_kept: bool = False


@dataclass(frozen=True, slots=True)
class Answers:
    """All four answers about one state in one window."""

    was: bool
    time_spent: timedelta
    how_often: int
    # The last moment it was in the state within the window: the end of the
    # window when it still was then, `None` when it was not in it at all.
    last_time: datetime | None


def window_bounds(window: dict[str, Any], now: datetime) -> tuple[datetime, datetime]:
    """Return where a window starts and ends, in UTC.

    Periods follow the calendar in Home Assistant's time zone. Weeks start
    on Monday: Home Assistant has no setting for the first day of the week,
    only the frontend has, per person.
    """
    if WINDOW_IN_THE_LAST in window:
        return now - window[WINDOW_IN_THE_LAST], now

    local_now = dt_util.as_local(now)
    today = local_now.date()
    period = window[WINDOW_PERIOD]

    def _day(day: Any) -> datetime:
        return dt_util.as_utc(dt_util.start_of_local_day(day))

    this_week = today - timedelta(days=today.weekday())
    this_month = today.replace(day=1)
    last_month = (this_month - timedelta(days=1)).replace(day=1)
    bounds = {
        "today": (_day(today), now),
        "yesterday": (_day(today - timedelta(days=1)), _day(today)),
        "this_week": (_day(this_week), now),
        "last_week": (_day(this_week - timedelta(days=7)), _day(this_week)),
        "this_month": (_day(this_month), now),
        "last_month": (_day(last_month), _day(this_month)),
        "this_year": (_day(today.replace(month=1, day=1)), now),
    }
    return bounds[period]


def window_reach(window: dict[str, Any]) -> timedelta:
    """Return the furthest back a window can ever start, from now."""
    if WINDOW_IN_THE_LAST in window:
        return window[WINDOW_IN_THE_LAST]  # type: ignore[no-any-return]
    return PERIOD_REACH[window[WINDOW_PERIOD]]


def async_check_recorded(hass: HomeAssistant, entity_id: str) -> None:
    """Raise when the recorder does not keep the history of this entity."""
    if DATA_INSTANCE not in hass.data:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_no_recorder"
        )

    entity_filter = get_instance(hass).entity_filter
    if entity_filter is not None and not entity_filter(entity_id):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="history_entity_excluded",
            translation_placeholders={"entity_id": entity_id},
        )


def async_recorder_known_from(hass: HomeAssistant, now: datetime) -> datetime:
    """Return from when on the recorder can know anything at all.

    Not before what it keeps (`keep_days`), not before its oldest row, and
    not before it first started. A purge leaves rows a little older than
    `keep_days` until the next night; those are not counted on.
    """
    instance = get_instance(hass)
    known_from = now - timedelta(days=instance.keep_days)
    # The recorder keeps the start of its runs without a time zone, in UTC.
    first_start = instance.recorder_runs_manager.first.start
    if first_start.tzinfo is None:
        first_start = first_start.replace(tzinfo=UTC)
    known_from = max(known_from, first_start)

    oldest_ts = instance.states_manager.oldest_ts
    if oldest_ts is None:
        # Nothing recorded yet, so nothing is known before now.
        return now
    return max(known_from, datetime.fromtimestamp(oldest_ts, tz=UTC))


def check_known(
    start: datetime, known_from: datetime, *, keep_days: int, now: datetime
) -> None:
    """Raise when a window starts before what is known."""
    if start >= known_from:
        return

    # The plainest reason first: asked further back than kept on purpose.
    if start < now - timedelta(days=keep_days):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="history_before_keep_days",
            translation_placeholders={"days": str(keep_days)},
        )
    raise HistoryNotKnownError(
        translation_domain=DOMAIN,
        translation_key="history_before_recorded",
        translation_placeholders={
            "known_from": dt_util.as_local(known_from).strftime("%Y-%m-%d %H:%M")
        },
    )


def changes_from_states(states: Iterable[State | None]) -> list[Change]:
    """Return the changes of state in states, oldest first, without repeats.

    `None` is an entity that was removed, as the recorder queues it.
    Attribute changes are dropped, only the state counts.
    """
    states = list(states)
    changes: list[Change] = []
    for index, state in enumerate(states):
        if state is not None:
            changes.append(Change(state.last_changed_timestamp, state.state))
            continue

        # A removal still in the queue carries no time of its own. It was
        # before the state that came after it, and before now.
        removed = dt_util.utcnow().timestamp()
        following = next((later for later in states[index + 1 :] if later), None)
        if following is not None:
            removed = min(removed, following.last_changed_timestamp)
        changes.append(Change(removed, None))
    return without_repeats(changes)


def without_repeats(changes: Iterable[Change]) -> list[Change]:
    """Return the changes without one that repeats the state before it."""
    kept: list[Change] = []
    for change in changes:
        if (
            kept
            and kept[-1].state == change.state
            and kept[-1].before_kept == change.before_kept
        ):
            continue
        kept.append(change)
    return kept


def _is_asked(change: Change, state: str) -> bool:
    """Return whether a change starts a stretch the question is about.

    History not kept is, for an ordinary state: it may have been that. Not
    when unavailable or unknown itself is asked: those are known.
    """
    if change.before_kept:
        return state not in NOT_TOLD
    return change.state == state


# pylint: disable-next=too-many-arguments,too-many-locals
def answer(  # noqa: PLR0913
    changes: Sequence[Change],
    state: str,
    start: datetime,
    end: datetime,
    *,
    until_now: bool = True,
    ending_at_start: bool = False,
) -> Answers:
    """Answer the four questions about a state in a window.

    `changes` hold the state the entity was in at the start of the window
    as well, as the last change before it. Before the first change, the
    entity did not exist.

    Unless `unavailable` or `unknown` is what is asked, those are left out:
    they do not end or start a stretch, the state before them carries on.

    A window that ends now includes its end: that is the state the entity is
    in. A completed period, like yesterday, does not: a change exactly at its
    end belongs to the next one (`until_now=False`).

    A stretch that ended exactly at the start is not in the window, unless
    `ending_at_start`: last time needs it to tell "exactly that long ago" from
    "more than that long ago".

    Raises `HistoryNotKnownError` when an ordinary state is asked and the
    window reaches into what is not known: unavailable or unknown since
    before the oldest history the recorder keeps.
    """
    if state not in NOT_TOLD:
        changes = without_repeats(
            change for change in changes if change.state not in NOT_TOLD
        )

    start_ts = start.timestamp()
    end_ts = end.timestamp()

    was = False
    time_spent = 0.0
    how_often = 0
    last_time: float | None = None

    for index, change in enumerate(changes):
        if not _is_asked(change, state):
            continue

        stretch_start = change.timestamp
        stretch_end = (
            changes[index + 1].timestamp if index + 1 < len(changes) else end_ts
        )

        # Not within the window at all.
        if stretch_start > end_ts or stretch_end < start_ts:
            continue
        # Went in exactly when a completed period ended: that is the next one.
        if not until_now and stretch_start == end_ts:
            continue
        # Ended exactly when the window starts: that moment is the next state.
        if stretch_start < start_ts == stretch_end and not ending_at_start:
            continue
        # What it was in, from before what the recorder keeps, is not known.
        if change.before_kept:
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="history_state_before_kept"
            )

        was = True
        time_spent += max(0.0, min(stretch_end, end_ts) - max(stretch_start, start_ts))
        last_time = min(stretch_end, end_ts)

        # Already in the state before the window started: that is not going
        # in. Going in at its very first moment is.
        if stretch_start >= start_ts:
            how_often += 1

    return Answers(
        was=was,
        time_spent=timedelta(seconds=time_spent),
        how_often=how_often,
        last_time=None
        if last_time is None
        else datetime.fromtimestamp(last_time, tz=UTC),
    )


async def async_read_changes(
    hass: HomeAssistant,
    entity_id: str,
    start: datetime,
    end: datetime | None = None,
) -> list[Change]:
    """Read the changes of an entity from the recorder, with the one at start.

    Raises `HistoryNotKnownError` when the recorder did not answer in time.
    The rows still queued, not written yet, are not in it: flush first when
    that matters, or add `async_get_queued_states`.
    """
    # Late, the recorder's history module pulls in SQLAlchemy.
    # pylint: disable=import-outside-toplevel
    from sqlalchemy.exc import SQLAlchemyError  # noqa: PLC0415

    from homeassistant.components.recorder import (  # noqa: PLC0415
        history as recorder_history,
    )

    if not recorder_can_answer(hass):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        )
    # Switched off, the recorder drops what happens: no record is not a no.
    if not get_instance(hass).enabled:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recording_off"
        )

    try:
        rows = await async_ask_in_time(
            hass,
            partial(
                recorder_history.state_changes_during_period,
                hass,
                # A change at exactly the start is neither the state at the
                # start nor a change after it to the recorder: it would be
                # lost. Asked from a moment earlier, it is in.
                start - READ_EARLIER,
                end,
                entity_id,
                no_attributes=True,
                include_start_time_state=True,
            ),
        )
    except (RecorderDidNotAnswer, SQLAlchemyError) as err:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        ) from err

    changes = changes_from_states(rows.get(entity_id.lower(), []))

    # Unavailable or unknown at the start says nothing about the state that
    # carries through it. That one is read back too, as far as kept.
    if changes and changes[0].state in NOT_TOLD:
        try:
            before = await _async_read_ordinary_before(
                hass, entity_id, start - READ_EARLIER
            )
        except (RecorderDidNotAnswer, SQLAlchemyError) as err:
            raise HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="history_recorder_busy"
            ) from err
        if before is None:
            # Nothing ordinary as far back as kept: what it was in is not
            # known, which is not the same as not in the state.
            before = Change(
                changes[0].timestamp - READ_EARLIER.total_seconds(),
                None,
                before_kept=True,
            )
        changes = [before, *changes]

    return changes


async def _async_read_ordinary_before(
    hass: HomeAssistant, entity_id: str, before: datetime
) -> Change | None:
    """Return the last state before a moment that is not unavailable or unknown.

    Read back a page at a time, newest first, never further back than the
    recorder keeps. `None` when there is none in that time.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.recorder import (  # noqa: PLC0415
        history as recorder_history,
    )

    not_before = dt_util.utcnow() - timedelta(days=get_instance(hass).keep_days)
    end = before
    while end > not_before:
        rows = await async_ask_in_time(
            hass,
            partial(
                recorder_history.state_changes_during_period,
                hass,
                not_before,
                end,
                entity_id,
                no_attributes=True,
                descending=True,
                limit=LOOK_BACK_PAGE,
                include_start_time_state=False,
            ),
        )
        # Newest first, whatever order the recorder hands them in.
        states = sorted(
            rows.get(entity_id.lower(), []),
            key=lambda state: state.last_updated_timestamp,
            reverse=True,
        )
        for state in states:
            if state.state not in NOT_TOLD:
                return Change(state.last_changed_timestamp, state.state)
        if len(states) < LOOK_BACK_PAGE:
            return None
        end = datetime.fromtimestamp(states[-1].last_updated_timestamp, tz=UTC)
    return None


async def async_flush(hass: HomeAssistant) -> None:
    """Wait until what the recorder has queued is in the database.

    Through a barrier, not the recorder's own commit future: that one says
    nothing is pending while the recorder still writes the change it just
    took off its queue. Not forever: a recorder that does not commit in time
    is busy. The barrier is its own, so it is not cancelled when the wait
    gives up.
    """
    # A recorder that stopped writes nothing more, and works no barrier.
    if recorder_stopped(hass):
        return

    commit = async_queue_barrier(hass)
    try:
        async with asyncio.timeout(RECORDER_ANSWERS_WITHIN):
            await asyncio.shield(commit)
    except TimeoutError as err:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        ) from err


async def async_answers_from_recorder(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    state: str,
    window: dict[str, Any],
) -> tuple[dict[str, Answers | HistoryNotKnownError], datetime, datetime]:
    """Answer the four questions straight from the recorder, for each entity.

    One window for all of them. Returns, by entity, the answers or why they
    are not known, and the window they are about. Raises
    `HistoryNotKnownError` when nothing can be known at all.
    """
    if DATA_INSTANCE not in hass.data:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_no_recorder"
        )
    if not recorder_can_answer(hass):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        )

    # One the recorder does not keep is not known, whatever the window.
    answers: dict[str, Answers | HistoryNotKnownError] = {}
    to_read: list[str] = []
    for entity_id in sorted(entity_ids):
        try:
            async_check_recorded(hass, entity_id)
        except HistoryNotKnownError as err:
            answers[entity_id] = err
        else:
            to_read.append(entity_id)

    # What happened a moment ago may still be in the recorder's queue. And
    # until the first of it is written, the recorder does not know where its
    # history starts: it would refuse every window.
    await async_flush(hass)

    now = dt_util.utcnow()
    start, end = window_bounds(window, now)
    if to_read:
        check_known(
            start,
            async_recorder_known_from(hass, now),
            keep_days=get_instance(hass).keep_days,
            now=now,
        )

    until_now = end >= now
    for entity_id in to_read:
        try:
            # The recorder leaves out a change at exactly the end. For a
            # window that runs until now that one is the state now, so a
            # moment more is read and `answer` cuts it off at the end. A
            # completed period leaves it out.
            changes = await async_read_changes(
                hass, entity_id, start, end + READ_LATER if until_now else end
            )
            answers[entity_id] = answer(changes, state, start, end, until_now=until_now)
        except HistoryNotKnownError as err:
            answers[entity_id] = err
    return answers, start, end


async def async_answer_from_recorder(
    hass: HomeAssistant,
    entity_id: str,
    state: str,
    window: dict[str, Any],
) -> tuple[Answers, datetime, datetime]:
    """Answer the four questions straight from the recorder, for one entity.

    Returns the answers and the window they are about. Raises
    `HistoryNotKnownError` when they cannot be known.
    """
    answers, start, end = await async_answers_from_recorder(
        hass, [entity_id], state, window
    )
    if isinstance(result := answers[entity_id], HistoryNotKnownError):
        raise result
    return result, start, end

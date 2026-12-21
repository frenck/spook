"""Tests for the history of one entity, and the four questions about it.

The answers are worked out on changes made up here, so every edge of a
window is pinned on its own. The reading is done on a real recorder with
states written at moments the test picks, and the ways it cannot know are
each asked for.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo


from homeassistant.core import State
from homeassistant.util import dt as dt_util

from custom_components.spook.recorder_database.history import (
    Change,
    HistoryNotKnownError,
    answer,
    async_answer_from_recorder,
    changes_from_states,
    check_known,
    window_bounds,
    window_reach,
)
from freezegun import freeze_time
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

START = datetime(2026, 12, 14, 8, 0, tzinfo=UTC)
DOOR = "binary_sensor.front_door"
TWICE = 2


def _midnight(day: date, zone: ZoneInfo) -> datetime:
    """Return midnight of a day in a time zone."""
    return datetime.combine(day, time(), tzinfo=zone)


def _at(minutes: float) -> float:
    """Return the moment a number of minutes after START, as a timestamp."""
    return (START + timedelta(minutes=minutes)).timestamp()


def _changes(*changes: tuple[float, str | None]) -> list[Change]:
    """Return changes at minutes after START."""
    return [Change(_at(minutes), state) for minutes, state in changes]


def _window(start: float, end: float) -> tuple[datetime, datetime]:
    """Return a window from and to minutes after START."""
    return START + timedelta(minutes=start), START + timedelta(minutes=end)


class TestAnswer:
    """The four answers, worked out on changes."""

    def test_door_open_since_before_the_window(self) -> None:
        """Test a door open since before the window was open, but never opened."""
        changes = _changes((-60, "on"), (10, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.time_spent == timedelta(minutes=10)
        assert answers.how_often == 0
        assert answers.last_time == START + timedelta(minutes=10)

    def test_stretches_inside_the_window_add_up(self) -> None:
        """Test each stretch counts, and going into the state is counted."""
        changes = _changes(
            (-60, "off"), (5, "on"), (10, "off"), (20, "on"), (35, "off")
        )

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.time_spent == timedelta(minutes=20)
        assert answers.how_often == TWICE
        assert answers.last_time == START + timedelta(minutes=35)

    def test_still_in_the_state_counts_up_to_the_end(self) -> None:
        """Test a stretch still going counts up to the end, and is the last time."""
        changes = _changes((-60, "off"), (50, "on"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.time_spent == timedelta(minutes=10)
        assert answers.how_often == 1
        assert answers.last_time == START + timedelta(minutes=60)

    def test_never_in_the_state(self) -> None:
        """Test nothing found answers no, zero and None."""
        changes = _changes((-60, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert not answers.was
        assert answers.time_spent == timedelta()
        assert answers.how_often == 0
        assert answers.last_time is None

    def test_ended_exactly_at_the_start(self) -> None:
        """Test a stretch ending at the first moment of the window is not in it."""
        changes = _changes((-60, "on"), (0, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert not answers.was
        assert answers.time_spent == timedelta()

    def test_after_the_window_does_not_count(self) -> None:
        """Test a window in the past leaves out what came after it."""
        changes = _changes((-60, "off"), (30, "on"), (90, "off"), (100, "on"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.time_spent == timedelta(minutes=30)
        assert answers.how_often == 1
        assert answers.last_time == START + timedelta(minutes=60)

    def test_before_the_entity_existed(self) -> None:
        """Test nothing is assumed before the first change."""
        changes = _changes((30, "on"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.time_spent == timedelta(minutes=30)
        assert answers.how_often == 1

    def test_unavailable_does_not_break_a_stretch(self) -> None:
        """Test unavailable and unknown leave the state before them standing."""
        changes = _changes(
            (-60, "off"),
            (10, "on"),
            (20, "unavailable"),
            (25, "on"),
            (30, "unknown"),
            (40, "off"),
        )

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.time_spent == timedelta(minutes=30)
        assert answers.how_often == 1

    def test_unavailable_can_be_asked_for(self) -> None:
        """Test unavailable is a state of its own when it is what is asked."""
        changes = _changes((-60, "on"), (20, "unavailable"), (25, "on"))

        answers = answer(changes, "unavailable", *_window(0, 60))

        assert answers.was
        assert answers.time_spent == timedelta(minutes=5)
        assert answers.how_often == 1

    def test_removed_ends_a_stretch(self) -> None:
        """Test an entity that was removed was in no state after."""
        changes = _changes((-60, "on"), (20, None))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.time_spent == timedelta(minutes=20)

    def test_a_moment_in_the_state_was_in_it(self) -> None:
        """Test a stretch of no length still was, and went into the state."""
        changes = _changes((-60, "off"), (20, "on"), (20, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.how_often == 1
        assert answers.time_spent == timedelta()

    def test_going_in_exactly_at_the_start_counts(self) -> None:
        """Test a real change at the first moment of the window is going in."""
        changes = _changes((-60, "off"), (0, "on"), (10, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.how_often == 1
        assert answers.time_spent == timedelta(minutes=10)

    def test_the_state_from_before_the_window_is_not_going_in(self) -> None:
        """Test the state seeded from before the start is not an entry."""
        changes = _changes((-1 / 60, "on"), (10, "off"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.how_often == 0

    def test_a_completed_period_leaves_out_its_end(self) -> None:
        """Test a change exactly at the end of yesterday belongs to today."""
        changes = _changes((-60, "off"), (60, "on"))

        answers = answer(changes, "on", *_window(0, 60), until_now=False)

        assert not answers.was
        assert answers.how_often == 0
        assert answers.last_time is None

    def test_a_window_until_now_keeps_its_end(self) -> None:
        """Test the state the entity is in now counts, even entered just now."""
        changes = _changes((-60, "off"), (60, "on"))

        answers = answer(changes, "on", *_window(0, 60))

        assert answers.was
        assert answers.how_often == 1

    def test_a_stretch_ending_at_the_start_can_be_asked_for(self) -> None:
        """Test last time needs to see a stretch that ended exactly at the start."""
        changes = _changes((-60, "on"), (0, "off"))

        answers = answer(changes, "on", *_window(0, 60), ending_at_start=True)

        assert answers.was
        assert answers.time_spent == timedelta()
        assert answers.last_time == START


def test_a_queued_removal_is_not_after_what_followed_it() -> None:
    """Test a removal is stamped no later than the state that came next."""
    on = State(DOOR, "on", last_changed=START)
    back = State(DOOR, "on", last_changed=START + timedelta(minutes=2))

    with freeze_time(START + timedelta(minutes=3)):
        changes = changes_from_states([on, None, back])

    assert [change.timestamp for change in changes] == [
        _at(0),
        _at(2),
        _at(2),
    ]
    answers = answer(changes, "on", *_window(0, 3))
    assert answers.time_spent == timedelta(minutes=3)


class TestWindow:
    """Where windows start and end."""

    @pytest.fixture(autouse=True)
    def amsterdam(self) -> Any:
        """Have Home Assistant's time zone be Amsterdam."""
        previous = dt_util.get_default_time_zone()
        dt_util.set_default_time_zone(ZoneInfo("Europe/Amsterdam"))
        yield
        dt_util.set_default_time_zone(previous)

    def test_in_the_last(self) -> None:
        """Test in the last ends now."""
        now = datetime(2026, 12, 17, 12, 0, tzinfo=UTC)

        assert window_bounds({"in_the_last": timedelta(hours=3)}, now) == (
            now - timedelta(hours=3),
            now,
        )

    @pytest.mark.parametrize(
        ("period", "start", "end"),
        [
            ("today", date(2026, 12, 17), None),
            ("yesterday", date(2026, 12, 16), date(2026, 12, 17)),
            # The 17th of December 2026 is a Thursday.
            ("this_week", date(2026, 12, 14), None),
            ("last_week", date(2026, 12, 7), date(2026, 12, 14)),
            ("this_month", date(2026, 12, 1), None),
            ("last_month", date(2026, 11, 1), date(2026, 12, 1)),
            ("this_year", date(2026, 1, 1), None),
        ],
    )
    def test_periods_follow_the_local_calendar(
        self, period: str, start: date, end: date | None
    ) -> None:
        """Test each period starts at local midnight, weeks on Monday."""
        # 00:30 in Amsterdam, still the 16th in UTC.
        now = datetime(2026, 12, 16, 23, 30, tzinfo=UTC)
        local = ZoneInfo("Europe/Amsterdam")

        window_start, window_end = window_bounds({"period": period}, now)

        assert window_start == _midnight(start, local)
        assert window_end == (now if end is None else _midnight(end, local))

    def test_yesterday_over_the_clocks_going_back(self) -> None:
        """Test the day the clocks go back is 25 hours long."""
        now = datetime(2026, 10, 26, 12, 0, tzinfo=UTC)

        start, end = window_bounds({"period": "yesterday"}, now)

        assert end - start == timedelta(hours=25)
        assert window_reach({"period": "yesterday"}) >= now - start

    @pytest.mark.parametrize(
        ("period", "now"),
        [
            # The last minute of the day the clocks go back two hours.
            ("today", datetime(2026, 10, 25, 23, 59, tzinfo=UTC)),
            # The last minute of the day after it.
            ("yesterday", datetime(2026, 10, 26, 23, 59, tzinfo=UTC)),
        ],
    )
    def test_reach_over_a_two_hour_clock_change(
        self, period: str, now: datetime
    ) -> None:
        """Test the reach covers a day of 26 hours, like at the Troll station."""
        dt_util.set_default_time_zone(ZoneInfo("Antarctica/Troll"))

        start, _ = window_bounds({"period": period}, now)

        assert window_reach({"period": period}) >= now - start

    def test_reach_of_in_the_last(self) -> None:
        """Test in the last reaches back exactly that far."""
        assert window_reach({"in_the_last": timedelta(days=2)}) == timedelta(days=2)


class TestKnown:
    """Saying why, instead of answering."""

    def test_within_what_is_known(self) -> None:
        """Test a window within what is known passes."""
        check_known(START, START, keep_days=10, now=START + timedelta(days=1))

    def test_before_keep_days(self) -> None:
        """Test a window older than the recorder keeps names the days."""
        now = START + timedelta(days=20)

        with pytest.raises(HistoryNotKnownError) as caught:
            check_known(START, now - timedelta(days=10), keep_days=10, now=now)

        assert caught.value.translation_key == "history_before_keep_days"
        assert caught.value.translation_placeholders == {"days": "10"}

    def test_before_what_was_recorded(self) -> None:
        """Test a window older than the first row says from when on it knows."""
        with pytest.raises(HistoryNotKnownError) as caught:
            check_known(
                START,
                START + timedelta(hours=1),
                keep_days=10,
                now=START + timedelta(days=1),
            )

        assert caught.value.translation_key == "history_before_recorded"


async def test_no_recorder(hass: HomeAssistant) -> None:
    """Test without a recorder nothing is known."""
    with pytest.raises(HistoryNotKnownError) as caught:
        await async_answer_from_recorder(
            hass, DOOR, "on", {"in_the_last": timedelta(minutes=5)}
        )

    assert caught.value.translation_key == "history_no_recorder"


def test_before_what_is_kept_is_not_known() -> None:
    """Test an ordinary state reaching back to before what is kept is unknown.

    Unavailable and unknown themselves still answer: they are known.
    """
    changes = [
        Change(_at(-2), None, before_kept=True),
        *_changes((-1, "unavailable"), (2, "on")),
    ]

    with pytest.raises(HistoryNotKnownError) as caught:
        answer(changes, "on", *_window(0, 3))
    assert caught.value.translation_key == "history_state_before_kept"

    assert answer(changes, "unavailable", *_window(0, 3)).time_spent == timedelta(
        minutes=2
    )
    # Once an ordinary state came, what is after it is known again.
    assert answer(changes, "on", *_window(2, 3)).time_spent == timedelta(minutes=1)


def test_unavailable_from_its_first_moment_answers() -> None:
    """Test unavailable since the entity appeared is known, as unavailable."""
    changes = [
        Change(_at(9.5), None, before_kept=True),
        *_changes((10, "unavailable")),
    ]

    answers = answer(changes, "unavailable", *_window(5, 15))

    assert answers.time_spent == timedelta(minutes=5)
    assert answers.how_often == 1


def test_a_state_named_like_spook_is_a_state() -> None:
    """Test no state an entity can be in is taken for history that is not kept."""
    changes = _changes((0, "spook_before_kept"), (1, "on"))

    assert answer(changes, "on", *_window(0, 3)).time_spent == timedelta(minutes=2)

"""Tests for the numbers of a sensor over a window, and the window before it.

The windows are worked out for moments picked here, in Amsterdam, so each
edge is pinned on its own: the 5 minutes of the statistics, the calendar,
the clocks changing and leap years. What a read of the recorder brings back
is made up here too, so each way it cannot be known is asked for. The
reading itself is tested on a real recorder in `test_value_history_recorder.py`.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from homeassistant.util import dt as dt_util

from custom_components.spook.recorder_database.history import HistoryNotKnownError
from custom_components.spook.recorder_database.value_history import (
    EntityValues,
    StatisticsRead,
    Windows,
    WindowValues,
    async_values_from_recorder,
    floor_to,
    statistic_of,
    value_windows,
    values_from_read,
    values_response,
)
import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

AMSTERDAM = ZoneInfo("Europe/Amsterdam")
KEEP_DAYS = 10
TEMPERATURE = "sensor.outdoor_temperature"

# A Wednesday, 12:03:20 in Amsterdam.
NOW = datetime(2026, 6, 17, 10, 3, 20, tzinfo=UTC)
# The last whole 5 minutes before it.
LAST_BLOCK = datetime(2026, 6, 17, 10, 0, tzinfo=UTC)


def _local(day: date, at: time = time()) -> datetime:
    """Return a time on the clock in Amsterdam, in UTC."""
    return datetime.combine(day, at, tzinfo=AMSTERDAM).astimezone(UTC)


def _windows(
    window: dict[str, Any],
    compared_to: str | None = None,
    now: datetime = NOW,
    keep_days: int = KEEP_DAYS,
) -> Windows:
    """Return the windows for a moment, the recorder keeping ten days."""
    return value_windows(window, compared_to, now, keep_days=keep_days)


@pytest.fixture(autouse=True)
def amsterdam() -> Iterator[None]:
    """Have Home Assistant's time zone be Amsterdam."""
    previous = dt_util.get_default_time_zone()
    dt_util.set_default_time_zone(AMSTERDAM)
    yield
    dt_util.set_default_time_zone(previous)


class TestWindow:
    """Where the window starts and ends, as statistics see it."""

    def test_in_the_last_ends_at_the_last_whole_5_minutes(self) -> None:
        """Test the 5 minutes still running are not in it: they are not worked out."""
        windows = _windows({"in_the_last": timedelta(hours=1)})

        assert windows == Windows(LAST_BLOCK - timedelta(hours=1), LAST_BLOCK)

    def test_a_short_in_the_last_takes_the_whole_5_minutes(self) -> None:
        """Test a window shorter than 5 minutes is not empty."""
        windows = _windows({"in_the_last": timedelta(minutes=2)})

        assert windows == Windows(LAST_BLOCK - timedelta(minutes=5), LAST_BLOCK)

    def test_a_start_between_5_minutes_is_rounded_down(self) -> None:
        """Test the start goes back to the 5 minutes it falls in."""
        windows = _windows({"in_the_last": timedelta(minutes=7)})

        assert windows == Windows(LAST_BLOCK - timedelta(minutes=10), LAST_BLOCK)

    @pytest.mark.parametrize(
        ("period", "start", "end"),
        [
            ("today", date(2026, 6, 17), None),
            ("yesterday", date(2026, 6, 16), date(2026, 6, 17)),
            ("this_week", date(2026, 6, 15), None),
            ("last_week", date(2026, 6, 8), date(2026, 6, 15)),
            ("this_month", date(2026, 6, 1), None),
            ("last_month", date(2026, 5, 1), date(2026, 6, 1)),
            ("this_year", date(2026, 1, 1), None),
        ],
    )
    def test_periods_follow_the_local_calendar(
        self, period: str, start: date, end: date | None
    ) -> None:
        """Test a period starts at local midnight; one still running ends now."""
        windows = _windows({"period": period})

        # Older than the recorder keeps its 5 minutes, in whole hours: local
        # midnight in Amsterdam is a whole hour.
        assert windows.start == _local(start)
        assert windows.end == (LAST_BLOCK if end is None else _local(end))
        assert windows.earlier is None

    def test_today_on_the_day_the_clocks_go_forward(self) -> None:
        """Test today starts at midnight, an hour less before it in UTC."""
        now = datetime(2026, 3, 29, 10, 3, tzinfo=UTC)

        windows = _windows({"period": "today"}, now=now)

        assert windows.start == datetime(2026, 3, 28, 23, 0, tzinfo=UTC)
        assert windows.end == datetime(2026, 3, 29, 10, 0, tzinfo=UTC)

    def test_older_than_kept_is_in_whole_hours(self) -> None:
        """Test a start the 5 minute statistics no longer reach goes to its hour."""
        windows = _windows({"in_the_last": timedelta(days=30, minutes=15)})

        assert windows.start == datetime(2026, 5, 18, 9, 0, tzinfo=UTC)
        assert windows.end == LAST_BLOCK

    def test_a_half_hour_time_zone_older_than_kept(self) -> None:
        """Test midnight in India, half past in UTC, goes to the hour when old."""
        dt_util.set_default_time_zone(ZoneInfo("Asia/Kolkata"))

        windows = _windows({"period": "last_month"})

        # Midnight of the first of May in India is 18:30 UTC on the 30th of
        # April; the first of June is 18:30 on the 31st of May.
        assert windows.start == datetime(2026, 4, 30, 18, 0, tzinfo=UTC)
        assert windows.end == datetime(2026, 5, 31, 18, 0, tzinfo=UTC)

    def test_a_half_hour_time_zone_compares_with_the_month_before(self) -> None:
        """Test the month before last month is April, not March, in India.

        Rounded to the hour, the first of May in India falls on the 30th of
        April, and the month before that one would be March.
        """
        dt_util.set_default_time_zone(ZoneInfo("Asia/Kolkata"))

        windows = _windows({"period": "last_month"}, "period_before")

        # The first of April in India is 18:30 UTC on the 31st of March, the
        # first of May is 18:30 on the 30th of April. Both are old, so whole
        # hours.
        assert windows.earlier == (
            datetime(2026, 3, 31, 18, 0, tzinfo=UTC),
            datetime(2026, 4, 30, 18, 0, tzinfo=UTC),
        )

    def test_within_kept_a_half_hour_time_zone_keeps_its_half_hour(self) -> None:
        """Test within what is kept, midnight in India stays at half past."""
        dt_util.set_default_time_zone(ZoneInfo("Asia/Kolkata"))

        windows = _windows({"period": "today"})

        assert windows.start == datetime(2026, 6, 16, 18, 30, tzinfo=UTC)


class TestRightAfterMidnight:
    """A calendar period goes by the clock, the end by what is worked out.

    At 00:00:03 the recorder has the statistics until 23:55: it works out
    the last 5 minutes of the day a few seconds after they end.
    """

    COMPILED_UNTIL = _local(date(2026, 6, 17), time(23, 55))

    def _windows(self, window: dict[str, Any], day: date) -> Windows:
        """Return the windows at 00:00:03 on a day."""
        return value_windows(
            window,
            None,
            _local(day, time(0, 0, 3)),
            keep_days=KEEP_DAYS,
            compiled_until=min(self.COMPILED_UNTIL, _local(day) - timedelta(minutes=5)),
        )

    @pytest.mark.parametrize(
        ("period", "day"),
        [
            ("today", date(2026, 6, 18)),
            # A Monday.
            ("this_week", date(2026, 6, 22)),
            ("this_month", date(2026, 7, 1)),
            ("this_year", date(2027, 1, 1)),
        ],
    )
    def test_a_new_period_is_not_known_yet(self, period: str, day: date) -> None:
        """Test the new period is the one asked about, with nothing of it in."""
        windows = self._windows({"period": period}, day)

        assert windows.start == _local(day)
        assert windows.empty

    def test_yesterday_is_the_day_that_just_ended(self) -> None:
        """Test yesterday is not the day before it, and ends where it is known."""
        windows = self._windows({"period": "yesterday"}, date(2026, 6, 18))

        assert windows == Windows(_local(date(2026, 6, 17)), self.COMPILED_UNTIL)
        assert not windows.empty

    def test_in_the_last_slides_back_with_the_statistics(self) -> None:
        """Test a rolling window still ends where the statistics do."""
        windows = self._windows({"in_the_last": timedelta(hours=1)}, date(2026, 6, 18))

        assert windows == Windows(
            self.COMPILED_UNTIL - timedelta(hours=1), self.COMPILED_UNTIL
        )


def test_floor_to() -> None:
    """Test rounding down goes by UTC, not by the clock."""
    moment = datetime(2026, 6, 17, 10, 7, 59, tzinfo=UTC)

    assert floor_to(moment, timedelta(minutes=5)) == datetime(
        2026, 6, 17, 10, 5, tzinfo=UTC
    )
    assert floor_to(moment, timedelta(hours=1)) == datetime(
        2026, 6, 17, 10, 0, tzinfo=UTC
    )


class TestComparedTo:
    """The earlier window a window is compared with."""

    def test_a_day_earlier(self) -> None:
        """Test a day earlier is the same time on the clock."""
        windows = _windows({"in_the_last": timedelta(hours=3)}, "day_before")

        assert windows.earlier == (
            LAST_BLOCK - timedelta(days=1, hours=3),
            LAST_BLOCK - timedelta(days=1),
        )

    def test_a_day_earlier_over_the_clocks_going_forward(self) -> None:
        """Test yesterday at this time is 23 hours back the day after the change."""
        # 12:00 in Amsterdam, summer time since this night.
        now = datetime(2026, 3, 29, 10, 0, tzinfo=UTC)

        windows = _windows({"in_the_last": timedelta(hours=1)}, "day_before", now)

        # 11:00 to 12:00 on the 28th, still winter time.
        assert windows.earlier == (
            datetime(2026, 3, 28, 10, 0, tzinfo=UTC),
            datetime(2026, 3, 28, 11, 0, tzinfo=UTC),
        )

    def test_a_week_earlier(self) -> None:
        """Test a week earlier for a period still running: this week so far."""
        windows = _windows({"period": "this_week"}, "week_before")

        assert windows.earlier == (
            _local(date(2026, 6, 8)),
            LAST_BLOCK - timedelta(weeks=1),
        )

    def test_a_week_earlier_over_the_clocks_going_back(self) -> None:
        """Test a week earlier is the same clock time, a week and an hour back."""
        # 12:00 in Amsterdam, winter time since the 25th.
        now = datetime(2026, 10, 28, 11, 0, tzinfo=UTC)

        windows = _windows({"in_the_last": timedelta(hours=1)}, "week_before", now)

        assert windows.earlier == (
            datetime(2026, 10, 21, 9, 0, tzinfo=UTC),
            datetime(2026, 10, 21, 10, 0, tzinfo=UTC),
        )

    def test_a_year_earlier(self) -> None:
        """Test a year earlier for yesterday is the same day of the year before."""
        windows = _windows({"period": "yesterday"}, "year_before")

        assert windows.earlier == (_local(date(2025, 6, 16)), _local(date(2025, 6, 17)))

    def test_a_year_earlier_from_a_leap_day(self) -> None:
        """Test the 29th of February a year earlier is the 28th."""
        now = datetime(2028, 2, 29, 11, 3, tzinfo=UTC)

        windows = _windows({"period": "today"}, "year_before", now)

        assert windows.earlier == (
            _local(date(2027, 2, 28)),
            _local(date(2027, 2, 28), time(12, 0)),
        )

    def test_right_before_in_the_last(self) -> None:
        """Test right before In the last is the stretch as long right before it."""
        windows = _windows({"in_the_last": timedelta(hours=2)}, "period_before")

        assert windows.earlier == (
            LAST_BLOCK - timedelta(hours=4),
            LAST_BLOCK - timedelta(hours=2),
        )

    @pytest.mark.parametrize(
        ("in_the_last", "start"),
        [
            # 09:58 to 10:00 rounds to 09:55, so the one before is 09:50.
            (timedelta(minutes=2), datetime(2026, 6, 17, 9, 55, tzinfo=UTC)),
            # 09:53 to 10:00 rounds to 09:50: 10 minutes, and 10 before it.
            (timedelta(minutes=7), datetime(2026, 6, 17, 9, 50, tzinfo=UTC)),
        ],
    )
    def test_right_before_in_the_last_lines_up_after_rounding(
        self, in_the_last: timedelta, start: datetime
    ) -> None:
        """Test right before a window of odd minutes is next to it, just as long."""
        windows = _windows({"in_the_last": in_the_last}, "period_before")

        assert (windows.start, windows.end) == (start, LAST_BLOCK)
        assert windows.earlier == (start - (LAST_BLOCK - start), start)

    def test_right_before_today_is_yesterday_until_this_time(self) -> None:
        """Test today so far is compared with the same part of yesterday."""
        windows = _windows({"period": "today"}, "period_before")

        assert windows.earlier == (
            _local(date(2026, 6, 16)),
            _local(date(2026, 6, 16), time(12, 0)),
        )

    def test_right_before_today_after_the_clocks_went_forward(self) -> None:
        """Test the same part of a 23 hour day is the same time on the clock."""
        # 12:00 in Amsterdam, the day after the clocks went forward.
        now = datetime(2026, 3, 30, 10, 0, tzinfo=UTC)

        windows = _windows({"period": "today"}, "period_before", now)

        # Midnight to noon on the 29th is 11 hours: an hour was skipped.
        assert windows.earlier == (
            datetime(2026, 3, 28, 23, 0, tzinfo=UTC),
            datetime(2026, 3, 29, 10, 0, tzinfo=UTC),
        )

    @pytest.mark.parametrize(
        ("period", "start", "end"),
        [
            ("yesterday", date(2026, 6, 15), date(2026, 6, 16)),
            ("last_week", date(2026, 6, 1), date(2026, 6, 8)),
            ("last_month", date(2026, 4, 1), date(2026, 5, 1)),
        ],
    )
    def test_right_before_a_completed_period(
        self, period: str, start: date, end: date
    ) -> None:
        """Test right before a completed period is the whole one before it."""
        windows = _windows({"period": period}, "period_before")

        assert windows.earlier == (_local(start), _local(end))

    def test_right_before_this_week(self) -> None:
        """Test this week so far is compared with the same part of last week."""
        windows = _windows({"period": "this_week"}, "period_before")

        assert windows.earlier == (
            _local(date(2026, 6, 8)),
            _local(date(2026, 6, 10), time(12, 0)),
        )

    def test_right_before_this_month_takes_a_shorter_month_whole(self) -> None:
        """Test the 31st of March so far, against all of February."""
        now = datetime(2026, 3, 31, 10, 3, tzinfo=UTC)

        windows = _windows({"period": "this_month"}, "period_before", now)

        assert windows.earlier == (_local(date(2026, 2, 1)), _local(date(2026, 3, 1)))

    def test_right_before_this_year_in_a_leap_year(self) -> None:
        """Test this year so far against the same days on the clock of the last."""
        now = datetime(2028, 3, 1, 11, 0, tzinfo=UTC)

        windows = _windows({"period": "this_year"}, "period_before", now)

        # 2028 has a 29th of February: 60 days and 12 hours since New Year
        # land on the 2nd of March in 2027.
        assert windows.earlier == (
            _local(date(2027, 1, 1)),
            _local(date(2027, 3, 2), time(12, 0)),
        )


def _read(**changes: Any) -> StatisticsRead:
    """Return a read of a temperature with a day of statistics."""
    read = {
        "found": True,
        "has_mean": True,
        "unit": "°C",
        "known_from": NOW - timedelta(days=3),
        "compiled_until": LAST_BLOCK,
        "answers": ({"max": 25.0, "mean": 20.0, "min": 15.0},),
    }
    return StatisticsRead(**(read | changes))


_TODAY = Windows(_local(date(2026, 6, 17)), LAST_BLOCK)
_TODAY_AND_YESTERDAY = Windows(
    _local(date(2026, 6, 17)),
    LAST_BLOCK,
    (_local(date(2026, 6, 16)), _local(date(2026, 6, 16), time(12, 0))),
)


class TestValuesFromRead:
    """The numbers of a read, or why they are not known."""

    def test_the_numbers(self) -> None:
        """Test a temperature has highest, lowest and average, and no usage."""
        values = values_from_read(TEMPERATURE, _read(), _TODAY)

        assert values.unit == "°C"
        assert values.has == {"highest", "lowest", "average"}
        assert values.now == WindowValues(
            _TODAY.start, _TODAY.end, 25.0, 15.0, 20.0, None
        )
        assert values.earlier is None

    def test_compared(self) -> None:
        """Test the earlier window, and the difference, now minus then."""
        read = _read(
            answers=(
                {"max": 25.0, "mean": 20.0, "min": 15.0},
                {"max": 22.0, "mean": 21.0, "min": 16.0},
            )
        )

        values = values_from_read(TEMPERATURE, read, _TODAY_AND_YESTERDAY)

        assert values.difference("highest") == pytest.approx(3.0)
        assert values.difference("average") == pytest.approx(-1.0)
        assert values.difference("usage") is None

    def test_no_statistics(self) -> None:
        """Test a sensor without statistics says it needs a state class."""
        with pytest.raises(HistoryNotKnownError) as caught:
            values_from_read(TEMPERATURE, StatisticsRead(found=False), _TODAY)

        assert caught.value.translation_key == "value_history_no_statistics"

    def test_statistics_start_after_the_window(self) -> None:
        """Test statistics that start later than the window are not known."""
        read = _read(known_from=_TODAY.start + timedelta(hours=1))

        with pytest.raises(HistoryNotKnownError) as caught:
            values_from_read(TEMPERATURE, read, _TODAY)

        assert caught.value.translation_key == "value_history_before_statistics"

    def test_statistics_start_after_the_earlier_window(self) -> None:
        """Test a comparison needs the earlier window known too."""
        read = _read(
            known_from=_TODAY.start - timedelta(hours=1),
            answers=({"max": 1.0}, {"max": 1.0}),
        )

        with pytest.raises(HistoryNotKnownError) as caught:
            values_from_read(TEMPERATURE, read, _TODAY_AND_YESTERDAY)

        assert caught.value.translation_key == "value_history_before_statistics"

    def test_no_data_in_the_window(self) -> None:
        """Test a window without any statistics is not known, not zero."""
        read = _read(answers=({"max": None, "mean": None, "min": None},))

        with pytest.raises(HistoryNotKnownError) as caught:
            values_from_read(TEMPERATURE, read, _TODAY)

        assert caught.value.translation_key == "value_history_no_data"


def _values(
    now: dict[str, float | None], earlier: dict[str, float | None] | None = None
) -> EntityValues:
    """Return the numbers of a sensor, of today and maybe yesterday."""

    def _window(start: datetime, end: datetime, numbers: dict[str, Any]) -> Any:
        return WindowValues(
            start,
            end,
            numbers.get("highest"),
            numbers.get("lowest"),
            numbers.get("average"),
            numbers.get("usage"),
        )

    has = frozenset(key for key, value in now.items() if value is not None)
    return EntityValues(
        unit="°C",
        has=has or frozenset({"highest", "lowest", "average"}),
        now=_window(_TODAY.start, _TODAY.end, now),
        earlier=None
        if earlier is None
        else _window(*_TODAY_AND_YESTERDAY.earlier, earlier),  # type: ignore[misc]
    )


class TestStatisticOf:
    """The number a condition checks."""

    def test_the_value(self) -> None:
        """Test without a comparison, the value itself."""
        values = _values({"highest": 25.0})

        assert statistic_of(values, "highest", TEMPERATURE) == pytest.approx(25.0)

    def test_the_difference(self) -> None:
        """Test with a comparison, now minus then."""
        values = _values({"highest": 25.0}, {"highest": 27.5})

        assert statistic_of(values, "highest", TEMPERATURE) == pytest.approx(-2.5)

    def test_usage_of_a_temperature(self) -> None:
        """Test usage on a sensor that measures says to use the others."""
        with pytest.raises(HistoryNotKnownError) as caught:
            statistic_of(_values({"highest": 25.0}), "usage", TEMPERATURE)

        assert caught.value.translation_key == "value_history_no_usage"

    def test_highest_of_a_meter(self) -> None:
        """Test highest on a meter says to use usage."""
        with pytest.raises(HistoryNotKnownError) as caught:
            statistic_of(_values({"usage": 4.0}), "highest", "sensor.energy")

        assert caught.value.translation_key == "value_history_no_highest_lowest_average"

    def test_no_number_in_the_earlier_window(self) -> None:
        """Test a comparison without a number then is not known."""
        values = _values(
            {"highest": 25.0, "lowest": 10.0}, {"highest": None, "lowest": 9.0}
        )

        with pytest.raises(HistoryNotKnownError) as caught:
            statistic_of(values, "highest", TEMPERATURE)

        assert caught.value.translation_key == "value_history_no_data"
        assert caught.value.translation_placeholders["start"] == "2026-06-16 00:00"


def test_the_response() -> None:
    """Test the action's answer: the windows, the numbers and the differences."""
    values = _values(
        {"highest": 25.0, "lowest": 15.0, "average": 20.0},
        {"highest": 24.0, "lowest": 15.0, "average": 18.5},
    )

    assert values_response(values) == {
        "unit": "°C",
        "window_start": "2026-06-16T22:00:00+00:00",
        "window_end": "2026-06-17T10:00:00+00:00",
        "highest": 25.0,
        "lowest": 15.0,
        "average": 20.0,
        "usage": None,
        "compared_to": {
            "window_start": "2026-06-15T22:00:00+00:00",
            "window_end": "2026-06-16T10:00:00+00:00",
            "highest": 24.0,
            "lowest": 15.0,
            "average": 18.5,
            "usage": None,
        },
        "difference": {
            "highest": 1.0,
            "lowest": 0.0,
            "average": 1.5,
            "usage": None,
        },
    }


def test_a_response_that_is_not_known() -> None:
    """Test a sensor that cannot be answered gets the reason."""
    error = HistoryNotKnownError("No statistics")

    assert values_response(error) == {"error": "No statistics"}


async def test_no_recorder(hass: HomeAssistant) -> None:
    """Test without a recorder nothing is known."""
    with pytest.raises(HistoryNotKnownError) as caught:
        await async_values_from_recorder(
            hass, [TEMPERATURE], {"in_the_last": timedelta(hours=1)}, None
        )

    assert caught.value.translation_key == "history_no_recorder"

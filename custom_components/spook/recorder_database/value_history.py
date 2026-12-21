"""Spook - Your homie. The numbers of a sensor over a window, and before it.

The highest, the lowest, the average and the usage of a window, from the
recorder's long-term statistics. Those are kept forever, in blocks of 5
minutes (whole hours once older than the recorder keeps its history), so
that is how fine a window gets: its end is the last whole 5 minutes, its
start is rounded down to 5 minutes. A window that is still running ends at
that same moment.

The conditions answer from what is kept in memory (see
`value_history_cache.py`), the action and the AI tool ask the recorder
directly. Both come here for the windows, for reading the statistics and
for whether they can be known at all.

Unknown is not no, like for the History conditions: when the statistics
cannot tell, this raises `HistoryNotKnownError`, saying why.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers.recorder import DATA_INSTANCE, get_instance
from homeassistant.util import dt as dt_util

from ..const import DOMAIN
from .history import (
    WINDOW_IN_THE_LAST,
    WINDOW_PERIOD,
    HistoryNotKnownError,
    async_check_recorded,
    window_bounds,
)
from .questions import RecorderDidNotAnswer, async_ask_in_time, recorder_can_answer

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant

# How fine the short-term statistics are, and the hourly ones.
STATISTICS_STEP: Final = timedelta(minutes=5)
HOURLY_STEP: Final = timedelta(hours=1)

STATISTIC_HIGHEST: Final = "highest"
STATISTIC_LOWEST: Final = "lowest"
STATISTIC_AVERAGE: Final = "average"
STATISTIC_USAGE: Final = "usage"
STATISTICS: Final = (
    STATISTIC_HIGHEST,
    STATISTIC_LOWEST,
    STATISTIC_AVERAGE,
    STATISTIC_USAGE,
)

# Which of the recorder's numbers each one is. A sensor that measures, like
# a temperature, has the first three. One that counts up, like an energy
# meter, has the change of its running total.
RECORDER_TYPES: Final = {
    STATISTIC_HIGHEST: "max",
    STATISTIC_LOWEST: "min",
    STATISTIC_AVERAGE: "mean",
    STATISTIC_USAGE: "change",
}
MEASURED: Final = frozenset({STATISTIC_HIGHEST, STATISTIC_LOWEST, STATISTIC_AVERAGE})

COMPARED_TO_DAY: Final = "day_before"
COMPARED_TO_WEEK: Final = "week_before"
COMPARED_TO_YEAR: Final = "year_before"
COMPARED_TO_PERIOD: Final = "period_before"
COMPARED_TO: Final = (
    COMPARED_TO_DAY,
    COMPARED_TO_WEEK,
    COMPARED_TO_YEAR,
    COMPARED_TO_PERIOD,
)

# The periods that are still going on now: their end is now, not the start
# of the next one.
RUNNING_PERIODS: Final = frozenset({"today", "this_week", "this_month", "this_year"})


@dataclass(frozen=True, slots=True)
class Windows:
    """The window asked about, and the earlier one it is compared with."""

    start: datetime
    end: datetime
    earlier: tuple[datetime, datetime] | None = None

    @property
    def empty(self) -> bool:
        """Return whether nothing of the window is known yet, like today at 00:00."""
        return self.end <= self.start


@dataclass(frozen=True, slots=True)
class WindowValues:
    """The numbers of one window. `None` for what the sensor does not have."""

    start: datetime
    end: datetime
    highest: float | None
    lowest: float | None
    average: float | None
    usage: float | None

    def get(self, statistic: str) -> float | None:
        """Return one of the numbers, by its name."""
        return getattr(self, statistic)  # type: ignore[no-any-return]


@dataclass(frozen=True, slots=True)
class EntityValues:
    """The numbers of one sensor, in its own unit, and of the earlier window."""

    unit: str | None
    # Which of the four the statistics of this sensor have at all.
    has: frozenset[str]
    now: WindowValues
    earlier: WindowValues | None = None

    def difference(self, statistic: str) -> float | None:
        """Return now minus then, for one of the numbers."""
        if self.earlier is None:
            return None
        now, then = self.now.get(statistic), self.earlier.get(statistic)
        if now is None or then is None:
            return None
        return now - then


@dataclass(frozen=True, slots=True)
class StatisticsRead:
    """What one read of the recorder brought back for one sensor.

    Plain data, so the reasons for not knowing are worked out back in the
    event loop, where the errors are made.
    """

    # Whether the sensor has statistics at all, and of which kind.
    found: bool
    has_mean: bool = False
    has_sum: bool = False
    unit: str | None = None
    # Where the statistics of the sensor start, and up to when the recorder
    # has worked them out.
    known_from: datetime | None = None
    compiled_until: datetime | None = None
    # What the recorder answered for each window, in order.
    answers: tuple[dict[str, Any], ...] = ()


def floor_to(moment: datetime, step: timedelta) -> datetime:
    """Round a moment down to a whole step, counted in UTC."""
    moment = dt_util.as_utc(moment)
    seconds = step.total_seconds()
    return datetime.fromtimestamp(
        moment.timestamp() // seconds * seconds,
        tz=UTC,
    )


def value_windows(
    window: dict[str, Any],
    compared_to: str | None,
    now: datetime,
    *,
    keep_days: int,
    compiled_until: datetime | None = None,
) -> Windows:
    """Return the window, and the one it is compared with, as statistics see them.

    The end never lies past the last whole 5 minutes, nor past where the
    recorder has worked out the statistics. In the last slides back with
    that, a calendar period does not: right after midnight, today is still
    today, only nothing of it is known yet (see `Windows.empty`). Both ends
    are rounded down to 5 minutes, or to the hour when older than the
    recorder keeps the 5 minute statistics.
    """
    readable_until = now if compiled_until is None else min(now, compiled_until)
    last_block = floor_to(readable_until, STATISTICS_STEP)

    if WINDOW_IN_THE_LAST in window:
        start, end = last_block - window[WINDOW_IN_THE_LAST], last_block
    else:
        start, end = window_bounds(window, now)
        end = min(end, last_block)

    oldest_block = now - timedelta(days=keep_days)

    def _round(moment: datetime) -> datetime:
        if moment < oldest_block:
            return floor_to(moment, HOURLY_STEP)
        return floor_to(moment, STATISTICS_STEP)

    # A calendar period is compared from its own boundaries. Rounded to the
    # hour first, midnight in a half hour time zone would fall on the day
    # before, and the period before would start a month early.
    calendar_start, calendar_end = start, end

    # In the last is rounded first, so the window right before it lines up
    # with it, and is just as long.
    start, end = _round(start), _round(end)

    earlier = None
    if compared_to is not None:
        if WINDOW_IN_THE_LAST in window:
            earlier = _earlier(window, compared_to, start, end)
        else:
            earlier = _earlier(window, compared_to, calendar_start, calendar_end)

    return Windows(
        start=start,
        end=end,
        earlier=None if earlier is None else (_round(earlier[0]), _round(earlier[1])),
    )


def _earlier(
    window: dict[str, Any], compared_to: str, start: datetime, end: datetime
) -> tuple[datetime, datetime]:
    """Return the earlier window to compare with, before rounding."""
    if compared_to == COMPARED_TO_DAY:
        return _on_the_clock(start, days=1), _on_the_clock(end, days=1)
    if compared_to == COMPARED_TO_WEEK:
        return _on_the_clock(start, days=7), _on_the_clock(end, days=7)
    if compared_to == COMPARED_TO_YEAR:
        return _a_year_earlier(start), _a_year_earlier(end)

    # Right before: the stretch of the same length before In the last.
    if WINDOW_IN_THE_LAST in window:
        return start - (end - start), start
    return _period_before(window[WINDOW_PERIOD], start, end)


def _on_the_clock(moment: datetime, *, days: int) -> datetime:
    """Return the same time on the clock, days earlier.

    On the day the clocks change, a day earlier at this time is 23 or 25
    hours back. That is what people mean by "yesterday at this time".
    """
    local = dt_util.as_local(moment)
    return dt_util.as_utc(_local(local.replace(tzinfo=None) - timedelta(days=days)))


def _a_year_earlier(moment: datetime) -> datetime:
    """Return the same time on the clock a year earlier; February 29 is the 28th."""
    local = dt_util.as_local(moment).replace(tzinfo=None)
    try:
        earlier = local.replace(year=local.year - 1)
    except ValueError:
        earlier = local.replace(year=local.year - 1, day=28)
    return dt_util.as_utc(_local(earlier))


def _period_before(
    period: str, start: datetime, end: datetime
) -> tuple[datetime, datetime]:
    """Return the period of the same kind before this one.

    One that is still running, like today, is compared with the same part
    of the one before: today until 14:00 with yesterday until 14:00. On the
    clock, so a day of 23 hours compares fine. A shorter period before it,
    like February after the 30th of March, is taken whole.
    """
    first_day = dt_util.as_local(start).date()
    first_day_before = _first_day_before(period, first_day)
    start_before = dt_util.start_of_local_day(first_day_before)
    end_before = dt_util.start_of_local_day(first_day)

    if period in RUNNING_PERIODS:
        on_the_clock = dt_util.as_local(end).replace(tzinfo=None) - dt_util.as_local(
            start
        ).replace(tzinfo=None)
        same_part = _local(start_before.replace(tzinfo=None) + on_the_clock)
        end_before = min(end_before, same_part)

    return dt_util.as_utc(start_before), dt_util.as_utc(end_before)


def _first_day_before(period: str, first_day: date) -> date:
    """Return the first day of the period before the one starting on a day."""
    if period in ("today", "yesterday"):
        return first_day - timedelta(days=1)
    if period in ("this_week", "last_week"):
        return first_day - timedelta(days=7)
    if period in ("this_month", "last_month"):
        return (first_day - timedelta(days=1)).replace(day=1)
    return first_day.replace(year=first_day.year - 1)


def _local(wall_clock: datetime) -> datetime:
    """Return a time on the clock in Home Assistant's time zone."""
    return wall_clock.replace(tzinfo=dt_util.get_default_time_zone())


def async_check_can_read(hass: HomeAssistant, entity_id: str) -> None:
    """Raise when the recorder cannot tell anything about this sensor now."""
    async_check_recorded(hass, entity_id)

    if not recorder_can_answer(hass):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        )
    # Switched off, the recorder keeps nothing new: no statistics either.
    if not get_instance(hass).enabled:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recording_off"
        )


def read_statistics(
    hass: HomeAssistant, entity_id: str, windows: Iterable[tuple[datetime, datetime]]
) -> StatisticsRead:
    """Read the statistics of a sensor for each window. Runs in the recorder.

    A handful of indexed queries per window, whatever its length: the
    recorder adds up the hours itself and takes the 5 minutes for the ends.
    """
    # Late, the recorder's statistics pull in SQLAlchemy.
    # pylint: disable=import-outside-toplevel
    from homeassistant.components.recorder.models import (  # noqa: PLC0415
        StatisticMeanType,
    )
    from homeassistant.components.recorder.statistics import (  # noqa: PLC0415
        get_display_unit,
        get_metadata,
        statistic_during_period,
    )

    metadata = get_metadata(hass, statistic_ids={entity_id})
    if entity_id not in metadata:
        return StatisticsRead(found=False)

    metadata_id, meta = metadata[entity_id]
    has_mean = meta.get("mean_type", StatisticMeanType.NONE) != StatisticMeanType.NONE
    has_sum = meta["has_sum"]

    types: set[Any] = set()
    if has_mean:
        types |= {"max", "mean", "min"}
    if has_sum:
        types.add("change")

    answers = tuple(
        statistic_during_period(hass, start, end, entity_id, types, None)
        if types and start < end
        else {}
        for start, end in windows
    )

    return StatisticsRead(
        found=True,
        has_mean=has_mean,
        has_sum=has_sum,
        unit=get_display_unit(
            hass, entity_id, meta["unit_class"], meta["unit_of_measurement"]
        ),
        known_from=_read_known_from(hass, metadata_id),
        compiled_until=read_compiled_until(hass),
        answers=answers,
    )


def _read_known_from(hass: HomeAssistant, metadata_id: int) -> datetime | None:
    """Return from when on a statistic tells anything. Runs in the recorder."""
    # pylint: disable=import-outside-toplevel
    from sqlalchemy import func, select  # noqa: PLC0415

    from homeassistant.components.recorder.db_schema import (  # noqa: PLC0415
        Statistics,
        StatisticsShortTerm,
    )
    from homeassistant.helpers.recorder import session_scope  # noqa: PLC0415

    with session_scope(hass=hass, read_only=True) as session:
        first_hour = session.execute(
            select(func.min(Statistics.start_ts)).where(
                Statistics.metadata_id == metadata_id
            )
        ).scalar()
        first_block = session.execute(
            select(func.min(StatisticsShortTerm.start_ts)).where(
                StatisticsShortTerm.metadata_id == metadata_id
            )
        ).scalar()
    return _known_from(first_hour, first_block)


def read_compiled_until(hass: HomeAssistant) -> datetime | None:
    """Return up to when the recorder has worked out statistics. Runs in it.

    The recorder notes the start of each 5 minutes it worked out; they are
    done 5 minutes later.
    """
    # pylint: disable=import-outside-toplevel
    from sqlalchemy import func, select  # noqa: PLC0415

    from homeassistant.components.recorder.db_schema import (  # noqa: PLC0415
        StatisticsRuns,
    )
    from homeassistant.components.recorder.models import (  # noqa: PLC0415
        process_timestamp,
    )
    from homeassistant.helpers.recorder import session_scope  # noqa: PLC0415

    with session_scope(hass=hass, read_only=True) as session:
        last_run = session.execute(select(func.max(StatisticsRuns.start))).scalar()
    return None if last_run is None else process_timestamp(last_run) + STATISTICS_STEP


def _known_from(first_hour: float | None, first_block: float | None) -> datetime | None:
    """Return from when on the statistics of a sensor tell anything.

    The hourly ones are kept forever, the 5 minute ones as long as the
    recorder keeps its history. A sensor younger than that starts at its
    first 5 minutes: its first hour is stamped with the start of that hour.
    """
    if first_hour is None and first_block is None:
        return None
    if first_hour is None:
        return dt_util.utc_from_timestamp(first_block)  # type: ignore[arg-type]
    if first_block is None or first_block - first_hour >= HOURLY_STEP.total_seconds():
        return dt_util.utc_from_timestamp(first_hour)
    return dt_util.utc_from_timestamp(first_block)


def values_from_read(
    entity_id: str, read: StatisticsRead, windows: Windows
) -> EntityValues:
    """Return the numbers of a read, or raise when they cannot be known."""
    if not read.found:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="value_history_no_statistics",
            translation_placeholders={"entity_id": entity_id},
        )

    has = frozenset(
        (MEASURED if read.has_mean else frozenset())
        | ({STATISTIC_USAGE} if read.has_sum else frozenset())
    )

    asked = [(windows.start, windows.end)]
    if windows.earlier is not None:
        asked.append(windows.earlier)

    # The oldest start counts: a comparison needs both windows.
    oldest_start = min(start for start, _ in asked)
    if read.known_from is None or read.known_from > oldest_start:
        known_from = read.known_from or windows.end
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="value_history_before_statistics",
            translation_placeholders={
                "entity_id": entity_id,
                "known_from": _local_text(known_from),
            },
        )

    found = [
        _window_values(start, end, answer, has)
        for (start, end), answer in zip(asked, read.answers, strict=True)
    ]
    for values in found:
        if all(values.get(statistic) is None for statistic in has):
            raise HistoryNotKnownError(
                translation_domain=DOMAIN,
                translation_key="value_history_no_data",
                translation_placeholders={
                    "entity_id": entity_id,
                    "start": _local_text(values.start),
                    "end": _local_text(values.end),
                },
            )

    return EntityValues(
        unit=read.unit,
        has=has,
        now=found[0],
        earlier=found[1] if len(found) > 1 else None,
    )


def _window_values(
    start: datetime, end: datetime, answer: dict[str, Any], has: frozenset[str]
) -> WindowValues:
    """Return the numbers of one window, leaving out what the sensor does not have."""

    def _number(statistic: str) -> float | None:
        if statistic not in has:
            return None
        value = answer.get(RECORDER_TYPES[statistic])
        return None if value is None else float(value)

    return WindowValues(
        start=start,
        end=end,
        highest=_number(STATISTIC_HIGHEST),
        lowest=_number(STATISTIC_LOWEST),
        average=_number(STATISTIC_AVERAGE),
        usage=_number(STATISTIC_USAGE),
    )


def statistic_of(values: EntityValues, statistic: str, entity_id: str) -> float:
    """Return the number a condition checks: the value, or now minus then.

    Raises when the sensor's statistics do not have it, saying which ones
    to use instead, or when the window had no number for it.
    """
    if statistic == STATISTIC_USAGE and statistic not in values.has:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="value_history_no_usage",
            translation_placeholders={"entity_id": entity_id},
        )
    if statistic not in values.has:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="value_history_no_highest_lowest_average",
            translation_placeholders={"entity_id": entity_id},
        )

    number = (
        values.now.get(statistic)
        if values.earlier is None
        else values.difference(statistic)
    )
    if number is None:
        empty = values.now
        if values.now.get(statistic) is not None and values.earlier is not None:
            empty = values.earlier
        raise HistoryNotKnownError(
            translation_domain=DOMAIN,
            translation_key="value_history_no_data",
            translation_placeholders={
                "entity_id": entity_id,
                "start": _local_text(empty.start),
                "end": _local_text(empty.end),
            },
        )
    return number


def _local_text(moment: datetime) -> str:
    """Return a moment the way the error texts show it, in local time."""
    return dt_util.as_local(moment).strftime("%Y-%m-%d %H:%M")


def values_response(values: EntityValues | HistoryNotKnownError) -> dict[str, Any]:
    """Return the numbers of one sensor for the action and the tool, or why not."""
    if isinstance(values, HistoryNotKnownError):
        return {"error": str(values)}

    response: dict[str, Any] = {
        "unit": values.unit,
        **_window_response(values.now),
    }
    if values.earlier is not None:
        response["compared_to"] = _window_response(values.earlier)
        response["difference"] = {
            statistic: values.difference(statistic) for statistic in STATISTICS
        }
    return response


def _window_response(values: WindowValues) -> dict[str, Any]:
    """Return one window and its numbers."""
    return {
        "window_start": values.start.isoformat(),
        "window_end": values.end.isoformat(),
        **{statistic: values.get(statistic) for statistic in STATISTICS},
    }


async def async_read_values(
    hass: HomeAssistant, entity_id: str, windows: Windows
) -> tuple[StatisticsRead, EntityValues]:
    """Read the statistics of one sensor for the windows.

    Returns what was read as well, for up to when the recorder has worked
    them out. Raises `HistoryNotKnownError` when they cannot be known.
    """
    # pylint: disable-next=import-outside-toplevel
    from sqlalchemy.exc import SQLAlchemyError  # noqa: PLC0415

    async_check_can_read(hass, entity_id)

    asked = [(windows.start, windows.end)]
    if windows.earlier is not None:
        asked.append(windows.earlier)

    try:
        read = await async_ask_in_time(
            hass, partial(read_statistics, hass, entity_id, asked)
        )
    except (RecorderDidNotAnswer, SQLAlchemyError) as err:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        ) from err
    return read, values_from_read(entity_id, read, windows)


async def async_compiled_until(hass: HomeAssistant) -> datetime | None:
    """Return up to when the recorder has worked out the statistics."""
    # pylint: disable-next=import-outside-toplevel
    from sqlalchemy.exc import SQLAlchemyError  # noqa: PLC0415

    try:
        return await async_ask_in_time(hass, partial(read_compiled_until, hass))
    except (RecorderDidNotAnswer, SQLAlchemyError) as err:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        ) from err


async def async_values_from_recorder(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    window: dict[str, Any],
    compared_to: str | None,
) -> dict[str, EntityValues | HistoryNotKnownError]:
    """Read the numbers of each sensor straight from the recorder.

    The window ends where the recorder has worked out the statistics, at
    most the last whole 5 minutes: right after those, that is a moment
    earlier. A calendar period is the one of the clock all the same, and
    not known yet while none of it is worked out. Returns, by sensor, the numbers or why they are not known.
    Raises `HistoryNotKnownError` when nothing can be known at all.
    """
    if DATA_INSTANCE not in hass.data:
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_no_recorder"
        )
    if not recorder_can_answer(hass):
        raise HistoryNotKnownError(
            translation_domain=DOMAIN, translation_key="history_recorder_busy"
        )

    windows = value_windows(
        window,
        compared_to,
        dt_util.utcnow(),
        keep_days=get_instance(hass).keep_days,
        compiled_until=await async_compiled_until(hass),
    )

    values: dict[str, EntityValues | HistoryNotKnownError] = {}
    if windows.empty:
        return {
            entity_id: HistoryNotKnownError(
                translation_domain=DOMAIN, translation_key="value_history_not_yet"
            )
            for entity_id in entity_ids
        }

    for entity_id in sorted(entity_ids):
        try:
            _, values[entity_id] = await async_read_values(hass, entity_id, windows)
        except HistoryNotKnownError as err:
            values[entity_id] = err
    return values

"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
import math
from statistics import median
from typing import TYPE_CHECKING, Any, Final, cast, override

import probatio
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder import DOMAIN
from homeassistant.components.recorder.db_schema import (
    Statistics,
    StatisticsMeta,
    StatisticsShortTerm,
)
from homeassistant.components.recorder.statistics import (
    STATISTIC_UNIT_TO_UNIT_CONVERTER,
    UNIT_CLASS_TO_UNIT_CONVERTER,
    get_display_unit,
    get_last_statistics,
    get_metadata,
    statistics_during_period,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.helpers.recorder import session_scope
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ....dashboards.tools import fingerprint
from ....energy_dashboard.core_format import preferences_of
from ....energy_dashboard.tools import async_preferences, on_dashboard
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    async_queue_barrier,
    recorder_can_answer,
)
from ....recorder_database.statistics_explaining import (
    explain_jumps,
    read_alongside,
    window_of,
)
from ....recorder_database.statistics_fixing import async_queue_adjustment

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.unit_conversion import BaseUnitConverter

#: The adjustment that takes a jump out: its hour gets the typical change.
UNDO_JUMP: Final = "undo_jump"

#: How many days are looked at when none are asked for.
DEFAULT_DAYS: Final = 30

#: How many jumps are listed when no limit is asked for, and at most.
DEFAULT_JUMPS: Final = 10
MAX_JUMPS: Final = 50

#: What the typical change of an hour is worked out from: the same hour of
#: the day, or every hour when there are too few of those.
SAME_HOUR_OF_DAY: Final = "same_hour_of_day"
ALL_HOURS: Final = "all_hours"

#: How many of the same hour of the day it takes to say what is typical for
#: it. A median of one or two is a guess.
_SAME_HOURS_AT_LEAST: Final = 3

_HOUR: Final = timedelta(hours=1)
_FIVE_MINUTES: Final = timedelta(minutes=5)

#: One adjustment at a time. Two confirms of the same preview would both
#: read the hour before either adjustment landed, and adjust it twice.
_ONE_ADJUSTMENT_AT_A_TIME: HassKey[asyncio.Lock] = HassKey(
    "spook_one_statistics_adjustment_at_a_time"
)

#: The statistics an adjustment was asked for, until the recorder has done
#: it. The reads skip the recorder's queue, so until then a preview shows the
#: hour as it was, with the same token, and a second confirm adjusts again.
#: Each holds the barrier that lets go of it, once that passed. Not put away
#: with the tools: it is about the recorder's queue, which a reload of Spook
#: leaves as it is, and the reloaded Spook finds it here.
_STILL_LANDING: HassKey[dict[str, asyncio.Future[None]]] = HassKey(
    "spook_statistics_adjustments_still_landing"
)

#: How long a confirm waits, in all, for the recorder to have done the
#: adjustment. A barrier at a time: the recorder queues an adjustment that
#: did not finish again, behind the barrier that was waited for. One that
#: raised it logs, and gives up on.
ADJUSTMENT_TAKES_AT_MOST: Final = 30

#: How long a statistic is held at most, from the confirm, while the hour
#: does not show the adjustment. The recorder queues an adjustment again
#: for as long as the database stays locked, with no limit of its own. Long
#: enough for a busy MariaDB or MySQL, short enough that a statistic is not
#: kept from the person over an adjustment that failed for good.
HELD_AT_MOST: Final = 600

#: How long to give the recorder between two reads of an hour that does not
#: show the adjustment yet, so Spook does not keep it busy with reads.
_READ_AGAIN_AFTER: Final = 1

#: How every answer ends that is not sure an adjustment landed, once it was
#: asked for.
_READ_IT_AGAIN: Final = (
    "The adjustment may have landed. Before anything else, ask again "
    "without confirm to read the statistic as it is now, and do not confirm "
    "again before that."
)

_NOT_WHAT_WAS_SHOWN: Final = (
    "This is not what the preview with this confirm token showed: the change "
    "in that hour, or the sum, is different now, or the token is of another "
    "preview. Nothing was changed. Ask again without confirm, show the "
    "person that preview, and confirm with its token."
)


def _moment(timestamp: float) -> str:
    """Return a moment the recorder hands over as a timestamp, readable."""
    return dt_util.utc_from_timestamp(timestamp).isoformat()


def _number(value: float | None) -> float | None:
    """Return a number without the noise floating point adds to it."""
    return None if value is None else round(value, 6)


def _statistic(hass: HomeAssistant, statistic_id: str) -> dict[str, Any] | None:
    """Return what a statistic is, and the unit it is shown in. In the recorder."""
    found = get_metadata(hass, statistic_ids={statistic_id})
    if statistic_id not in found:
        return None

    metadata = found[statistic_id][1]
    return {
        "has_sum": metadata["has_sum"],
        "unit_class": metadata["unit_class"],
        "statistic_unit": metadata["unit_of_measurement"],
        # The unit the Statistics page and the energy dashboard show it in,
        # and the one the reads below hand the numbers over in.
        "unit": get_display_unit(
            hass,
            statistic_id,
            metadata["unit_class"],
            metadata["unit_of_measurement"],
        ),
    }


def _hour_of_day(timestamp: float) -> int:
    """Return the hour of the day a moment is in, in the home's time zone."""
    return dt_util.as_local(dt_util.utc_from_timestamp(timestamp)).hour


def _typical(
    rows: list[dict[str, Any]],
) -> Callable[[float], tuple[float, str] | None]:
    """Return what tells the typical change of an hour, and what it is from.

    The median of the same hour of the day: a solar panel makes nothing at
    night, so the median of every hour is about nothing, also for an hour
    at noon. Every hour, when there are too few of the same one. Worked
    out once, so the many hours a long gap covers are each a lookup.

    From rows of one hour each: a row after a gap holds the change of
    every hour it covers, and is no sample of what one hour does.
    """
    every: list[float] = []
    same: dict[int, list[float]] = {}
    for row in rows:
        if row["change"] is None:
            continue
        every.append(row["change"])
        same.setdefault(_hour_of_day(row["start"]), []).append(row["change"])

    by_hour_of_day = {
        hour_of_day: median(changes)
        for hour_of_day, changes in same.items()
        if len(changes) >= _SAME_HOURS_AT_LEAST
    }
    every_hour = median(every) if every else None

    def _typical_at(hour_start: float) -> tuple[float, str] | None:
        if every_hour is None:
            return None
        if (found := by_hour_of_day.get(_hour_of_day(hour_start))) is not None:
            return found, SAME_HOUR_OF_DAY
        return every_hour, ALL_HOURS

    return _typical_at


def _one_hour_each(
    rows: list[dict[str, Any]], covered: dict[float, int]
) -> list[dict[str, Any]]:
    """Return the rows whose change is that of their own hour only."""
    return [row for row in rows if covered.get(row["start"]) == 1]


def _hours_covered(start: float, previous: float | None) -> int:
    """Return how many hours the change of the hour that starts then covers.

    The recorder works out a change from the row before it, also when hours
    are missing in between, like while Home Assistant was off: the change
    is then what the meter did in all of them. One when there is no row
    before it: the very first hour.
    """
    if previous is None:
        return 1
    return max(1, round((start - previous) / _HOUR.total_seconds()))


def _typical_covered(
    typical_at: Callable[[float], float], start: float, covered: int
) -> float:
    """Return the typical change over every hour the change of an hour covers.

    Each hour by its own hour of the day: a solar meter back at 16:00
    after a gap since 10:00 made what its sunny hours make, not seven
    times the nothing of 16:00.
    """
    return sum(
        typical_at(start - hours_back * _HOUR.total_seconds())
        for hours_back in range(covered)
    )


def _counted_from(
    hass: HomeAssistant,
    statistic_id: str,
    rows: list[dict[str, Any]],
    first: datetime,
    table: type[Statistics | StatisticsShortTerm] = Statistics,
) -> tuple[float | None, float | None]:
    """Return where the recorder counts the rows read from. In the recorder.

    The start of the last row before them: it works out the change of the
    first row read from that one, also when rows are missing in between,
    so those are in that change too. And the start of the row read it
    counts from 0, if any: the first with a sum, when there is no row
    before it, like the very first hour or the oldest five minutes the
    purge left, or that row has no sum. Its change is the whole sum.
    """
    with session_scope(hass=hass, read_only=True) as session:
        last = session.execute(
            select(table.start_ts, table.sum)
            .join(StatisticsMeta, table.metadata_id == StatisticsMeta.id)
            .where(StatisticsMeta.statistic_id == statistic_id)
            .where(table.start_ts < first.timestamp())
            .order_by(table.start_ts.desc())
            .limit(1)
        ).first()

    if last is not None and last.sum is not None:
        return last.start_ts, None
    from_zero = next((row["start"] for row in rows if row["sum"] is not None), None)
    return (None if last is None else last.start_ts), from_zero


def _changes(
    hass: HomeAssistant,
    statistic_id: str,
    start: datetime,
    end: datetime,
    period: str,
) -> list[dict[str, Any]]:
    """Return the change and the sum of each period from start to end."""
    rows = statistics_during_period(
        hass, start, end, {statistic_id}, period, None, {"change", "sum"}
    )
    return [
        {"start": row["start"], "change": row.get("change"), "sum": row.get("sum")}
        for row in rows.get(statistic_id, [])
    ]


def _read_jumps(
    hass: HomeAssistant, statistic_id: str, start: datetime, end: datetime
) -> dict[str, Any] | None:
    """Return a statistic with its hourly and five-minute changes. In the recorder."""
    if (statistic := _statistic(hass, statistic_id)) is None:
        return None
    if not statistic["has_sum"]:
        return statistic

    hours = _changes(hass, statistic_id, start, end, "hour")
    hour_before, from_zero = _counted_from(hass, statistic_id, hours, start)

    # The recorder keeps these for days only, so often for part of it.
    five_minutes = _changes(hass, statistic_id, start, end, "5minute")
    return {
        **statistic,
        "hours": hours,
        "hour_before": hour_before,
        "from_zero": from_zero,
        "five_minutes": five_minutes,
        "five_minutes_from_zero": _counted_from(
            hass, statistic_id, five_minutes, start, StatisticsShortTerm
        )[1],
    }


def _hours_before(
    hours: list[dict[str, Any]], hour_before: float | None, from_zero: float | None
) -> tuple[list[dict[str, Any]], float | None]:
    """Return the hours before one that tell what is typical.

    With the start of the last row before that hour, also when it is
    before the first hour read.
    """
    covered = _every_hour_covered(hours, hour_before)

    # The hour counted from 0 is the whole sum: no say in what is typical.
    typical = [
        row for row in _one_hour_each(hours, covered) if row["start"] != from_zero
    ]
    return typical, max(covered, default=hour_before)


def _five_minutes_at(
    hass: HomeAssistant, statistic_id: str, start_time: datetime
) -> tuple[dict[str, Any] | None, float | None]:
    """Return the five minutes that start then, and whether they count from 0.

    In the recorder. The second is their start when the recorder counts
    their change from 0.
    """
    rows = _changes(
        hass, statistic_id, start_time, start_time + _FIVE_MINUTES, "5minute"
    )
    _, from_zero = _counted_from(
        hass, statistic_id, rows, start_time, StatisticsShortTerm
    )
    return (rows[0] if rows else None), from_zero


def _read_moment(
    hass: HomeAssistant, statistic_id: str, start_time: datetime, days: int
) -> dict[str, Any] | None:
    """Return a statistic around one moment it would be adjusted from. In the recorder.

    The hour the moment is in, the days of hours before it for what is
    typical, the five minutes it starts when that is not the whole hour,
    and the latest sum.
    """
    if (statistic := _statistic(hass, statistic_id)) is None:
        return None
    if not statistic["has_sum"]:
        return statistic

    hour = start_time.replace(minute=0)
    first = hour - timedelta(days=days)
    hours = _changes(hass, statistic_id, first, hour + _HOUR, "hour")
    hour_before, from_zero = _counted_from(hass, statistic_id, hours, first)
    this_hour = (
        hours.pop() if hours and hours[-1]["start"] == hour.timestamp() else None
    )
    hours, previous = _hours_before(hours, hour_before, from_zero)

    five_minutes, five_minutes_from_zero = (
        (None, None)
        if start_time == hour
        else _five_minutes_at(hass, statistic_id, start_time)
    )

    latest = get_last_statistics(
        hass, 1, statistic_id, convert_units=True, types={"sum"}
    )
    return {
        **statistic,
        "before": hours,
        "hour": this_hour,
        "hours_covered": _hours_covered(hour.timestamp(), previous),
        "five_minutes": five_minutes,
        "from_zero": from_zero,
        "five_minutes_from_zero": five_minutes_from_zero,
        "latest_sum": (latest.get(statistic_id) or [{}])[0].get("sum"),
    }


async def _async_ask(
    hass: HomeAssistant,
    job: Callable[..., Any],
    *args: Any,
    nothing_done: str = "Nothing was changed. Ask again in a while.",
) -> dict[str, Any] | str | None:
    """Ask the recorder; return its answer, or why Spook could not ask.

    `nothing_done` says where that leaves things: once an adjustment was
    asked for, it is no longer that nothing was changed.
    """
    if not recorder_can_answer(hass):
        return (
            "Spook could not look: the recorder is not ready, or is migrating "
            f"its database. {nothing_done}"
        )
    try:
        return await async_ask_in_time(hass, partial(job, hass, *args))
    except RecorderDidNotAnswer as reason:
        return f"Spook could not look: {reason}. {nothing_done}"
    except SQLAlchemyError as failure:
        return (
            "Spook could not look: the database refused the question "
            f"({type(failure).__name__}). {nothing_done}"
        )


def _checked(
    statistic_id: str, answer: dict[str, Any] | str | None
) -> dict[str, Any] | str:
    """Return the statistic the recorder handed over, or why it cannot be adjusted."""
    if isinstance(answer, str):
        return answer
    if answer is None:
        return (
            f"There are no long-term statistics by the ID {statistic_id}. "
            "Nothing was changed."
        )
    if not answer["has_sum"]:
        return (
            f"{statistic_id} has no sum: it keeps a mean, a minimum and a "
            "maximum, like a temperature does. Only a meter, with a state "
            "class of total or total_increasing, adds up to a sum that can "
            "jump, and be adjusted. Nothing was changed."
        )
    return answer


def _busiest_five_minutes(statistic: dict[str, Any]) -> dict[float, dict[str, Any]]:
    """Return per hour the five minutes that changed most, where those are kept.

    Not in the hour of the five minutes the recorder counts from 0, like
    the oldest kept: their change is the whole sum, and the purge took the
    five minutes before them. The jump of that hour may be among those, and the busiest
    of what is left is then an ordinary five minutes. Starting from those
    puts a new jump in the five-minute graph. Starting from the hour moves
    every five minutes kept of it alike, and leaves that graph as it is.
    """
    from_zero = statistic["five_minutes_from_zero"]
    cut_into = None if from_zero is None else from_zero - from_zero % 3600

    busiest: dict[float, dict[str, Any]] = {}
    for row in statistic["five_minutes"]:
        hour = row["start"] - row["start"] % 3600
        if row["change"] is None or hour == cut_into:
            continue
        if hour not in busiest or abs(row["change"]) > abs(busiest[hour]["change"]):
            busiest[hour] = row
    return busiest


def _every_hour_covered(
    rows: list[dict[str, Any]], previous: float | None
) -> dict[float, int]:
    """Return per hour how many hours its change covers.

    From the last hour before the rows: the first one counts from it.
    """
    covered: dict[float, int] = {}
    for row in rows:
        if row["sum"] is not None:
            covered[row["start"]] = _hours_covered(row["start"], previous)
            previous = row["start"]
    return covered


def _jumps(statistic: dict[str, Any], limit: int) -> dict[str, Any]:
    """Return the hours that changed most, set against the typical hour.

    Typical over the whole window, per hour of the day. A preview works it
    out over the days before the hour instead, so the two can differ.
    """
    covered = _every_hour_covered(statistic["hours"], statistic["hour_before"])

    # Never the first hour: the recorder counts its change from 0.
    hours = [
        row
        for row in statistic["hours"]
        if row["change"] is not None and row["start"] != statistic["from_zero"]
    ]
    if not hours:
        return {"total_hours": 0, "jumps": []}

    typical = _typical(_one_hour_each(hours, covered))

    # None only when every row covers more hours: nothing tells what one
    # hour does then.
    if typical(hours[0]["start"]) is None:
        return {"total_hours": len(hours), "jumps": []}

    def _typical_at(hour_start: float) -> tuple[float, str]:
        """Return the typical change of an hour, and what it is from."""
        return cast("tuple[float, str]", typical(hour_start))

    def _typical_of(row: dict[str, Any]) -> float:
        """Return the typical change over the hours the change of a row covers."""
        return _typical_covered(
            lambda hour_start: _typical_at(hour_start)[0],
            row["start"],
            covered[row["start"]],
        )

    busiest = _busiest_five_minutes(statistic)

    # Away from typical either way: a meter that dropped is as wrong as one
    # that leapt.
    ranked = sorted(
        hours, key=lambda row: abs(row["change"] - _typical_of(row)), reverse=True
    )
    jumps: list[dict[str, Any]] = []
    for row in ranked[:limit]:
        usual = _typical_at(row["start"])
        expected = _typical_of(row)
        jump: dict[str, Any] = {
            "start": _moment(row["start"]),
            "change": _number(row["change"]),
            "typical_change_in_window": _number(usual[0]),
            "typical_from": usual[1],
            "times_typical": (round(row["change"] / expected, 1) if expected else None),
        }
        if covered[row["start"]] > 1:
            jump["hours_covered"] = covered[row["start"]]
            jump["typical_change_over_hours_covered"] = _number(expected)
        if (five := busiest.get(row["start"])) is not None:
            jump["five_minute_start"] = _moment(five["start"])
            jump["five_minute_change"] = _number(five["change"])
        jumps.append(jump)

    return {"total_hours": len(hours), "jumps": jumps}


def _converter(statistic: dict[str, Any]) -> type[BaseUnitConverter] | None:
    """Return the unit converter the recorder adjusts a statistic with.

    The one of its unit class, when that knows the unit it is kept in.
    Otherwise the one of that unit, also without a unit class.
    """
    statistic_unit = statistic["statistic_unit"]
    converter = UNIT_CLASS_TO_UNIT_CONVERTER.get(statistic["unit_class"])
    if converter is not None and statistic_unit in converter.VALID_UNITS:
        return converter
    return STATISTIC_UNIT_TO_UNIT_CONVERTER.get(statistic_unit)


def _in_display_unit(
    statistic: dict[str, Any], adjustment: float, unit: str | None
) -> float | str:
    """Return the adjustment in the unit the statistic is shown in, or why not.

    The same units the websocket command takes: the statistic's own, or
    one its unit converter knows.
    """
    display_unit = statistic["unit"]
    statistic_unit = statistic["statistic_unit"]
    converter = _converter(statistic)

    # The recorder converts the adjustment to the unit it keeps the
    # statistic in as a value, not as a change: with the offset of a unit
    # like °F, +1 °C would land as +33.8 °F.
    if (
        converter is not None
        and unit != statistic_unit
        and unit in converter.VALID_UNITS
        and statistic_unit in converter.VALID_UNITS
        and converter.convert(0, unit, statistic_unit) != 0
    ):
        return (
            f"An adjustment in {unit} is converted to {statistic_unit}, the "
            "unit the recorder keeps the statistic in, with the offset "
            f"between them. Give it in {statistic_unit}. Nothing was changed."
        )

    if unit == display_unit:
        return adjustment

    if (
        converter is None
        or statistic_unit not in converter.VALID_UNITS
        or unit not in converter.VALID_UNITS
    ):
        return (
            f"An adjustment in {unit} cannot be converted to {display_unit}, "
            "the unit of the statistic. Nothing was changed."
        )

    # A change, so without the offset of a unit that has one.
    return converter.convert(adjustment, unit, display_unit) - converter.convert(
        0, unit, display_unit
    )


def _moment_asked(value: str) -> datetime | str:
    """Return the moment to adjust from, in UTC, or why it is not one."""
    if (start_time := dt_util.parse_datetime(value)) is None:
        return (
            f"{value!r} is not a moment. Give one like the start of a jump, "
            "like '2026-12-01T14:00:00+00:00'. Nothing was changed."
        )

    start_time = dt_util.as_utc(start_time)
    if start_time.second or start_time.microsecond or start_time.minute % 5:
        return (
            "The recorder keeps statistics per five minutes and per hour: "
            "start_time has to be the start of one, like the start or the "
            "five_minute_start of a jump. Nothing was changed."
        )
    return start_time


@dataclass(slots=True, frozen=True)
class _Adjustment:
    """One adjustment, and the statistic as it was read for it."""

    statistic_id: str
    start_time: datetime
    days: int
    #: What `_read_moment` handed over.
    seen: dict[str, Any]
    #: The adjustment in its own unit, as the recorder gets it.
    adjustment: float
    unit: str | None
    #: The adjustment in the unit of the statistic, as the numbers are shown.
    shown: float

    def token(self) -> str:
        """Return the confirm token: the adjustment, and what it is made on.

        Not the latest sum: that changes every hour, for an adjustment that
        is still the same.
        """
        return fingerprint(
            [
                self.statistic_id,
                self.start_time.isoformat(),
                self.adjustment,
                self.unit,
                self.seen["statistic_unit"],
                self.seen["hour"],
                self.seen["five_minutes"],
            ]
        )

    def as_dict(self) -> dict[str, Any]:
        """Return what the adjustment does, before and after."""
        hour = self.seen["hour"]
        described: dict[str, Any] = {
            "statistic_id": self.statistic_id,
            "start_time": self.start_time.isoformat(),
            "adjustment": _number(self.adjustment),
            "adjustment_unit": self.unit,
            "unit": self.seen["unit"],
            "hour": _before_and_after(hour, "change", self.shown),
            "sum_at_hour": _before_and_after(hour, "sum", self.shown),
        }
        if (five := self.seen["five_minutes"]) is not None:
            described["five_minutes"] = _before_and_after(five, "change", self.shown)
        if (typical := _typical(self.seen["before"])(hour["start"])) is not None:
            described["typical_change"] = _number(typical[0])
            described["typical_from"] = typical[1]
        if self.seen["hours_covered"] > 1:
            described["hours_covered"] = self.seen["hours_covered"]
            if typical is not None:
                described["typical_change_over_hours_covered"] = _number(
                    _typical_before(self.seen, typical)
                )
        if (latest := self.seen["latest_sum"]) is not None:
            described["latest_sum"] = {
                "before": _number(latest),
                "after": _number(latest + self.shown),
            }
        return described


def _hold(
    hass: HomeAssistant, statistic_id: str, barrier: asyncio.Future[None]
) -> None:
    """Refuse another adjustment of a statistic until Spook lets go of it."""
    hass.data.setdefault(_STILL_LANDING, {})[statistic_id] = barrier


def _let_go(hass: HomeAssistant, statistic_id: str) -> None:
    """Allow another adjustment of a statistic: the last one landed."""
    still_landing = hass.data.get(_STILL_LANDING, {})
    still_landing.pop(statistic_id, None)

    # Nothing left behind once nothing is on its way.
    if not still_landing:
        hass.data.pop(_STILL_LANDING, None)


def _shows(planned: _Adjustment, change: float | None) -> bool:
    """Return whether the change of the hour is the one it is after.

    Nearer to the change it is after than to the one it was: an adjustment
    small next to the hour is within the tolerance of both, and an hour
    that did not change is no proof.
    """
    before = planned.seen["hour"]["change"]
    expected = before + planned.shown
    return (
        change is not None
        and math.isclose(change, expected, rel_tol=1e-6, abs_tol=1e-6)
        and abs(change - expected) < abs(change - before)
    )


async def _async_change_now(
    hass: HomeAssistant, planned: _Adjustment
) -> float | str | None:
    """Return the change of the hour now, or why Spook could not read it."""
    after = await _async_ask(
        hass,
        _read_moment,
        planned.statistic_id,
        planned.start_time,
        planned.days,
        nothing_done=_READ_IT_AGAIN,
    )
    if isinstance(after, str):
        return after
    return ((after or {}).get("hour") or {}).get("change")


def _let_go_once_shown(
    hass: HomeAssistant,
    planned: _Adjustment,
    barrier: asyncio.Future[None],
    held_until: float,
) -> None:
    """Hold a statistic until its hour shows the adjustment, also unwatched.

    The recorder queues an adjustment it failed to write, like on a locked
    MariaDB or MySQL database, again: behind the barrier that passed, for
    as long as that goes on. So after each barrier the hour is read, and
    held by the next one while it does not show it. Up to `held_until`.
    """
    statistic_id = planned.statistic_id
    _hold(hass, statistic_id, barrier)

    async def _async_hold(barrier: asyncio.Future[None]) -> None:
        while True:
            await asyncio.wait({barrier}, timeout=held_until - hass.loop.time())
            if hass.data.get(_STILL_LANDING, {}).get(statistic_id) is not barrier:
                return
            if not barrier.done() or hass.loop.time() >= held_until:
                break

            # A read that fails is no proof it landed.
            change = await _async_change_now(hass, planned)
            if not isinstance(change, str) and _shows(planned, change):
                break

            await asyncio.sleep(_READ_AGAIN_AFTER)
            barrier = async_queue_barrier(hass)
            _hold(hass, statistic_id, barrier)

        _let_go(hass, statistic_id)

    # Home Assistant cancels it when it stops, before the recorder does:
    # nothing is held over a restart.
    hass.async_create_background_task(
        _async_hold(barrier), f"spook_adjust_statistic_hold_{statistic_id}"
    )


def _not_landed_yet(
    statistic_id: str, change: float | None, expected: float, *, got_to_it: bool
) -> str:
    """Return why an adjustment is not known to have landed, once it was asked for."""
    if got_to_it:
        why = (
            f"The recorder got to the adjustment of {statistic_id}, but the "
            f"hour does not show it: its change is {_number(change)}, not "
            f"{_number(expected)}. The recorder may have queued it again, or "
            "it failed: its log says which."
        )
    else:
        why = (
            f"Spook asked the recorder to adjust {statistic_id}, and it did "
            f"not get to it within {ADJUSTMENT_TAKES_AT_MOST} seconds."
        )
    return (
        f"{why} Spook refuses another adjustment of {statistic_id} until the "
        f"hour shows it, for {HELD_AT_MOST // 60} minutes at most. {_READ_IT_AGAIN}"
    )


def _before_and_after(row: dict[str, Any], key: str, shown: float) -> dict[str, Any]:
    """Return a value of a row, before and after the adjustment."""
    return {
        "start": _moment(row["start"]),
        "before": _number(row[key]),
        "after": _number(row[key] + shown),
    }


def _not_readable(
    statistic_id: str, start_time: datetime, seen: dict[str, Any]
) -> str | None:
    """Return why the moment cannot be adjusted from, None if it can."""
    if seen["hour"] is None or seen["hour"]["change"] is None:
        return (
            f"{statistic_id} has no hourly statistics for the hour of "
            f"{start_time.isoformat()}. An hour gets its statistics once it "
            "is over. Nothing was changed."
        )
    if seen["hour"]["start"] == seen["from_zero"]:
        return (
            f"The recorder counts the change of the hour of "
            f"{start_time.isoformat()} from 0: it is the first it holds of "
            f"{statistic_id} with a sum, or the one before it has none. So "
            "it shows the whole sum, not what the meter did then. Start from "
            "a later hour. Nothing was changed."
        )
    if start_time.minute and (
        seen["five_minutes"] is None or seen["five_minutes"]["change"] is None
    ):
        return (
            f"The five-minute statistics of {start_time.isoformat()} are not "
            "kept any more. Start from the hour instead. Nothing was changed."
        )
    if (
        start_time.minute
        and seen["five_minutes"]["start"] == seen["five_minutes_from_zero"]
    ):
        return (
            "The recorder counts the change of the five minutes of "
            f"{start_time.isoformat()} from 0: they are the oldest it still "
            f"keeps of {statistic_id} with a sum, or the ones before them "
            "have none. So they show the whole sum, not what the meter did "
            "then. Start from the hour, or from later five minutes. Nothing "
            "was changed."
        )
    return None


def _typical_before(seen: dict[str, Any], typical: tuple[float, str]) -> float:
    """Return the typical change of every hour the hour adjusted covers.

    Over the days before it, each by its own hour of the day. None of them
    is without one when the hour itself has one: that is only so without
    any hour before.
    """
    typical_at = _typical(seen["before"])
    return _typical_covered(
        lambda hour_start: (typical_at(hour_start) or typical)[0],
        seen["hour"]["start"],
        seen["hours_covered"],
    )


def _adjustment_asked(
    seen: dict[str, Any], args: dict[str, Any]
) -> tuple[float, str | None] | str:
    """Return the adjustment and its unit, or why it is not one."""
    unit: str | None = args.get("unit", seen["unit"])

    if args["adjustment"] != UNDO_JUMP:
        adjustment: float = args["adjustment"]
    elif unit != seen["unit"]:
        return (
            "undo_jump is worked out in the unit of the statistic, "
            f"{seen['unit']}. Leave unit out. Nothing was changed."
        )
    elif (typical := _typical(seen["before"])(seen["hour"]["start"])) is None:
        return (
            "There are no hours before it to tell what is typical. Give the "
            "adjustment as a number. Nothing was changed."
        )
    else:
        # The hour gets the typical change, also when the adjustment starts
        # at its five minutes: that is the hour the dashboard shows. Of every
        # hour its change covers: after a gap, those hours were used too.
        adjustment = _typical_before(seen, typical) - seen["hour"]["change"]

    if not math.isfinite(adjustment) or adjustment == 0:
        return "An adjustment of nothing changes nothing. Nothing was changed."
    return adjustment, unit


async def _async_planned(
    hass: HomeAssistant, statistic_id: str, start_time: datetime, args: dict[str, Any]
) -> _Adjustment | str:
    """Read the statistic around the moment, and return the adjustment, or why not."""
    days: int = args["days"]
    seen = _checked(
        statistic_id,
        await _async_ask(hass, _read_moment, statistic_id, start_time, days),
    )
    if isinstance(seen, str):
        return seen
    if (refusal := _not_readable(statistic_id, start_time, seen)) is not None:
        return refusal

    asked = _adjustment_asked(seen, args)
    if isinstance(asked, str):
        return asked
    adjustment, unit = asked

    shown = _in_display_unit(seen, adjustment, unit)
    if isinstance(shown, str):
        return shown

    return _Adjustment(
        statistic_id=statistic_id,
        start_time=start_time,
        days=days,
        seen=seen,
        adjustment=adjustment,
        unit=unit,
        shown=shown,
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find a jump in a meter's statistics, and adjust it away after showing it."""

    domain = DOMAIN
    name = "spook__adjust_statistic"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:chart-line-variant"
    title = "Adjust a statistic"
    description = (
        "Find and fix a jump in the long-term statistics of a meter, like an "
        "energy, gas or water sensor that reset, or reported a wrong value "
        "once, so a day on the energy dashboard shows thousands of kWh. "
        "Use it when someone asks about a spike, a jump or a wrong value in "
        "their energy dashboard or statistics graph, or wants to fix or "
        "adjust the sum of a meter. The "
        "Adjust sum of Home Assistant's Settings, Tools, Statistics. With "
        "only statistic_id it changes nothing: it returns the hours that "
        "changed most over the last days, furthest from typical first, each "
        "with its start, its change in the statistic's unit, the typical "
        "change of that hour of the day over those days (the median, of every "
        "hour when there are too few of the same: typical_from says which) "
        "and how many times that it is, and the five minutes within it that "
        "changed most where those are still kept. With hours missing before "
        "an hour, like while Home Assistant was off, its change is what the "
        "meter did in all of them: hours_covered says how many, and it is "
        "set against the typical change of each of those hours, by its own "
        "hour of the day (typical_change_over_hours_covered); it is no "
        "part of what is typical itself. Each jump is put next to what "
        "the devices on the energy dashboard and the other meters of the "
        "house counted in the same hours, like an EV charger or a heat "
        "pump: `counted_too` names them, and `verdict` says what the jump "
        "is: 'explained' when they counted most of it (real use: never undo "
        "it), 'looks_like_a_glitch' when nothing did and it looks like a "
        "reset or a misread (only then `suggested_adjustment` is "
        "'undo_jump'), 'within_typical', or 'unclear': ask the person what "
        "ran then. `why` says it in words. With "
        "start_time and adjustment it previews: the change in that hour and "
        "the sum from then on, before and after, and a confirm token. "
        "Adjustment 'undo_jump' gives that hour the typical change of the "
        "same hour of the day in the days before it, of every hour it "
        "covers, so nobody has to work it out; the preview says what it was "
        "worked out from. Start from the "
        "five_minute_start when there is one, or the five-minute graph keeps "
        "the jump. This rewrites the statistics the energy dashboard and "
        "statistics graphs read, for good: the only undo is adjusting back. "
        "Show the preview to the person. Only after they agree, call again "
        "with confirm set to that token. It refuses when the hour changed "
        "since, and while an earlier adjustment of the statistic does not "
        "show in its hour yet, for ten minutes at most. Never start from the "
        "first hour of a statistic with a sum, nor from the oldest five "
        "minutes kept, nor right after a row without a sum: the recorder "
        "counts their change from 0. Refused for a statistic "
        "without a sum, like a temperature."
    )
    prompt_hint = (
        "When the energy dashboard shows an impossible spike, use "
        "spook__adjust_statistic to find the hour and adjust it away."
    )
    # History rewritten: the old sums are not kept anywhere, and a second
    # adjustment adds to the first.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "statistic_id",
                description="The statistic ID, like 'sensor.energy_meter'.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "days",
                description=(
                    "How many days to look back for jumps, and to work out "
                    f"the typical hour from (default: {DEFAULT_DAYS})."
                ),
                default=DEFAULT_DAYS,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=365)),
            probatio.Optional(
                "limit",
                description=(
                    f"How many jumps to list (default: {DEFAULT_JUMPS}, "
                    f"max: {MAX_JUMPS})."
                ),
                default=DEFAULT_JUMPS,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_JUMPS)),
            probatio.Optional(
                "start_time",
                description=(
                    "Where the adjustment starts: the start of the hour, or "
                    "of the five minutes, of a jump. Every sum from then on "
                    "changes."
                ),
            ): str,
            probatio.Optional(
                "adjustment",
                description=(
                    "How much to add to the sum from start_time on, negative "
                    "to take off, or 'undo_jump' for the typical change."
                ),
            ): probatio.Any(UNDO_JUMP, probatio.Coerce(float)),
            probatio.Optional(
                "unit",
                description=(
                    "The unit of the adjustment, like 'Wh'. Left out, the "
                    "unit of the statistic."
                ),
            ): str,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to adjust. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the jumps, preview an adjustment, or make it once confirmed."""
        statistic_id: str = args["statistic_id"].strip()

        if "start_time" not in args and "adjustment" not in args:
            return await self._async_find_jumps(hass, statistic_id, args)
        if "start_time" not in args or "adjustment" not in args:
            return error(
                "Adjusting takes both start_time and adjustment. Leave both "
                "out to find the jumps first. Nothing was changed."
            )

        start_time = _moment_asked(args["start_time"])
        if isinstance(start_time, str):
            return error(start_time)

        # Read and adjusted under one lock, so a confirm acts on the hour
        # as it read it.
        lock = hass.data.setdefault(_ONE_ADJUSTMENT_AT_A_TIME, asyncio.Lock())
        async with lock:
            if statistic_id in hass.data.get(_STILL_LANDING, {}):
                return error(
                    f"Spook asked the recorder to adjust {statistic_id} a "
                    "moment ago, and it has not done so yet. Until it has, "
                    "the hour looks as it was, and a second adjustment would "
                    "add to the first. Nothing was changed. Ask again in a "
                    "minute."
                )

            planned = await _async_planned(hass, statistic_id, start_time, args)
            if isinstance(planned, str):
                return error(planned)
            return await self._async_adjust(hass, planned, args.get("confirm"))

    async def _async_find_jumps(
        self, hass: HomeAssistant, statistic_id: str, args: dict[str, Any]
    ) -> ToolResult:
        """Return the hours that changed most over the days asked for."""
        end = dt_util.utcnow()
        start = end - timedelta(days=args["days"])
        statistic = _checked(
            statistic_id,
            await _async_ask(hass, _read_jumps, statistic_id, start, end),
        )
        if isinstance(statistic, str):
            return error(statistic)

        found = _jumps(statistic, args["limit"])

        # Each jump next to what else counted then: a car that charged is
        # no error, and an undone jump is gone for good.
        alongside = await _async_ask(
            hass,
            read_alongside,
            statistic_id,
            statistic,
            [window_of(jump) for jump in found["jumps"]],
            nothing_done="Nothing was changed.",
        )
        compared = explain_jumps(
            hass,
            statistic_id,
            found["jumps"],
            await async_preferences(hass),
            alongside if alongside is not None else "the recorder said nothing",
        )

        return ToolResult(
            data={
                "action": "nothing_changed",
                "statistic_id": statistic_id,
                "unit": statistic["unit"],
                "from": start.isoformat(),
                "to": end.isoformat(),
                **found,
                **compared,
                "next": (
                    "Show the person the jumps, with each verdict and why. "
                    "Never undo one that is explained: that is real use. "
                    "Only one that looks_like_a_glitch has undo_jump "
                    "suggested; ask about one that is unclear before "
                    "anything else. An adjustment cannot be taken back but "
                    "by adjusting back. For one the person says is wrong, "
                    "call again with start_time set to its five_minute_start, "
                    "or its start when it has none, and adjustment "
                    "'undo_jump' or a number, to preview the adjustment."
                ),
            }
        )

    async def _async_adjust(
        self, hass: HomeAssistant, planned: _Adjustment, confirm: str | None
    ) -> ToolResult:
        """Preview the adjustment, or make it when that is confirmed."""
        described = planned.as_dict()
        described["on_energy_dashboard"] = sorted(
            on_dashboard(preferences_of(await async_get_manager(hass))).get(
                planned.statistic_id, ()
            )
        )

        token = planned.token()
        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_changed",
                    **described,
                    "confirm": token,
                    "next": (
                        "Show the person the change in that hour and the sum, "
                        "before and after. Tell them it rewrites the history "
                        "for good, and the energy dashboard shows it. Only "
                        "when they agree, call again with confirm set to "
                        "this confirm token."
                    ),
                }
            )

        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        barrier = async_queue_adjustment(
            hass,
            planned.statistic_id,
            planned.start_time,
            planned.adjustment,
            planned.unit,
        )

        # Held until the read shows it landed. A barrier that passed only
        # says the recorder got to it: a failed adjustment is queued again,
        # behind that barrier.
        _hold(hass, planned.statistic_id, barrier)
        held_until = hass.loop.time() + HELD_AT_MOST
        try:
            return await self._async_wait_for_it(
                hass, planned, described, barrier, held_until
            )
        except BaseException:
            # Nobody waits any more, like for a conversation that was
            # stopped: held until the hour shows it.
            _let_go_once_shown(hass, planned, async_queue_barrier(hass), held_until)
            raise

    async def _async_wait_for_it(
        self,
        hass: HomeAssistant,
        planned: _Adjustment,
        described: dict[str, Any],
        barrier: asyncio.Future[None],
        held_until: float,
    ) -> ToolResult:
        """Wait for the hour to show the adjustment, barrier after barrier."""
        statistic_id = planned.statistic_id
        expected = planned.seen["hour"]["change"] + planned.shown
        deadline = hass.loop.time() + ADJUSTMENT_TAKES_AT_MOST
        change: float | None = None
        got_to_it = False

        while True:
            # Waited for without cancelling it: it lets go of the statistic
            # once it passed, also after Spook stopped waiting.
            await asyncio.wait({barrier}, timeout=deadline - hass.loop.time())
            if not barrier.done():
                _let_go_once_shown(hass, planned, barrier, held_until)
                return error(
                    _not_landed_yet(statistic_id, change, expected, got_to_it=got_to_it)
                )
            got_to_it = True

            change = await _async_change_now(hass, planned)
            if isinstance(change, str):
                _let_go_once_shown(hass, planned, async_queue_barrier(hass), held_until)
                return error(f"The recorder got to the adjustment, and then {change}")

            if _shows(planned, change):
                _let_go(hass, statistic_id)
                return ToolResult(
                    data={
                        "action": "adjusted",
                        **described,
                        "next": (
                            "The sums from that moment on are adjusted. The "
                            "energy dashboard shows it the next time it loads. "
                            "To undo, adjust the same moment by the opposite "
                            "amount."
                        ),
                    }
                )

            # Not there yet: the recorder may have queued it again, behind
            # the barrier that passed. Held by the next one.
            if (left := deadline - hass.loop.time()) <= 0:
                _let_go_once_shown(hass, planned, async_queue_barrier(hass), held_until)
                return error(
                    _not_landed_yet(statistic_id, change, expected, got_to_it=True)
                )
            await asyncio.sleep(min(_READ_AGAIN_AFTER, left))
            barrier = async_queue_barrier(hass)
            _hold(hass, statistic_id, barrier)

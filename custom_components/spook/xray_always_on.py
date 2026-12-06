"""Spook - Your homie. X-ray: what is always on, by the lowest hour of the day.

Always on, of a home, a room or a device, is the median of the lowest hour
of each of the last seven full days, by the home's time zone. The lowest
hour of a day is what never went off that day. The median over a week is
what never goes off.

An hour is what the hourly statistics say: the `mean` of the power sensor
the energy settings name for a meter (`stat_rate`), in W, or the `change`
of its energy statistic, in kWh, which is the mean kW of that hour. One or
the other per meter, chosen once for the week, never mixed hour by hour.
Never a sensor picked by its device class: only what the energy settings
name counts, the same as Now and Today.

A day is a local day, the rows put in it by their start. A day with a
clock change has 23 or 25 hours. In a time zone half an hour off, a day's
rows start at half past, and each day still gets a whole set. A day is
full with a row for every one of its hours. One missing hour and it does
not count: the lowest of what is left is a guess on the high side.

A room is the sum, hour by hour, of what its meters place there, the same
placing as Today. Then its lowest hours, then their median. Never the sum
of its devices' medians: a median of sums is not a sum of medians.

What is meant to be on, like the fridge, is the person's call. Spook keeps
those devices in a list of its own, and puts them after the others. A
device on Spook's own skip list, or with Spook's label, is meant to be on
too: "stop telling me about it" covers this.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
import math
from statistics import median
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, label_registry as lr
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .energy_preferences import SIGNAL_ENERGY_SETTINGS_SAVED
from .exclusions import async_carriers, async_label_id
from .llm_tools import async_on_put_away
from .recorder_questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from .settings import (
    SIGNAL_EXCLUSION_LABEL_CHANGED,
    SIGNAL_EXCLUSIONS_CHANGED,
    async_get_settings,
)
from .xray import async_get_xray
from .xray_energy import (
    AN_HOUR,
    IN_KWH,
    KIND_ENERGY,
    TELLING_PARTS,
    Added,
    EnergyMap,
    Meter,
    covered_on_its_device,
    estimated_devices,
    first_hour_from,
    flows_of,
    home_use,
    nearest_up,
    of_a_source,
    place,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE

    from .settings import ExclusionKind

DATA_XRAY_ALWAYS_ON: HassKey[AlwaysOnRows] = HassKey("spook_xray_always_on")

# Why there is no number, forever once shipped: a frontend says each in
# words.
#: The energy settings are not set up, or hold nothing to tell this by.
REASON_NO_SETTINGS: Final = "no_settings"
#: The recorder could not answer, or holds no statistics of it.
REASON_NO_STATISTICS: Final = "no_statistics"
#: Fewer than seven full days since its first row: `from` says when.
REASON_TOO_NEW: Final = "too_new"
#: A week of history, but fewer than five full days in it.
REASON_GAPS: Final = "gaps"
#: The lowest hours differ too much from day to day to name one.
REASON_UNSTEADY: Final = "unsteady"
#: An energy meter that counts in steps too big to tell an hour by.
REASON_COARSE: Final = "coarse"
#: An energy meter that went down, on enough days to leave fewer than five.
REASON_GOES_DOWN: Final = "goes_down"
#: The home only: a source without a row in some hours.
REASON_HOME_PARTS_MISSING: Final = "home_parts_missing"

# The full days a week has to have for a number. Five of seven: four would
# answer more homes, with less to stand on.
FULL_DAYS_NEEDED: Final = 5
_DAYS: Final = 7


@dataclass(frozen=True, slots=True)
class Spread:
    """How far the lowest hours of a week may lie apart and still be one number."""

    #: Of their median.
    share: float
    #: And at least this many watts, so a 2 W charger that is 1 W some days
    #: is not unsteady.
    watts: float


# A pick, not a measurement: half the median and 10 W. A pond pump on a
# schedule or a heat pump following the weather goes over it, a fridge does
# not. Wants a run on real homes before anybody calls it right.
UNSTEADY_SPREAD: Final = Spread(share=0.5, watts=10.0)

# The biggest step an energy meter may count in and still be read to 0 W.
# A pick: 10 Wh is the step of a plug that counts to 0.01 kWh. A meter that
# counts in bigger steps, like 1 kWh pulses, shows an hour of 0 while the
# fridge runs, so its 0 says nothing. Below it, an hour of 0 is a plug that
# was off.
COARSE_STEP: Final = 10.0

# An answer that may change once yesterday's last hour is compiled is kept
# this long only.
_KEEP_UNFINISHED: Final = timedelta(minutes=10)
# How long into the day a late statistic is waited for. A pick: a meter
# that stopped yesterday afternoon never sends its last hour, and must not
# have the recorder asked every ten minutes all day. Past it, what is there
# is kept for the day, and a day it misses does not count.
_WAIT_FOR_LATE: Final = timedelta(hours=6)

_IN_WATTS: Final = {"power": "W"}


@dataclass(frozen=True, slots=True)
class Day:
    """One local day, by its start and end as timestamps."""

    date: date
    start: float
    end: float

    @property
    def hours(self) -> int:
        """Return the rows a full day has: 23 or 25 on a clock change.

        Counted by the rows that start in it, not by its length: on Lord
        Howe Island the clocks move half an hour, and a day of 24.5 hours
        has 25 rows starting in it.
        """
        return math.ceil((self.end - self.first_hour) / AN_HOUR)

    @property
    def first_hour(self) -> float:
        """Return the start of its first row, half past in a half hour zone."""
        return first_hour_from(dt_util.utc_from_timestamp(self.start)).timestamp()

    @property
    def last_hour(self) -> float:
        """Return the start of its last row."""
        return self.first_hour + (self.hours - 1) * AN_HOUR


def week_before(today: date) -> list[Day]:
    """Return the seven local days before today, oldest first."""
    return [
        Day(
            date=day,
            start=dt_util.start_of_local_day(day).timestamp(),
            end=dt_util.start_of_local_day(day + timedelta(days=1)).timestamp(),
        )
        for day in (today - timedelta(days=back) for back in range(_DAYS, 0, -1))
    ]


@dataclass(slots=True)
class Series:
    """What something used, hour by hour, in W, by the start of the hour."""

    watts: dict[float, float] = field(default_factory=dict)
    #: The days with an hour that went down. Those do not count.
    went_down: set[date] = field(default_factory=set)
    #: Made of energy: an hour of 0 can be a step not taken yet.
    energy: bool = False
    #: The smallest hour above zero of the meter's own rows this week, in
    #: Wh: the step it counts in, as far as the week shows. None for power,
    #: and for a sum, whose meters each were judged on their own.
    step: float | None = None
    #: The start of its first row asked for, to tell a new one by.
    first: float | None = None
    #: Hours that are there but say nothing of the lowest use. For the home:
    #: an hour the sum comes out below zero, like a solar meter that reports
    #: later than the grid's export. The day stays full, the hour is no low.
    no_low: set[float] = field(default_factory=set)


@dataclass(frozen=True, slots=True)
class Answer:
    """What is always on, or why that cannot be told."""

    watts: float | None
    #: The lowest hour of each day, null for a day that did not count.
    lows: tuple[float | None, ...]
    reason: str | None = None
    #: The day it can tell, for one that is too new.
    from_: date | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return it the way the websocket command sends it."""
        return {
            "watts": _rounded(self.watts, 1),
            "kwh_a_day": _kwh_a_day(self.watts),
            "lows": [_rounded(low, 1) for low in self.lows],
            "reason": self.reason,
            "from": self.from_.isoformat() if self.from_ else None,
        }


def _rounded(value: float | None, digits: int) -> float | None:
    """Return a value rounded for an answer, None as it is."""
    return None if value is None else round(value, digits)


def _kwh_a_day(watts: float | None) -> float | None:
    """Return what always on comes to in a day, in kWh."""
    return None if watts is None else round(watts * 24 / 1000, 2)


def _without(reason: str, from_: date | None = None) -> Answer:
    """Return an answer without a number, and without a day that counted."""
    return Answer(watts=None, lows=(None,) * _DAYS, reason=reason, from_=from_)


def _hours_of(series: Series, day: Day) -> list[float] | None:
    """Return the hours of a day that can be its lowest, None for a day not full.

    A day is full with a row for every hour. An hour that says nothing of
    the lowest use still makes it full, it is just no low.
    """
    starts = [start for start in series.watts if day.start <= start < day.end]
    if len(starts) != day.hours:
        return None
    return [series.watts[start] for start in starts if start not in series.no_low]


def _coarse(series: Series) -> bool:
    """Return whether a series counts in steps too big to read an hour of 0 by."""
    return series.energy and series.step is not None and series.step > COARSE_STEP


def _step(changes: Mapping[float, float], week: list[Day]) -> float | None:
    """Return the smallest hour above zero of the week, in Wh, None for none.

    Rounded to a thousandth of a Wh: a change is the difference of two sums,
    and 1.23 minus 1.22 kWh is 10.000000000000009 Wh, not 10.
    """
    steps = (
        round(kwh * 1000, 3)
        for start, kwh in changes.items()
        if _day_of(start, week) is not None
    )
    return min((step for step in steps if step > 0), default=None)


def judge(series: Series, week: list[Day], *, gaps_reason: str = REASON_GAPS) -> Answer:
    """Return what is always on in a series, or why that cannot be told.

    `gaps_reason` is what too few full days is called, for the home: there
    a missing source makes the hour missing.
    """
    if not series.watts:
        return _without(REASON_NO_STATISTICS)

    # Fewer than seven full days since its first row: too new, even with
    # five of them full already. The week it has is not a week yet.
    if series.first is not None and series.first > week[0].first_hour:
        first_full = next(
            (day.date for day in week if day.first_hour >= series.first),
            week[-1].date + timedelta(days=1),
        )
        return _without(REASON_TOO_NEW, first_full + timedelta(days=_DAYS))

    full = 0
    lows: list[float | None] = []
    coarse = False
    for day in week:
        hours = _hours_of(series, day)
        if hours is None:
            lows.append(None)
            continue

        full += 1
        if day.date in series.went_down or not hours:
            lows.append(None)
            continue

        low = min(hours)
        lows.append(low)
        # Not one watt in its lowest hour, on a day it used some, from a meter
        # that counts in big steps: it may well have used a step's worth.
        if _coarse(series) and low == 0 and sum(hours) > 0:
            coarse = True

    counted = [low for low in lows if low is not None]
    if len(counted) < FULL_DAYS_NEEDED:
        reason = REASON_GOES_DOWN if full >= FULL_DAYS_NEEDED else gaps_reason
        return Answer(watts=None, lows=tuple(lows), reason=reason)

    if coarse:
        return Answer(watts=None, lows=tuple(lows), reason=REASON_COARSE)

    middle = median(counted)
    spread = max(counted) - min(counted)
    if spread > UNSTEADY_SPREAD.share * middle and spread > UNSTEADY_SPREAD.watts:
        return Answer(watts=None, lows=tuple(lows), reason=REASON_UNSTEADY)

    return Answer(watts=middle, lows=tuple(lows))


# What the recorder said, by statistic: the value of each hour by its start.
type Rows = dict[str, dict[float, float]]


@dataclass(frozen=True, slots=True)
class WeekRows:
    """The hours of the statistics the week asks for."""

    #: The `mean` of each power statistic, in W.
    power: Rows
    #: The `change` of each energy statistic, in kWh.
    energy: Rows
    #: Yesterday's last hour is compiled: what is kept holds for the day.
    complete: bool
    #: The energy statistics with a row before their first one asked for,
    #: however long ago: not new, whatever days they miss.
    older: frozenset[str] = frozenset()


def week_asks(energy: EnergyMap) -> tuple[frozenset[str], frozenset[str]]:
    """Return the power and the energy statistics the week asks for."""
    meters = _users(energy)
    power = frozenset(meter.power for meter in meters if meter.power)
    asked = {meter.energy for meter in meters}
    for source in energy.sources:
        asked.update(source.energy.values())
    return power, frozenset(asked)


def week_rows(
    hass: HomeAssistant,
    asks: tuple[frozenset[str], frozenset[str]],
    week: list[Day],
    now: datetime,
) -> WeekRows:
    """Return the hours of the power and energy statistics, one question each.

    From the day before the week: a row there says a meter is not new. Up
    to now, and only rows that are over: an import can write the hour going
    on. Run in the recorder's threads.

    An energy statistic without a row that day may still be old, back from
    a few days without rows. The recorder works out the first `change`
    from the last `sum` before it, however long ago: asked for the `sum`
    too, the two tell whether there was one, in the same question.
    """
    power_ids, energy_ids = asks
    start = dt_util.start_of_local_day(week[0].date - timedelta(days=1))
    over = now.timestamp()

    def _read(
        statistic_ids: frozenset[str], units: dict[str, str], kinds: set[Any]
    ) -> dict[str, list[Any]]:
        if not statistic_ids:
            return {}
        found = statistics_during_period(
            hass, start, now, set(statistic_ids), "hour", units, kinds
        )
        return {
            statistic_id: [row for row in rows if row["end"] <= over]
            for statistic_id, rows in found.items()
        }

    def _values(found: dict[str, list[Any]], kind: str) -> Rows:
        return {
            statistic_id: {
                row["start"]: row[kind] for row in rows if row.get(kind) is not None
            }
            for statistic_id, rows in found.items()
        }

    power = _values(_read(power_ids, _IN_WATTS, {"mean"}), "mean")
    energy_found = _read(energy_ids, IN_KWH, {"change", "sum"})
    energy = _values(energy_found, "change")
    return WeekRows(
        power=power,
        energy=energy,
        complete=yesterday_compiled([*power.values(), *energy.values()], week[-1]),
        older=frozenset(
            statistic_id
            for statistic_id, rows in energy_found.items()
            if rows and _had_a_row_before(rows[0])
        ),
    )


def _had_a_row_before(row: Mapping[str, Any]) -> bool:
    """Return whether a statistic had a row before this one, its first asked for.

    Its `change` is its `sum` minus the last `sum` before it, which is 0
    without one. So an earlier history that summed to exactly 0 reads as
    none: such a meter says when it can tell, which a week of rows makes
    true. Telling them apart costs another question per meter.
    """
    total, change = row.get("sum"), row.get("change")
    if total is None or change is None:
        return False
    return not math.isclose(total, change, abs_tol=1e-9)


def yesterday_compiled(
    streams: Iterable[Mapping[float, float]], yesterday: Day
) -> bool:
    """Return whether every statistic that spoke yesterday has its last hour.

    Each on its own: a power sensor that is current says nothing of an
    imported energy statistic that is late. That very row, not a later
    one: the rows go up to now, and an hour of today says nothing of an
    import that skipped yesterday's last. A statistic without a row
    yesterday is not waited for: a meter that is dead never compiles.
    """
    spoke = [
        rows
        for rows in streams
        if any(yesterday.start <= start < yesterday.end for start in rows)
    ]
    return bool(spoke) and all(yesterday.last_hour in rows for rows in spoke)


def _users(energy: EnergyMap) -> list[Meter]:
    """Return the meters that use: every one, but a source's statistic.

    Each reading is judged by itself, the way Now and Today tell it: a
    meter with a source's power sensor, like the grid's, keeps its own
    energy, but not that power. It gives or takes, it is not what the
    meter used.
    """
    return [
        replace(meter, power=None)
        if meter.power is not None and of_a_source(energy, meter.power)
        else meter
        for meter in energy.meters.values()
        if not of_a_source(energy, meter.energy)
    ]


def _covers_the_week(rows: Mapping[float, float], week: list[Day]) -> bool:
    """Return whether statistics go from the week's first hour to yesterday's last."""
    return bool(rows) and (
        min(rows) <= week[0].first_hour and max(rows) >= week[-1].last_hour
    )


def _day_of(start: float, week: list[Day]) -> date | None:
    """Return the local day a row is in, by its start, None outside the week."""
    return next((day.date for day in week if day.start <= start < day.end), None)


def meter_series(meter: Meter, rows: WeekRows, week: list[Day]) -> Series:
    """Return a meter's hours: its power when that covers the week, else its energy.

    Chosen once, never hour by hour. An hour of energy is its kWh times
    1000, the mean W of that hour. A meter that went down that hour, not a
    reset, which the sum takes, makes its day not count.
    """
    power = rows.power.get(meter.power or "", {})
    if _covers_the_week(power, week):
        return Series(watts=dict(power), first=min(power))

    changes = rows.energy.get(meter.energy, {})
    return Series(
        watts={start: kwh * 1000 for start, kwh in changes.items()},
        went_down={
            day
            for start, kwh in changes.items()
            if kwh < 0 and (day := _day_of(start, week)) is not None
        },
        energy=True,
        step=_step(changes, week),
        first=None if meter.energy in rows.older else min(changes, default=None),
    )


@dataclass(slots=True)
class HomeSeries:
    """The hours of the whole home, and the sources that missed some."""

    series: Series | None
    #: The statistics of the sources without a row in an hour others had.
    missing: set[str] = field(default_factory=set)


def home_series(energy: EnergyMap, rows: WeekRows, week: list[Day]) -> HomeSeries:
    """Return what the home used, hour by hour, the energy dashboard's way.

    From the sources, the way `home_use` adds them up, or the home meter
    when the settings have one. A source without a row in an hour makes the
    hour missing, never 0: a missing battery makes the night look too low.
    None when no grid, sun or home meter tells it.
    """
    parts = [
        (part, statistic_id)
        for source in energy.sources
        for part, statistic_id in source.energy.items()
    ]
    if home := [(part, stat) for part, stat in parts if part == "home"]:
        parts = home
    if not any(part in TELLING_PARTS for part, _statistic_id in parts):
        return HomeSeries(series=None)

    hours = {
        start
        for _part, statistic_id in parts
        for start in rows.energy.get(statistic_id, {})
    }
    # The home counts in the steps of its coarsest meter: a 0 from a sum is
    # only as sure as the biggest step in it.
    steps = [
        step
        for _part, statistic_id in parts
        if (step := _step(rows.energy.get(statistic_id, {}), week)) is not None
    ]
    series = Series(
        energy=True,
        step=max(steps, default=None),
        # A source back from days without rows is no new home.
        first=None
        if any(statistic_id in rows.older for _part, statistic_id in parts)
        else min(hours, default=None),
    )
    missing: set[str] = set()
    for start in hours:
        day = _day_of(start, week)
        values = {
            statistic_id: rows.energy.get(statistic_id, {}).get(start)
            for _part, statistic_id in parts
        }
        if absent := {stat for stat, value in values.items() if value is None}:
            # Only an hour of the week says what this week misses.
            if day is not None:
                missing |= absent
            continue

        if day is not None and any(value < 0 for value in values.values()):
            series.went_down.add(day)
        flows = flows_of((part, values[statistic_id]) for part, statistic_id in parts)
        if home_use(flows, signed=True) < 0:
            series.no_low.add(start)
        series.watts[start] = home_use(flows) * 1000

    return HomeSeries(series=series, missing=missing)


def _summed(series: Iterable[Series]) -> Series:
    """Return several series added up hour by hour.

    An hour one of them misses is missing in the sum, and a day one of
    them went down does not count for the sum either.
    """
    series = list(series)
    if not series:
        return Series()

    starts = set(series[0].watts)
    for each in series:
        starts &= set(each.watts)
    return Series(
        watts={start: sum(each.watts[start] for each in series) for start in starts},
        went_down=set().union(*(each.went_down for each in series)),
        first=min(
            (each.first for each in series if each.first is not None), default=None
        ),
    )


@dataclass(slots=True)
class AlwaysOn:  # pylint: disable=too-many-instance-attributes
    """What is always on in the home, its rooms and its devices."""

    set_up: bool
    statistics: bool
    week: list[Day]
    home: Answer
    #: What the meters at the top add up to, hour by hour, then the median.
    placed: Answer
    #: By energy statistic, each meter that uses.
    meters: dict[str, Answer]
    #: By area, None for no room yet, with whether a meter there has no number.
    rooms: dict[str | None, tuple[Answer, bool]]
    #: By the device it stands for, with its area.
    devices: dict[str, tuple[Answer, str | None]]
    #: The sources without a row in some hours of the week.
    home_missing: set[str] = field(default_factory=set)


def always_on(energy: EnergyMap, rows: WeekRows | None, week: list[Day]) -> AlwaysOn:
    """Return what is always on, from the hours of the week.

    `rows` is None when the recorder could not answer: then every answer
    says so, and nothing is 0 W.
    """
    if not energy.set_up:
        nothing = _without(REASON_NO_SETTINGS)
        return AlwaysOn(
            set_up=False,
            statistics=rows is not None,
            week=week,
            home=nothing,
            placed=nothing,
            meters={},
            rooms={},
            devices={},
        )

    users = _users(energy)
    if rows is None:
        unknown = _without(REASON_NO_STATISTICS)
        series: dict[str, Series] = {}
        meters = {meter.energy: unknown for meter in users}
        home = HomeSeries(series=None)
        home_answer = unknown
    else:
        series = {meter.energy: meter_series(meter, rows, week) for meter in users}
        meters = {energy_id: judge(each, week) for energy_id, each in series.items()}
        home = home_series(energy, rows, week)
        home_answer = (
            _without(REASON_NO_SETTINGS)
            if home.series is None
            else judge(
                home.series,
                week,
                gaps_reason=REASON_HOME_PARTS_MISSING if home.missing else REASON_GAPS,
            )
        )

    placed, rooms = _placed(users, series, meters, week)
    return AlwaysOn(
        set_up=True,
        statistics=rows is not None,
        week=week,
        home=home_answer,
        placed=placed,
        meters=meters,
        rooms=rooms,
        devices=_devices(energy, users, series, meters, week),
        home_missing=home.missing,
    )


def _placed(
    users: list[Meter],
    series: Mapping[str, Series],
    meters: Mapping[str, Answer],
    week: list[Day],
) -> tuple[Answer, dict[str | None, tuple[Answer, bool]]]:
    """Return what the meters place in all, and in each room.

    Only the meters with a number take part. One without is stepped over,
    the way the energy dashboard steps over a meter without power: what it
    used stays in the rest of the meter above it, and its own room says a
    part is missing.
    """
    taking_part = [meter for meter in users if meters[meter.energy].watts is not None]
    total, by_room = _place_each_hour(users, taking_part, series)

    # The rooms of the meters without a number are short of them. The first
    # one's reason is the room's, for a room with nothing else in it.
    short: dict[str | None, Answer] = {}
    for meter in users:
        if (answer := meters[meter.energy]).watts is None:
            short.setdefault(meter.area_id, answer)

    rooms: dict[str | None, tuple[Answer, bool]] = {
        area_id: (judge(room, week), area_id in short)
        for area_id, room in by_room.items()
    }
    for area_id, answer in short.items():
        rooms.setdefault(
            area_id, (_without(answer.reason or REASON_GAPS, answer.from_), True)
        )

    placed_answer = (
        judge(total, week) if taking_part else _without(REASON_NO_STATISTICS)
    )
    return placed_answer, rooms


def _place_each_hour(
    users: list[Meter], taking_part: list[Meter], series: Mapping[str, Series]
) -> tuple[Series, dict[str | None, Series]]:
    """Return what the meters taking part place, in all and per room, hour by hour.

    A meter counts inside the nearest meter up that takes part, the way the
    energy dashboard steps over one without power right now.
    """
    part_of = _part_of(users, taking_part)
    hours = {start for meter in taking_part for start in series[meter.energy].watts}
    total = Series()
    by_room: dict[str | None, Series] = defaultdict(Series)
    for start in hours:
        placed = place(
            taking_part,
            {
                meter.energy: series[meter.energy].watts.get(start)
                for meter in taking_part
            },
            part_of,
        )
        _note_hour(total, placed.total, start)
        for area_id, added in placed.rooms.items():
            _note_hour(by_room[area_id], added, start)

    # A day a meter went down does not count for it, so neither for what it
    # is in: its own room, and the room of the meter above. The total only
    # adds the meters at the top: one below is inside one of those already.
    by_energy = {meter.energy: meter for meter in taking_part}
    for meter in taking_part:
        went_down = series[meter.energy].went_down
        by_room[meter.area_id].went_down |= went_down
        if (parent := by_energy.get(part_of[meter.energy] or "")) is not None:
            by_room[parent.area_id].went_down |= went_down
        else:
            total.went_down |= went_down

    return total, by_room


def _part_of(users: list[Meter], taking_part: list[Meter]) -> dict[str, str | None]:
    """Return the meter each one taking part counts inside: the nearest one up."""
    with_number = {meter.energy for meter in taking_part}
    included_in = {meter.energy: meter.included_in for meter in users}
    return {
        meter.energy: nearest_up(included_in, meter.energy, with_number)
        for meter in taking_part
    }


def _note_hour(series: Series, added: Added, start: float) -> None:
    """Note an hour of a sum, when every meter in it had a number then."""
    if added.known and not added.at_least:
        series.watts[start] = added.value


def _devices(
    energy: EnergyMap,
    users: list[Meter],
    series: Mapping[str, Series],
    meters: Mapping[str, Answer],
    week: list[Day],
) -> dict[str, tuple[Answer, str | None]]:
    """Return what is always on per device, by the device it stands for.

    Its meters added up hour by hour. A meter that a meter above on the same
    device measures already counts once, like the outlets of a power strip
    that measures in all. A device with a meter that has no number has none
    either: that meter's reason is its reason.
    """

    def device_of(meter: Meter) -> str | None:
        return None if meter.device_id is None else energy.stands_for(meter.device_id)

    by_device: dict[str, list[Meter]] = defaultdict(list)
    for meter in users:
        if (device_id := device_of(meter)) is None or covered_on_its_device(
            energy,
            meter,
            lambda up: up.part_of_today,
            lambda up: up.energy in meters and meters[up.energy].watts is not None,
            device_of,
        ):
            continue
        by_device[device_id].append(meter)

    found: dict[str, tuple[Answer, str | None]] = {}
    for device_id, its_meters in by_device.items():
        area_id = its_meters[0].area_id
        if without := next(
            (
                meters[meter.energy]
                for meter in its_meters
                if meters[meter.energy].watts is None
            ),
            None,
        ):
            found[device_id] = (without, area_id)
            continue

        if len(its_meters) == 1:
            found[device_id] = (meters[its_meters[0].energy], area_id)
            continue

        found[device_id] = (
            judge(_summed(series[meter.energy] for meter in its_meters), week),
            area_id,
        )
    return found


# Meant to be on.


@callback
def async_meant_on(hass: HomeAssistant, energy: EnergyMap) -> frozenset[str]:
    """Return the devices meant to be on, by the device each stands for.

    The ones somebody said are meant to be on, and the ones Spook stops
    telling about: on its own skip list or with its label, and their child
    devices, the way Spook's skip list covers those.
    """
    settings = async_get_settings(hass)
    skipped = set(settings.excluded("device"))
    if (label_id := async_label_id(hass)) is not None:
        skipped |= async_carriers(hass, label_id).device_ids

    registry = dr.async_get(hass)
    for device_id in list(skipped):
        skipped.update(
            child.id
            for child in dr.async_entries_for_parent_device(registry, device_id)
        )

    return frozenset(
        energy.stands_for(device_id)
        for device_id in (*settings.always_on_meant, *skipped)
    )


# Asking the recorder, once a day.


@dataclass(frozen=True, slots=True)
class _Kept:
    """What the recorder said, and for which question."""

    key: tuple[Any, ...]
    rows: WeekRows
    #: Until when it holds, None for the rest of the day.
    until: datetime | None


class AlwaysOnRows:
    """The hours of the week, kept per local day.

    The lowest hours only change when a day completes. So the recorder is
    asked once a day: again after midnight once yesterday's last hour is
    compiled for every statistic that spoke yesterday, and every ten
    minutes until it is, up to six in the morning. Asked again when the
    energy settings are saved. A meter that changes, or a time zone, is
    another question, and so asked again too.

    One read at a time per question: who asks while it runs waits for the
    same read, and hears the same answer, or the same failure. A failure is
    never kept: the next ask reads again.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Keep nothing yet."""
        self.hass = hass
        self._kept: _Kept | None = None
        self._reading: dict[tuple[Any, ...], asyncio.Task[WeekRows | None]] = {}
        # Counts the times what was kept was forgotten. A read that started
        # before that answers its waiters, but is not kept.
        self._forgotten = 0
        self._unsubscribe: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self) -> None:
        """Forget what was kept when the energy settings are saved.

        And tick when what is meant to be on changes by Spook's skip list or
        its label: the same tick as somebody saying a device is meant on.
        """
        hass = self.hass
        self._unsubscribe = [
            async_dispatcher_connect(
                hass, SIGNAL_ENERGY_SETTINGS_SAVED, self.async_forget
            ),
            async_dispatcher_connect(
                hass, SIGNAL_EXCLUSIONS_CHANGED, self._async_skip_list_changed
            ),
            async_dispatcher_connect(
                hass, SIGNAL_EXCLUSION_LABEL_CHANGED, self._async_meant_on_changed
            ),
            hass.bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED,
                self._async_meant_on_changed,
                event_filter=self._spooks_label_moved,
            ),
            hass.bus.async_listen(
                lr.EVENT_LABEL_REGISTRY_UPDATED,
                self._async_meant_on_changed,
                event_filter=self._spooks_label_came_or_went,
            ),
        ]

    @callback
    def async_stop(self) -> None:
        """Stop, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        self.async_forget()
        for reading in self._reading.values():
            reading.cancel()
        self._reading = {}
        if self.hass.data.get(DATA_XRAY_ALWAYS_ON) is self:
            del self.hass.data[DATA_XRAY_ALWAYS_ON]

    @callback
    def _async_skip_list_changed(self, kind: ExclusionKind) -> None:
        """Tick for a device on Spook's skip list, or off it."""
        if kind == "device":
            self._async_meant_on_changed()

    @callback
    def _spooks_label_moved(
        self, event_data: dr.EventDeviceRegistryUpdatedData
    ) -> bool:
        """Return whether a device got Spook's label, or lost it."""
        if event_data["action"] != "update" or "labels" not in event_data["changes"]:
            return False
        if (label_id := async_label_id(self.hass)) is None:
            return False

        device = dr.async_get(self.hass).async_get(event_data["device_id"])
        had = label_id in event_data["changes"]["labels"]
        has = device is not None and label_id in device.labels
        return had != has

    @callback
    def _spooks_label_came_or_went(
        self, event_data: lr.EventLabelRegistryUpdatedData
    ) -> bool:
        """Return whether Spook's label was deleted, or made again.

        Deleted, it is no label of Spook's by the time its devices lose it,
        so those changes tell nothing: this does.
        """
        return event_data["action"] != "update" and (
            event_data["label_id"] == async_get_settings(self.hass).exclusion_label_id
        )

    @callback
    def _async_meant_on_changed(self, _: Event | str | None = None) -> None:
        """Tick: what is meant to be on may have changed, so the order too."""
        async_get_xray(self.hass).async_note_energy_changed(())

    @callback
    def async_forget(self) -> None:
        """Forget what was kept: the next ask asks the recorder."""
        self._kept = None
        self._forgotten += 1

    def _key(self, energy: EnergyMap, week: list[Day]) -> tuple[Any, ...]:
        """Return what makes one question: the day, the time zone, the meters."""
        return (week[-1].date, self.hass.config.time_zone, week_asks(energy))

    @callback
    def async_kept(self, energy: EnergyMap, week: list[Day]) -> WeekRows | None:
        """Return the hours of the week when they are kept, without asking."""
        kept = self._kept
        if kept is None or kept.key != self._key(energy, week):
            return None
        if kept.until is not None and dt_util.utcnow() >= kept.until:
            return None
        return kept.rows

    async def async_rows(self, energy: EnergyMap, week: list[Day]) -> WeekRows | None:
        """Return the hours of the week, None when the recorder cannot answer."""
        if (rows := self.async_kept(energy, week)) is not None:
            return rows

        # Shielded: a caller that stops waiting leaves the read to the others.
        return await asyncio.shield(self._async_reading(energy, week))

    @callback
    def async_kept_or_read(self, energy: EnergyMap, week: list[Day]) -> WeekRows | None:
        """Return the hours of the week when they are kept, else start reading.

        Never waits: for who answers in its own time, and uses the week once
        it is there.
        """
        if (rows := self.async_kept(energy, week)) is not None:
            return rows

        self._async_reading(energy, week)
        return None

    @callback
    def _async_reading(
        self, energy: EnergyMap, week: list[Day]
    ) -> asyncio.Task[WeekRows | None]:
        """Return the read of the week under way, started when there is none."""
        key = (*self._key(energy, week), self._forgotten)
        # A read that is done is no read under way, even before its done
        # callback took it out: it may have ended without the loop turning.
        if (reading := self._reading.get(key)) is not None and not reading.done():
            return reading

        reading = self.hass.async_create_background_task(
            self._async_read(key, week_asks(energy), week),
            "Spook reads the week for X-ray's always on",
        )
        self._reading[key] = reading

        @callback
        def _async_done(_reading: asyncio.Task[WeekRows | None]) -> None:
            if self._reading.get(key) is reading:
                del self._reading[key]

        reading.add_done_callback(_async_done)
        return reading

    async def _async_read(
        self,
        key: tuple[Any, ...],
        asks: tuple[frozenset[str], frozenset[str]],
        week: list[Day],
    ) -> WeekRows | None:
        """Ask the recorder for the week, and keep a good answer for the day."""
        if not recorder_can_answer(self.hass):
            return None

        now = dt_util.utcnow()
        try:
            rows = await async_ask_in_time(
                self.hass, week_rows, self.hass, asks, week, now
            )
        except RecorderDidNotAnswer:
            return None

        # Forgotten while it read: it answers who waited, and is not kept.
        if key[-1] == self._forgotten:
            waited = now.timestamp() >= week[-1].end + _WAIT_FOR_LATE.total_seconds()
            self._kept = _Kept(
                key=key[:-1],
                rows=rows,
                until=None if rows.complete or waited else now + _KEEP_UNFINISHED,
            )
        return rows


@callback
def async_get_always_on_rows(hass: HomeAssistant) -> AlwaysOnRows:
    """Return the kept hours of the week, stopped with Spook's tools."""
    if (kept := hass.data.get(DATA_XRAY_ALWAYS_ON)) is None:
        kept = hass.data[DATA_XRAY_ALWAYS_ON] = AlwaysOnRows(hass)
        kept.async_start()
        async_on_put_away(hass, kept.async_stop)
    return kept


async def async_always_on(hass: HomeAssistant, energy: EnergyMap) -> AlwaysOn:
    """Return what is always on, asking the recorder at most once a day."""
    week = week_before(dt_util.as_local(dt_util.utcnow()).date())
    rows = (
        await async_get_always_on_rows(hass).async_rows(energy, week)
        if energy.set_up
        else None
    )
    return always_on(energy, rows, week)


@callback
def async_always_on_kwh_today(
    hass: HomeAssistant, energy: EnergyMap, since: datetime
) -> float | None:
    """Return what always on came to since midnight, in kWh.

    `since` is the midnight Today reports, so both speak of one day, even
    when midnight passed while Today was read. Its watts, from the week
    before that day, times the hours since it, up to the day's end. None
    when the home has no number, and while the week is not read yet: today
    never waits for it. Then the read starts, so a later ask has it.
    """
    if not energy.set_up:
        return None

    day = dt_util.as_local(since).date()
    week = week_before(day)
    rows = async_get_always_on_rows(hass).async_kept_or_read(energy, week)
    if rows is None:
        return None

    found = always_on(energy, rows, week)
    if found.home.watts is None:
        return None

    end = min(dt_util.utcnow(), dt_util.start_of_local_day(day + timedelta(days=1)))
    # In UTC: two times of one time zone subtract by the clock on the wall,
    # which makes the day the clocks go back 24 hours instead of 25.
    hours = (dt_util.as_utc(end) - dt_util.as_utc(since)).total_seconds() / 3600
    return round(found.home.watts * hours / 1000, 3)


def always_on_answer(
    energy: EnergyMap, found: AlwaysOn, meant_on: frozenset[str]
) -> dict[str, Any]:
    """Return what is always on the way the websocket command sends it."""
    without_number = [
        {
            "device": (energy.stands_for(meter.device_id) if meter.device_id else None),
            "statistic": meter.energy,
            "reason": answer.reason,
        }
        for meter in _users(energy)
        if (answer := found.meters.get(meter.energy)) is not None
        and answer.watts is None
    ]
    home, placed = found.home.watts, found.placed.watts
    not_placed = (
        None if home is None or placed is None else round(max(home - placed, 0.0), 1)
    )

    rooms = sorted(
        found.rooms.items(),
        key=lambda item: (item[1][0].watts is None, -(item[1][0].watts or 0.0)),
    )
    # Always on goes by the energy statistics, like Today.
    estimated = estimated_devices(energy, KIND_ENERGY)
    devices = sorted(
        found.devices.items(),
        key=lambda item: (
            item[0] in meant_on,
            item[1][0].watts is None,
            -(item[1][0].watts or 0.0),
            item[0],
        ),
    )
    return {
        "set_up": found.set_up,
        "statistics": found.statistics,
        "days": [day.date.isoformat() for day in found.week],
        "home": found.home.as_dict(),
        "home_missing": sorted(found.home_missing),
        "placed": _rounded(placed, 1),
        "not_placed": not_placed,
        "part_missing": bool(without_number),
        "without_number": without_number,
        "rooms": [
            {"area": area_id, **answer.as_dict(), "part_missing": part_missing}
            for area_id, (answer, part_missing) in rooms
        ],
        "devices": [
            {
                "device": device_id,
                "area": area_id,
                **answer.as_dict(),
                "meant_on": device_id in meant_on,
                "estimated": device_id in estimated,
            }
            for device_id, (answer, area_id) in devices
        ],
    }

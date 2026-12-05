"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
import math
from statistics import median
from typing import TYPE_CHECKING, Any, Final, override

import probatio
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder import DOMAIN
from homeassistant.components.recorder.statistics import (
    UNIT_CLASS_TO_UNIT_CONVERTER,
    get_display_unit,
    get_last_statistics,
    get_metadata,
    statistics_during_period,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ....dashboard_tools import fingerprint
from ....energy_tools import on_dashboard
from ....llm_tools import AbstractSpookTool, error
from ....recorder_questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from ....statistics_fixing import async_adjust_sum

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

#: The adjustment that takes a jump out: its hour gets the typical change.
UNDO_JUMP: Final = "undo_jump"

#: How many days are looked at when none are asked for.
DEFAULT_DAYS: Final = 30

#: How many jumps are listed when no limit is asked for, and at most.
DEFAULT_JUMPS: Final = 10
MAX_JUMPS: Final = 50

_HOUR: Final = timedelta(hours=1)
_FIVE_MINUTES: Final = timedelta(minutes=5)

#: One adjustment at a time. Two confirms of the same preview would both
#: read the hour before either adjustment landed, and adjust it twice.
_ONE_ADJUSTMENT_AT_A_TIME: HassKey[asyncio.Lock] = HassKey(
    "spook_one_statistics_adjustment_at_a_time"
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

    return {
        **statistic,
        "hours": _changes(hass, statistic_id, start, end, "hour"),
        # The recorder keeps these for days only, so often for part of it.
        "five_minutes": _changes(hass, statistic_id, start, end, "5minute"),
    }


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
    hours = _changes(
        hass, statistic_id, hour - timedelta(days=days), hour + _HOUR, "hour"
    )
    this_hour = (
        hours.pop() if hours and hours[-1]["start"] == hour.timestamp() else None
    )

    five_minutes = None
    if start_time != hour:
        rows = _changes(
            hass, statistic_id, start_time, start_time + _FIVE_MINUTES, "5minute"
        )
        five_minutes = rows[0] if rows else None

    latest = get_last_statistics(
        hass, 1, statistic_id, convert_units=True, types={"sum"}
    )
    return {
        **statistic,
        "before": [row["change"] for row in hours if row["change"] is not None],
        "hour": this_hour,
        "five_minutes": five_minutes,
        "latest_sum": (latest.get(statistic_id) or [{}])[0].get("sum"),
    }


async def _async_ask(
    hass: HomeAssistant, job: Callable[..., Any], *args: Any
) -> dict[str, Any] | str | None:
    """Ask the recorder; return its answer, or why Spook could not ask."""
    if not recorder_can_answer(hass):
        return (
            "Spook could not look: the recorder is not ready, or is migrating "
            "its database. Nothing was changed. Ask again in a while."
        )
    try:
        return await async_ask_in_time(hass, partial(job, hass, *args))
    except RecorderDidNotAnswer as reason:
        return f"Spook could not look: {reason}. Nothing was changed."
    except SQLAlchemyError as failure:
        return (
            "Spook could not look: the database refused the question "
            f"({type(failure).__name__}). Nothing was changed."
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


def _jumps(statistic: dict[str, Any], limit: int) -> dict[str, Any]:
    """Return the hours that changed most, set against the typical hour."""
    hours = [row for row in statistic["hours"] if row["change"] is not None]
    if not hours:
        return {"total_hours": 0, "jumps": []}

    typical = median(row["change"] for row in hours)

    # Per hour, the five minutes that changed most, where those are kept.
    busiest: dict[float, dict[str, Any]] = {}
    for row in statistic["five_minutes"]:
        if row["change"] is None:
            continue
        hour = row["start"] - row["start"] % 3600
        if hour not in busiest or abs(row["change"]) > abs(busiest[hour]["change"]):
            busiest[hour] = row

    # Away from typical either way: a meter that dropped is as wrong as one
    # that leapt.
    ranked = sorted(hours, key=lambda row: abs(row["change"] - typical), reverse=True)
    jumps: list[dict[str, Any]] = []
    for row in ranked[:limit]:
        jump: dict[str, Any] = {
            "start": _moment(row["start"]),
            "change": _number(row["change"]),
            "times_typical": (round(row["change"] / typical, 1) if typical else None),
        }
        if (five := busiest.get(row["start"])) is not None:
            jump["five_minute_start"] = _moment(five["start"])
            jump["five_minute_change"] = _number(five["change"])
        jumps.append(jump)

    return {
        "total_hours": len(hours),
        "typical_change": _number(typical),
        "jumps": jumps,
    }


def _in_display_unit(
    statistic: dict[str, Any], adjustment: float, unit: str | None
) -> float | str:
    """Return the adjustment in the unit the statistic is shown in, or why not.

    The same units the websocket command takes: the statistic's own, or
    one its unit converter knows.
    """
    display_unit = statistic["unit"]
    if unit == display_unit:
        return adjustment

    converter = UNIT_CLASS_TO_UNIT_CONVERTER.get(statistic["unit_class"])
    if (
        converter is None
        or statistic["statistic_unit"] not in converter.VALID_UNITS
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
        if self.seen["before"]:
            described["typical_change"] = _number(median(self.seen["before"]))
        if (latest := self.seen["latest_sum"]) is not None:
            described["latest_sum"] = {
                "before": _number(latest),
                "after": _number(latest + self.shown),
            }
        return described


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
    if start_time.minute and (
        seen["five_minutes"] is None or seen["five_minutes"]["change"] is None
    ):
        return (
            f"The five-minute statistics of {start_time.isoformat()} are not "
            "kept any more. Start from the hour instead. Nothing was changed."
        )
    return None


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
    elif not seen["before"]:
        return (
            "There are no hours before it to tell what is typical. Give the "
            "adjustment as a number. Nothing was changed."
        )
    else:
        # The hour gets the typical change, also when the adjustment starts
        # at its five minutes: that is the hour the dashboard shows.
        adjustment = median(seen["before"]) - seen["hour"]["change"]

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
    title = "Adjust a statistic"
    description = (
        "Find and fix a jump in the long-term statistics of a meter, like an "
        "energy, gas or water sensor that reset, or reported a wrong value "
        "once, so a day on the energy dashboard shows thousands of kWh. The "
        "Adjust sum of Home Assistant's Developer tools, Statistics. With "
        "only statistic_id it changes nothing: it returns the hours that "
        "changed most over the last days, furthest from typical first, each "
        "with its start, its change in the statistic's unit, how many times "
        "the typical hourly change (the median) it is, and the five minutes "
        "within it that changed most where those are still kept. With "
        "start_time and adjustment it previews: the change in that hour and "
        "the sum from then on, before and after, and a confirm token. "
        "Adjustment 'undo_jump' gives that hour the typical change of the "
        "days before it, so nobody has to work it out. Start from the "
        "five_minute_start when there is one, or the five-minute graph keeps "
        "the jump. This rewrites the statistics the energy dashboard and "
        "statistics graphs read, for good: the only undo is adjusting back. "
        "Show the preview to the person. Only after they agree, call again "
        "with confirm set to that token. It refuses when the hour changed "
        "since. Refused for a statistic without a sum, like a temperature."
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
        return ToolResult(
            data={
                "action": "nothing_changed",
                "statistic_id": statistic_id,
                "unit": statistic["unit"],
                "from": start.isoformat(),
                "to": end.isoformat(),
                **found,
                "next": (
                    "Show the person the jumps. For one they say is wrong, "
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
            on_dashboard((await async_get_manager(hass)).data or {}).get(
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

        if (
            failure := await async_adjust_sum(
                hass,
                planned.statistic_id,
                planned.start_time,
                planned.adjustment,
                planned.unit,
            )
        ) is not None:
            return error(failure)

        return await self._async_read_back(hass, planned, described)

    async def _async_read_back(
        self, hass: HomeAssistant, planned: _Adjustment, described: dict[str, Any]
    ) -> ToolResult:
        """Read the hour again, and say whether it is what the preview said."""
        after = await _async_ask(
            hass, _read_moment, planned.statistic_id, planned.start_time, planned.days
        )
        if isinstance(after, str):
            return error(f"The recorder said the adjustment was done, and then {after}")

        change = ((after or {}).get("hour") or {}).get("change")
        expected = planned.seen["hour"]["change"] + planned.shown
        if change is None or not math.isclose(
            change, expected, rel_tol=1e-6, abs_tol=1e-6
        ):
            return error(
                "The recorder said the adjustment was done, but the hour does "
                f"not show it: its change is {_number(change)}, not "
                f"{_number(expected)}. It may still land. Ask again without "
                "confirm in a minute to see, and do not confirm again before."
            )

        return ToolResult(
            data={
                "action": "adjusted",
                **described,
                "next": (
                    "The sums from that moment on are adjusted. The energy "
                    "dashboard shows it the next time it loads. To undo, "
                    "adjust the same moment by the opposite amount."
                ),
            }
        )

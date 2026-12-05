"""Spook - Your homie. Fixing broken long-term statistics, after showing it.

Two tools, `spook__clear_statistics` and `spook__change_statistics_unit`,
in two steps each, like removing a device. The first call shows the
statistics, their problem, what the database holds of them, and what uses
them: the energy dashboard by statistic ID, every other place by entity ID,
found by the same usage finding as `spook__find_usages`. It hands over a
confirm token, a fingerprint of all of that. The second call works it out
again, and only acts when the fingerprint is still the same.

Only the fixes Home Assistant's Statistics page offers, for the problem its
own check reports, and through the recorder's own writers:

- Clearing, for a statistic whose entity is gone, is no longer recorded,
  lost its state class, or changed its mean type or its unit. A statistic
  without a state only once the orphaned statistics repair would report
  it: Home Assistant does not know it, and it has looked abandoned for a
  while. Judged by the same readers and the same wait as that repair, so
  the two never disagree.
- The unit, only when it changed to one the old statistics cannot be
  converted from. The statistics take the unit the entity reports now, and
  their values stay as they are, like the Statistics page does it. Home
  Assistant only reports this problem for units it cannot convert, so
  there is never anything to convert.

`spook__adjust_statistic` adjusts the sum of a meter from one moment on,
the Adjust sum of Home Assistant's Settings, Tools, through the same
recorder task. It has its own preview and token, of the hour it changes.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.recorder.statistics import (
    async_update_statistics_metadata,
)
from homeassistant.components.recorder.tasks import SynchronizeTask
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import get_instance

from .dashboard_tools import fingerprint
from .energy_tools import on_dashboard
from .helper_writing import async_used_by
from .house_recorder import (
    async_statistics_held,
    async_validate_statistics,
    problems_by_kind,
    without_state,
)
from .recorder_questions import RecorderDidNotAnswer, recorder_can_answer
from .statistics_sources import async_known_to_home_assistant, async_settled_among
from .usage_finding import dashboards_not_read

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

#: The problems the Statistics page offers to clear the statistics for.
CLEARABLE: Final = frozenset(
    {
        "entity_no_longer_recorded",
        "mean_type_changed",
        "no_state",
        "state_class_removed",
        "units_changed",
    }
)

#: The one problem the Statistics page offers to set the unit for.
UNITS_CHANGED: Final = "units_changed"

#: How long the recorder gets to say a fix landed. The same the Statistics
#: page gives it.
FIX_TAKES_AT_MOST: Final = 10

#: Why a confirm is refused: the house moved on since the preview.
NOT_WHAT_WAS_SHOWN: Final = (
    "This is not what the preview with this confirm token showed: a problem, "
    "or a place using one of the statistics, was added, changed or fixed "
    "since, or the token is of another preview. Nothing was changed. Ask "
    "again without confirm, show the person that preview, and confirm with "
    "its token."
)


@dataclass(slots=True)
class StatisticsLook:
    """Some statistics, their problems, and what uses them, at one moment."""

    statistic_ids: list[str]
    #: Per statistic ID, the problems Home Assistant reports for it, each
    #: with its kind.
    problems: dict[str, list[JsonObjectType]] = field(default_factory=dict)
    #: The statistics without a state that have looked abandoned long enough.
    abandoned: set[str] = field(default_factory=set)
    #: Per statistic ID, its unit, rows and time span in the database.
    held: dict[str, JsonObjectType] = field(default_factory=dict)
    #: Per statistic ID, where the energy dashboard uses it.
    energy: dict[str, list[str]] = field(default_factory=dict)
    #: Every place that uses one of them, once per statistic it uses.
    used_by: list[dict[str, str]] = field(default_factory=list)
    #: The URL paths of the dashboards that would not load, so were not read.
    unreadable_dashboards: list[str] = field(default_factory=list)

    def kinds(self, statistic_id: str) -> set[str]:
        """Return the kinds of problem Home Assistant reports for a statistic."""
        return {problem["kind"] for problem in self.problems.get(statistic_id, [])}

    def problem(self, statistic_id: str, kind: str) -> JsonObjectType | None:
        """Return the problem of this kind a statistic has, if it has one."""
        return next(
            (
                problem
                for problem in self.problems.get(statistic_id, [])
                if problem["kind"] == kind
            ),
            None,
        )

    def token(self, *what: Any) -> str:
        """Return the confirm token: everything the preview shows, in short.

        The unit each statistic is stored in, and every place using one as
        it was shown, name and all. Not the rows the database holds, nor the
        time they span: those change every five minutes for a statistic that
        is still being made, and the nightly purge takes old ones, for a fix
        that is still the same.
        """
        return fingerprint(
            [
                list(what),
                sorted(self.statistic_ids),
                {
                    statistic_id: self.problems.get(statistic_id, [])
                    for statistic_id in self.statistic_ids
                },
                {
                    statistic_id: [
                        statistic_id in self.held,
                        (self.held.get(statistic_id) or {}).get("unit"),
                    ]
                    for statistic_id in self.statistic_ids
                },
                self.energy,
                sorted(fingerprint(usage) for usage in self.used_by),
                self.unreadable_dashboards,
            ]
        )

    def as_dict(self) -> JsonObjectType:
        """Return it the way a tool hands it over."""
        statistics: list[JsonObjectType] = []
        for statistic_id in self.statistic_ids:
            row: JsonObjectType = {
                "statistic_id": statistic_id,
                "problems": self.problems.get(statistic_id, []),
            }
            row.update(self.held.get(statistic_id) or {"in_database": False})
            if places := self.energy.get(statistic_id):
                row["on_energy_dashboard"] = places
            statistics.append(row)

        data: JsonObjectType = {
            "statistics": statistics,
            "used_by_total": len(self.used_by),
            "used_by": list(self.used_by),
        }
        if self.unreadable_dashboards:
            data["not_looked_at"] = list(
                dashboards_not_read(set(self.unreadable_dashboards))
            )
        return data


async def async_look(hass: HomeAssistant, statistic_ids: list[str]) -> StatisticsLook:
    """Return these statistics, their problems, and what uses them.

    Home Assistant's check is the last thing awaited. What it found is
    worked out without awaiting anything after it, so a confirm decides and
    acts on the answer of that moment, and nothing can change in between.

    Raises `RecorderDidNotAnswer` when the recorder did not answer in time.
    """
    look = StatisticsLook(statistic_ids=sorted(set(statistic_ids)))
    wanted = set(look.statistic_ids)

    unreadable: set[str] = set()
    look.used_by = await async_used_by(
        hass, look.statistic_ids, unreadable_dashboards=unreadable
    )
    look.unreadable_dashboards = sorted(unreadable)

    energy = await async_get_manager(hass)
    look.held = await async_statistics_held(hass, look.statistic_ids)

    # Asked ahead for all of them, whether they turn out to lack a state or
    # not: asked after the check, it would await once more.
    known = await async_known_to_home_assistant(hass, wanted)

    validation = await async_validate_statistics(hass)

    # The energy settings are kept in memory, so read now, right after the
    # check: a meter put on the energy dashboard while Spook looked is
    # shown all the same.
    dashboard = on_dashboard(energy.data or {})
    look.energy = {
        statistic_id: sorted(dashboard[statistic_id])
        for statistic_id in look.statistic_ids
        if statistic_id in dashboard
    }

    # The registry is read without awaiting, so read again now: an entity
    # registered while Spook looked is known all the same.
    known |= wanted & set(er.async_get(hass).entities)

    for kind, rows in problems_by_kind(validation, known).items():
        for row in rows:
            if (statistic_id := row["statistic_id"]) in wanted:
                look.problems.setdefault(statistic_id, []).append(
                    {"kind": kind}
                    | {k: v for k, v in row.items() if k != "statistic_id"}
                )

    # The order of the kinds follows the whole house, not this statistic:
    # sorted, an unrelated statistic gaining a problem leaves the token be.
    for problems in look.problems.values():
        problems.sort(key=lambda problem: problem["kind"])

    # The same wait the orphaned statistics repair has, on this same answer.
    look.abandoned = async_settled_among(
        hass, (without_state(validation) & wanted) - known, wanted
    )
    return look


async def async_look_in_time(
    hass: HomeAssistant, statistic_ids: list[str], nothing_done: str
) -> StatisticsLook | str:
    """Return the look at these statistics, or why Spook could not look.

    `nothing_done` says nothing changed, in the words of the fix.
    """
    if not recorder_can_answer(hass):
        return (
            "Spook could not look: the recorder is not ready, or is migrating "
            f"its database. {nothing_done} Ask again in a while."
        )

    try:
        return await async_look(hass, statistic_ids)
    except RecorderDidNotAnswer as reason:
        return f"Spook could not look: {reason}. {nothing_done}"
    except SQLAlchemyError as failure:
        return (
            "Spook could not look: the database refused the question "
            f"({type(failure).__name__}). {nothing_done}"
        )


def no_problem(statistic_id: str) -> str:
    """Return why a statistic without a problem is not fixed here."""
    return (
        f"Home Assistant's check finds no problem with {statistic_id}, or "
        "there are no statistics by that ID. Only a statistic with a problem "
        "is fixed here: spook__statistics_problems lists them."
    )


def clear_refusal(look: StatisticsLook, statistic_id: str) -> str | None:
    """Return why the statistics of this ID may not be cleared, None if they may."""
    kinds = look.kinds(statistic_id)
    if not kinds:
        return no_problem(statistic_id)

    if not kinds & CLEARABLE:
        return (
            f"The problem of {statistic_id} ({', '.join(sorted(kinds))}) is not "
            "one the Statistics page offers to clear the statistics for."
        )

    no_state = look.problem(statistic_id, "no_state")
    if no_state is None:
        return None

    if no_state.get("known_to_home_assistant"):
        return (
            f"Home Assistant still knows {statistic_id}: its entity is "
            "disabled or not set up yet, or an integration imports its "
            "statistics. Its history is waiting, not abandoned, and is never "
            "cleared here."
        )

    if statistic_id not in look.abandoned:
        return (
            f"{statistic_id} has looked abandoned for less than a quarter of "
            "an hour. A sensor can be away briefly, like during a restart or "
            "a reload. Ask again later."
        )
    return None


def unit_refusal(look: StatisticsLook, statistic_id: str) -> str | None:
    """Return why the unit of a statistic may not be set, None if it may."""
    kinds = look.kinds(statistic_id)
    if not kinds:
        return no_problem(statistic_id)

    if UNITS_CHANGED not in kinds:
        refusal = (
            f"Setting the unit only fixes a unit that changed, and the problem "
            f"of {statistic_id} is {', '.join(sorted(kinds))}."
        )
        # Only point at clearing where clearing would take it.
        if kinds & CLEARABLE:
            return f"{refusal} spook__clear_statistics clears statistics with that problem."
        return (
            f"{refusal} Clearing does not fix that either: its fix is in "
            "Home Assistant's settings, like recording the entity again."
        )
    return None


async def _async_landed(
    hass: HomeAssistant,
    start: Callable[[Callable[[], None]], None],
    what: str,
    *,
    look_again: str = "Ask spook__statistics_problems again in a minute to see.",
) -> str | None:
    """Start a fix in the recorder; return why it is not known to have landed.

    Queued rather than done: the recorder takes the work on its own thread,
    and says when it has landed. Saying it is done before that would be a
    guess, and a recorder that is stuck would look like a job well done.
    """
    landed = asyncio.Event()

    def _done() -> None:
        """Say so from the recorder's thread."""
        hass.loop.call_soon_threadsafe(landed.set)

    start(_done)

    try:
        async with asyncio.timeout(FIX_TAKES_AT_MOST):
            await landed.wait()
    except TimeoutError:
        return (
            f"Spook asked the recorder to {what}, and it did not say it was "
            f"done within {FIX_TAKES_AT_MOST} seconds. It may still land, or it "
            f"may have failed. {look_again}"
        )
    return None


async def async_clear(hass: HomeAssistant, statistic_ids: list[str]) -> str | None:
    """Clear the statistics, the way the Statistics page does.

    Returns why it is not known to be done, None once it is.
    """

    def _start(on_done: Callable[[], None]) -> None:
        get_instance(hass).async_clear_statistics(statistic_ids, on_done=on_done)

    return await _async_landed(hass, _start, "clear them")


async def async_set_unit(
    hass: HomeAssistant, statistic_id: str, unit: str | None, unit_class: str | None
) -> str | None:
    """Give the statistics a new unit, values as they are, like the Statistics page.

    Returns why it is not known to be done, None once it is.
    """

    def _start(on_done: Callable[[], None]) -> None:
        async_update_statistics_metadata(
            hass,
            statistic_id,
            new_unit_class=unit_class,
            new_unit_of_measurement=unit,
            on_done=on_done,
        )

    try:
        return await _async_landed(hass, _start, "change the unit")
    except HomeAssistantError as err:
        return f"Home Assistant did not take the unit: {err}. Nothing was changed."


@callback
def async_queue_adjustment(
    hass: HomeAssistant,
    statistic_id: str,
    start_time: datetime,
    adjustment: float,
    unit: str | None,
) -> asyncio.Future[None]:
    """Have the recorder adjust the sum from a moment on, like Settings, Tools does.

    Returns what is done once the recorder has done it, also when that is
    after anybody stopped waiting for it.
    """
    instance = get_instance(hass)

    # The websocket command lets a statistic without a unit be adjusted with
    # None, which the recorder's typing does not say.
    instance.async_adjust_statistics(
        statistic_id,
        start_time,
        adjustment,
        unit,  # type: ignore[arg-type]
    )

    # The adjustment does not say when it is done. The recorder works its
    # queue in order, one task at a time, so a task queued behind it runs
    # once it is done. Always queued: the recorder can have taken the
    # adjustment off its queue already while it still works on it, and an
    # empty queue says nothing about that.
    landing: asyncio.Future[None] = hass.loop.create_future()
    instance.queue_task(SynchronizeTask(landing))
    return landing


async def async_adjust_landed(
    hass: HomeAssistant, landing: asyncio.Future[None]
) -> str | None:
    """Wait a while for an adjustment the recorder was asked for.

    Returns why it is not known to be done, None once it is.
    """

    def _start(on_done: Callable[[], None]) -> None:
        landing.add_done_callback(lambda _: on_done())

    return await _async_landed(
        hass,
        _start,
        "adjust the sum",
        look_again=(
            "Ask spook__adjust_statistic again without confirm in a minute to see."
        ),
    )

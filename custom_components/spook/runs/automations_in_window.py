"""Spook - Your homie. What automations did in a window, and what stopped them.

For `why_not`, and for the editor, which asks it of one automation.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
import json
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import or_, select

from homeassistant.components.automation import (
    DOMAIN as AUTOMATION_DOMAIN,
    EVENT_AUTOMATION_TRIGGERED,
)
from homeassistant.components.recorder.db_schema import (
    EventData,
    Events,
    EventTypes,
    States,
)
from homeassistant.components.trace.const import DEFAULT_STORED_TRACES
from homeassistant.const import ATTR_ENTITY_ID, STATE_OFF
from homeassistant.core import valid_entity_id
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.util import dt as dt_util
from homeassistant.util.json import json_loads_object

from ..references.attribute_checking import recorder_metadata_ids
from .arguments import as_time, spoken_time
from .calls import as_list
from .investigation import (
    FROM_CONFIGURATION,
    FROM_LIVE_STATE,
    FROM_RECORDER_EVENT,
    FROM_RECORDER_STATE,
    FROM_TRACE,
    Investigation,
    WhyError,
    moment_of,
    name_of,
    steps_of,
)
from .words import (
    condition_said_no,
    describe_reached,
    describe_trigger,
    make_finding,
    platform_of,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# How many states of one entity `why_not` reads in a window. A sensor can
# change every few seconds; a summary of the first this many does the job.
_STATES_PER_WINDOW: Final = 2000

# How many runs of the automations `why_not` reads in a window.
_RUNS_PER_WINDOW: Final = 5000


@dataclass(slots=True)
class _History:
    """What an entity did in a window, as the recorder kept it."""

    before: str | None
    changes: list[tuple[datetime, str | None]]
    # Until when it is known: the end of the window, or, when there were
    # more states than were read, the first one that was not.
    read_until: datetime
    complete: bool

    def state_at(self, moment: datetime) -> str | None:
        """Return the state at a moment, None when that is past what was read.

        A cut history ends at the first row not read, which can be a change
        right at that moment: that moment is not known either. A whole one
        is known up to and with the end of the window.
        """
        if moment > self.read_until or (
            not self.complete and moment == self.read_until
        ):
            return None
        state = self.before
        for when, changed in self.changes:
            if when > moment:
                break
            state = changed
        return state

    def periods(
        self, start: datetime, end: datetime
    ) -> list[tuple[str | None, datetime, datetime]]:
        """Return the stretches of one state each, from start to end.

        What comes after what was read is a stretch of None: not known.
        """
        stretches: list[tuple[str | None, datetime, datetime]] = []
        state, since = self.before, start
        for when, changed in self.changes:
            if changed == state:
                continue
            if when > since:
                stretches.append((state, since, when))
            state, since = changed, max(when, start)

        known_until = min(end, self.read_until)
        stretches.append((state, since, known_until))
        if known_until < end:
            stretches.append((None, known_until, end))
        return stretches

    def distinct_changes(self) -> list[tuple[datetime, str | None]]:
        """Return the changes, without the writes that kept the same state."""
        distinct: list[tuple[datetime, str | None]] = []
        state = self.before
        for when, changed in self.changes:
            if changed != state:
                distinct.append((when, changed))
                state = changed
        return distinct


def _history(session: Session, metadata_id: int, start: float, end: float) -> _History:
    """Return what one entity did in a window, and its state before it."""
    before = session.execute(
        select(States.state)
        .where(States.metadata_id == metadata_id, States.last_updated_ts < start)
        .order_by(States.last_updated_ts.desc())
        .limit(1)
    ).scalar()
    rows = session.execute(
        select(States.last_updated_ts, States.state)
        .where(
            States.metadata_id == metadata_id,
            States.last_updated_ts >= start,
            States.last_updated_ts <= end,
        )
        .order_by(States.last_updated_ts)
        .limit(_STATES_PER_WINDOW + 1)
    ).all()
    complete = len(rows) <= _STATES_PER_WINDOW
    return _History(
        before=before,
        changes=[
            (dt_util.utc_from_timestamp(updated), state)
            for updated, state in rows[:_STATES_PER_WINDOW]
        ],
        read_until=dt_util.utc_from_timestamp(
            end if complete else rows[_STATES_PER_WINDOW][0]
        ),
        complete=complete,
    )


@dataclass(slots=True)
class RecordedRun:
    """A run of an automation the recorder saw start its actions."""

    when: datetime
    # The run its trace is of. None for an automation without an id, which
    # keeps no traces.
    run_id: str | None


def _runs_in_window(
    session: Session, automation_ids: list[str], start: float, end: float
) -> tuple[dict[str, list[RecordedRun]], bool]:
    """Return the runs each automation started its actions in, in a window.

    And whether that is all of them: there can be more than are read.
    """
    runs: dict[str, list[RecordedRun]] = {entity_id: [] for entity_id in automation_ids}
    if not automation_ids:
        return runs, True

    # Narrowed in the query by the text of the event data, then checked for
    # real: an underscore in an entity ID matches any character there.
    rows = session.execute(
        select(Events.time_fired_ts, EventData.shared_data)
        .join(EventTypes, Events.event_type_id == EventTypes.event_type_id)
        .join(EventData, Events.data_id == EventData.data_id)
        .where(
            EventTypes.event_type == EVENT_AUTOMATION_TRIGGERED,
            Events.time_fired_ts >= start,
            Events.time_fired_ts <= end,
            or_(
                *(
                    EventData.shared_data.like(f'%"entity_id":{json.dumps(entity_id)}%')
                    for entity_id in automation_ids
                )
            ),
        )
        .order_by(Events.time_fired_ts)
        .limit(_RUNS_PER_WINDOW + 1)
    ).all()

    complete = len(rows) <= _RUNS_PER_WINDOW
    for fired, shared_data in rows[:_RUNS_PER_WINDOW]:
        try:
            data = json_loads_object(shared_data or "{}")
        except ValueError:
            continue
        if (entity_id := data.get(ATTR_ENTITY_ID)) in runs:
            run_id = data.get("run_id")
            runs[entity_id].append(
                RecordedRun(
                    when=dt_util.utc_from_timestamp(fired),
                    run_id=run_id if isinstance(run_id, str) else None,
                )
            )
    return runs, complete


def _read_window(
    hass: HomeAssistant,
    entity_ids: list[str],
    automation_ids: list[str],
    start: float,
    end: float,
) -> tuple[dict[str, _History], tuple[dict[str, list[RecordedRun]], bool]]:
    """Return what entities did in a window, and when automations ran.

    Runs in the recorder's threads, as one job in one session. A run is the
    event an automation fires once its conditions passed and its actions
    start: a run its conditions turned down is not one.
    """
    with session_scope(hass=hass, read_only=True) as session:
        metadata_ids = recorder_metadata_ids(
            session, entity_ids, get_instance(hass).max_bind_vars
        )
        histories = {
            entity_id: _history(session, metadata_id, start, end)
            for metadata_id, entity_id in metadata_ids.items()
        }
        return histories, _runs_in_window(session, automation_ids, start, end)


class AutomationsInWindow(Investigation):
    """Looks at what automations did in a window, and what stopped them.

    Whoever asks says what a run that went ahead means to them: `why_not`
    asks what it did to one entity.
    """

    def __init__(self, hass: HomeAssistant, start: datetime, end: datetime) -> None:
        """Start, for a window."""
        super().__init__(hass)
        self.start = start
        self.end = end
        self.histories: dict[str, _History] = {}
        self.runs: dict[str, list[RecordedRun]] | None = None
        self.runs_complete = True

    def keep_to_what_is_kept(self) -> None:
        """Start the window where the recorder starts, when it asks for more.

        Raises when nothing of the window is left then.
        """
        if (keep_days := self.keep_days) is None or self.start >= (
            kept_from := dt_util.utcnow() - timedelta(days=keep_days)
        ):
            return

        if self.end <= kept_from:
            msg = (
                f"The recorder keeps {keep_days} days, from {as_time(kept_from)}. "
                "The whole window is before that, and what it does not keep "
                "cannot be looked at."
            )
            raise WhyError(msg, "not_kept")

        self.start = kept_from
        self.note(
            "window_cut",
            f"The recorder keeps {keep_days} days, so the window starts at "
            f"{as_time(kept_from)}.",
        )

    async def async_read(self, automations: list[Any], *also: str) -> None:
        """Read the histories and the runs in the window, all in one go."""
        await self.async_start()

        watched: set[str] = set()
        for automation in automations:
            for trigger in self.triggers_of(automation):
                if platform_of(trigger) in ("state", "numeric_state"):
                    watched.update(
                        entity
                        for entity in as_list(trigger.get(ATTR_ENTITY_ID))
                        if isinstance(entity, str) and valid_entity_id(entity)
                    )

        automation_ids = [automation.entity_id for automation in automations]
        answer = await self.async_ask(
            _read_window,
            sorted({*also, *automation_ids, *watched}),
            automation_ids,
            self.start.timestamp(),
            self.end.timestamp(),
        )
        if answer is not None:
            self.histories, (self.runs, self.runs_complete) = answer

    def triggers_of(self, automation: Any) -> list[dict[str, Any]]:
        """Return the triggers of an automation, as written."""
        return configured_triggers(automation)

    def traces_of(self, automation: Any) -> list[BaseTrace]:
        """Return the stored traces of an automation, in any order."""
        return self.traces.get(f"{AUTOMATION_DOMAIN}.{automation.unique_id}", [])

    def analyze_traces(
        self,
        automation: Any,
        traces: list[tuple[dict[str, Any], bool]],
        via: str | None = None,
    ) -> JsonObjectType:
        """Return what the records say about one automation in the window."""
        findings: list[JsonObjectType] = []
        findings.extend(self._on_or_off(automation))

        traces = sorted(
            traces,
            key=lambda found: str(found[0]["timestamp"]["start"]),
            reverse=True,
        )
        in_window = [
            (extended, not_triggered)
            for extended, not_triggered in traces
            if (started := moment_of(extended["timestamp"]["start"])) is not None
            and self.start <= started <= self.end
        ]
        findings.extend(
            self._from_trace(extended, not_triggered=not_triggered)
            for extended, not_triggered in in_window
        )

        runs = None if self.runs is None else self.runs.get(automation.entity_id, [])
        ran_in_window = [
            extended for extended, not_triggered in in_window if not not_triggered
        ]

        stored = stored_traces(automation)
        covered = automation.unique_id is not None and self._covered(stored, traces)
        if automation.unique_id is None or not stored:
            findings.append(
                make_finding(
                    "no_traces",
                    "It has no id, so Home Assistant keeps no traces of it."
                    if automation.unique_id is None
                    else "It is set to keep no traces.",
                    {FROM_CONFIGURATION},
                )
            )
        else:
            findings.extend(self._reach_back(stored, traces, runs))

        # The recorder saw it start its actions, but no trace of those runs
        # is kept: lost in a crash, or never kept. That it ran is on record,
        # what it did is not.
        if untraced := self._untraced(runs, traces, covered=covered):
            findings.append(self._ran_without_trace(untraced))

        if not ran_in_window and not runs:
            findings.extend(self._never_triggered(automation, runs, covered=covered))

        row: JsonObjectType = {
            ATTR_ENTITY_ID: automation.entity_id,
            "name": automation.name or automation.entity_id,
        }
        if via is not None:
            row["acts_through"] = via
        row["runs_in_window"] = None if runs is None else len(runs)
        if runs is not None and not self.runs_complete:
            # More runs were in the window than were read: a lower bound.
            row["runs_incomplete"] = True
        row["findings"] = findings
        return row

    @staticmethod
    def _untraced(
        runs: list[RecordedRun] | None,
        traces: list[tuple[dict[str, Any], bool]],
        *,
        covered: bool,
    ) -> list[RecordedRun]:
        """Return the recorded runs without a trace, past what retention drops.

        Matched by the run each trace is of, not by there being a trace in
        the window: a later run its conditions turned down keeps a trace
        too, and says nothing of the run that lost its own. When the traces
        do not reach back, the runs before the oldest are told by that
        finding already.
        """
        if not runs:
            return []

        traced = {extended.get("run_id") for extended, _not_triggered in traces}
        oldest = None if covered else min(_kept_starts(traces), default=None)
        return [
            run
            for run in runs
            if (run.run_id is None or run.run_id not in traced)
            and (oldest is None or run.when >= oldest)
        ]

    def _ran_without_trace(self, runs: list[RecordedRun]) -> JsonObjectType:
        """Return a finding for runs the recorder saw and no trace keeps."""
        times = "once" if len(runs) == 1 else f"{len(runs)} times"
        if not self.runs_complete:
            times = f"at least {times}"
        return make_finding(
            "ran_without_trace",
            f"It started its actions {times} in the window, and no trace of "
            f"those runs is kept, so what they did{self._to_whom()} is not known.",
            {FROM_RECORDER_EVENT, FROM_TRACE},
        )

    def _to_whom(self) -> str:
        """Return what the runs are asked about, as the end of a sentence."""
        return ""

    def _on_or_off(self, automation: Any) -> list[JsonObjectType]:
        """Return when the automation was off in the window."""
        history = self.histories.get(automation.entity_id)
        if history is None:
            state = self.hass.states.get(automation.entity_id)
            if state is not None and state.state != "on":
                return [
                    make_finding(
                        "is_off_now",
                        f"It is {state.state} now, and without its history "
                        "whether it was in the window is not known.",
                        {FROM_LIVE_STATE},
                    )
                ]
            return []

        stretches = [
            (state, since, until)
            for state, since, until in history.periods(self.start, self.end)
            # Before its first record, nobody knows.
            if state not in ("on", None)
        ]
        if not stretches:
            return []
        return [
            make_finding(
                "was_off" if state == STATE_OFF else "was_not_on",
                f"It was {state} from {spoken_time(since)} to "
                f"{spoken_time(until)}, and an automation that is not on does "
                "not trigger.",
                {FROM_RECORDER_STATE},
                state=state,
                start=as_time(since),
                end=as_time(until),
            )
            for state, since, until in stretches
        ]

    def _from_trace(
        self, extended: dict[str, Any], *, not_triggered: bool
    ) -> JsonObjectType:
        """Return what one stored run says."""
        when = as_time(moment_of(extended["timestamp"]["start"]) or self.start)
        steps = steps_of(extended)
        execution = extended.get("script_execution")
        trace_id = f"{AUTOMATION_DOMAIN}:{extended.get('run_id')}"

        if not_triggered:
            reason = next(
                (
                    step.get("result")
                    for step in steps
                    if str(step.get("path", "")).startswith("trigger")
                ),
                None,
            )
            return make_finding(
                "trigger_did_not_fire",
                "It had a trigger look at a change, and that trigger did not fire.",
                {FROM_TRACE},
                when=when,
                reason=reason,
                trace_id=trace_id,
            )

        if execution == "failed_conditions":
            return condition_said_no(self.hass, extended, steps, when, trace_id)

        if execution == "failed_single":
            return make_finding(
                "still_running",
                "It triggered while an earlier run was still going, and its "
                "mode is single, so this run did not start.",
                {FROM_TRACE},
                when=when,
                trace_id=trace_id,
            )
        if execution == "failed_max_runs":
            return make_finding(
                "too_many_runs",
                "It triggered while as many runs were going as its mode "
                "allows, so this run did not start.",
                {FROM_TRACE},
                when=when,
                trace_id=trace_id,
            )

        if extended.get("error") or execution == "error":
            failed_at = next(
                (step.get("path") for step in steps if step.get("error")), None
            )
            # Not the error itself: Home Assistant quotes the template that
            # failed in it, and whatever the template held.
            return make_finding(
                "error",
                f"It stopped with an error at {failed_at}."
                if failed_at
                else "It stopped with an error.",
                {FROM_TRACE},
                when=when,
                at_step=failed_at,
                trace_id=trace_id,
            )

        return self._ran(steps, when, trace_id, execution, extended.get("config"))

    def _ran(  # pylint: disable=too-many-arguments,too-many-positional-arguments
        self,
        steps: list[dict[str, Any]],
        when: str,
        trace_id: str,
        execution: str | None,
        config: Any,
    ) -> JsonObjectType:
        """Return what a run that went ahead means to whoever asks."""
        raise NotImplementedError

    def _covered(self, stored: int, traces: list[tuple[dict[str, Any], bool]]) -> bool:
        """Return whether the stored traces cover the whole window.

        They do when fewer runs are kept than could be, or the oldest kept
        is from before the window. A trace is kept of a run its conditions
        turned down too, so then no trace in the window means no trigger.
        """
        if not stored:
            return False
        kept = _kept_starts(traces)
        return len(kept) < stored or min(kept) <= self.start

    def _reach_back(
        self,
        stored: int,
        traces: list[tuple[dict[str, Any], bool]],
        runs: list[RecordedRun] | None,
    ) -> list[JsonObjectType]:
        """Return a finding when the stored traces do not cover the window."""
        if self._covered(stored, traces):
            return []

        oldest = min(_kept_starts(traces))
        detail = (
            f"It keeps a trace of its last {stored} runs only, and the oldest "
            f"is from {spoken_time(oldest)}: what happened before that in the "
            "window is not in a trace."
        )
        extra: dict[str, Any] = {"oldest_trace": as_time(oldest)}
        found_in = {FROM_TRACE}
        if runs is not None:
            untraced = sum(1 for run in runs if run.when < oldest)
            found_in.add(FROM_RECORDER_EVENT)
            # Not every run in the window was read: the count is a floor.
            if self.runs_complete:
                detail += f" {untraced} runs started their actions in that time."
                extra["runs_without_trace"] = untraced
            else:
                detail += (
                    f" At least {untraced} run{'' if untraced == 1 else 's'} "
                    "started their actions in that time."
                )
                extra["runs_without_trace_at_least"] = untraced
        return [make_finding("traces_do_not_reach_back", detail, found_in, **extra)]

    def _never_triggered(
        self, automation: Any, runs: list[RecordedRun] | None, *, covered: bool
    ) -> list[JsonObjectType]:
        """Return what the automation waits for, and what that did.

        It started no actions in the window. That it never triggered only
        follows when its traces cover the window: a run its conditions turned
        down starts no actions, and only a trace keeps it.
        """
        triggers = self.triggers_of(automation)
        waits_for = [describe_trigger(self.hass, trigger) for trigger in triggers]

        if runs is None or not self.runs_complete:
            state = self.hass.states.get(automation.entity_id)
            last = None if state is None else state.attributes.get("last_triggered")
            detail = (
                "It has no stored trace in the window, and without the recorder "
                "whether it ran is not known."
                if runs is None
                else "It has no stored trace in the window, and the window "
                "held more runs than Spook reads, so whether it ran is not known."
            )
            if isinstance(last, datetime):
                detail += f" It last ran {spoken_time(last)}."
            return [
                make_finding(
                    "no_runs_seen",
                    detail,
                    {FROM_TRACE, FROM_LIVE_STATE, FROM_CONFIGURATION},
                    waits_for=waits_for,
                    triggers=triggers,
                )
            ]

        watched = [
            summary for trigger in triggers for summary in self._watched(trigger)
        ]
        missed = [summary["deduction"] for summary in watched if "deduction" in summary]

        kind, detail = "never_triggered", "It did not trigger in the window"
        if not covered:
            kind = "no_action_starts"
            detail = (
                "It started no actions in the window, and its traces do not "
                "tell whether it triggered and a condition said no"
            )
        if waits_for:
            detail += f": it waits for {' or '.join(waits_for)}"
        if missed:
            detail += f", and {' and '.join(missed)}"
        return [
            make_finding(
                kind,
                f"{detail}.",
                {FROM_RECORDER_EVENT, FROM_TRACE, FROM_CONFIGURATION}
                | ({FROM_RECORDER_STATE} if watched else set()),
                waits_for=waits_for,
                triggers=triggers,
                watched=watched,
            )
        ]

    def _watched(self, trigger: dict[str, Any]) -> list[JsonObjectType]:
        """Return what the entities a state trigger watches did in the window."""
        platform = platform_of(trigger)
        if platform not in ("state", "numeric_state"):
            return []

        summaries: list[JsonObjectType] = []
        for entity_id in as_list(trigger.get(ATTR_ENTITY_ID)):
            if (history := self.histories.get(entity_id)) is None:
                continue
            changes = history.distinct_changes()
            states = [state for _when, state in changes]
            summary: JsonObjectType = {
                ATTR_ENTITY_ID: entity_id,
                "at_start": history.before,
                "changes": len(changes),
                "last_changes": [
                    {"when": as_time(when), "to": state} for when, state in changes[-5:]
                ],
            }
            if not history.complete:
                summary["incomplete"] = True

            summary.update(
                describe_reached(
                    trigger,
                    name_of(self.hass, entity_id),
                    history.before,
                    states,
                    complete=history.complete,
                )
            )
            summaries.append(summary)
        return summaries


def stored_traces(automation: Any) -> int:
    """Return how many runs of an automation keep a trace."""
    trace = (getattr(automation, "raw_config", None) or {}).get("trace") or {}
    return int(trace.get("stored_traces", DEFAULT_STORED_TRACES))


def _kept_starts(traces: list[tuple[dict[str, Any], bool]]) -> list[datetime]:
    """Return when the runs with a stored trace started, not the non-triggers."""
    return [
        started
        for extended, not_triggered in traces
        if not not_triggered
        and (started := moment_of(extended["timestamp"]["start"])) is not None
    ]


def configured_triggers(automation: Any) -> list[dict[str, Any]]:
    """Return the triggers of an automation, as written."""
    config = getattr(automation, "raw_config", None) or {}
    return [
        trigger
        for trigger in as_list(config.get("triggers", config.get("trigger")))
        if isinstance(trigger, dict)
    ]

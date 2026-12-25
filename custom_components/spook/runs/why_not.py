"""Spook - Your homie. Why something did not happen.

Looks at the automations that could have acted on an entity in a window, and
says what each of them did instead.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.const import ATTR_ENTITY_ID, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.util import dt as dt_util

from .arguments import DEFAULT_WINDOW, as_time, spoken_time
from .automations_in_window import AutomationsInWindow
from .calls import automations_acting_on
from .investigation import (
    FROM_RECORDER_STATE,
    FROM_TRACE,
    WhyError,
    acting_steps,
    name_of,
    read_trace,
)
from .words import make_finding

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

_UNAVAILABLE: Final = frozenset({STATE_UNAVAILABLE, STATE_UNKNOWN})


class _WhyNot(AutomationsInWindow):
    """Looks at the automations that could have acted on an entity."""

    def __init__(
        self, hass: HomeAssistant, entity_id: str, start: datetime, end: datetime
    ) -> None:
        """Start, for an entity and a window."""
        super().__init__(hass, start, end)
        self.entity_id = entity_id

    def analyze(self, automation: Any, via: str | None) -> JsonObjectType:
        """Return what the records say about one automation, and what that means."""
        traces = [read_trace(trace) for trace in self.traces_of(automation)]
        row = self.analyze_traces(automation, traces, via)
        row["verdict"] = _verdict(row)
        return row

    @override
    def _to_whom(self) -> str:
        """Return the entity asked about, as the end of a sentence."""
        return f" to {name_of(self.hass, self.entity_id)}"

    @override
    def _ran(
        self,
        steps: list[dict[str, Any]],
        when: str,
        trace_id: str,
        execution: str | None,
        config: Any,
    ) -> JsonObjectType:
        """Return what a run that went ahead did to the entity."""
        acted = acting_steps(
            self.hass, steps, self.entity_id, self.traces, config=config
        )
        if acted:
            path, action, moment = acted[0]
            target = self.histories.get(self.entity_id)
            state = (
                None if target is None or moment is None else target.state_at(moment)
            )
            if state in _UNAVAILABLE:
                return make_finding(
                    "target_unavailable",
                    f"It ran and called {action} at {path}, but "
                    f"{name_of(self.hass, self.entity_id)} was {state} then.",
                    {FROM_TRACE, FROM_RECORDER_STATE},
                    when=when,
                    action=action,
                    at_step=path,
                    trace_id=trace_id,
                )
            detail = f"It ran and called {action} at {path}"
            detail += (
                f", and {name_of(self.hass, self.entity_id)} was {state} right before."
                if state is not None
                else "."
            )
            return make_finding(
                "acted",
                detail,
                {FROM_TRACE} | ({FROM_RECORDER_STATE} if state is not None else set()),
                when=when,
                action=action,
                at_step=path,
                trace_id=trace_id,
            )

        choices = [
            {"at_step": step.get("path"), "choice": step["result"]["choice"]}
            for step in steps
            if isinstance(step.get("result"), dict) and "choice" in step["result"]
        ]
        detail = f"It ran, but called nothing on {name_of(self.hass, self.entity_id)}"
        detail += ": it took another branch." if choices else "."
        if execution not in (None, "finished"):
            detail += f" The run ended as {execution}."
        return make_finding(
            "other_branch" if choices else "did_not_act",
            detail,
            {FROM_TRACE},
            when=when,
            branches=choices,
            last_step=steps[-1].get("path") if steps else None,
            trace_id=trace_id,
        )

    def target_changes(
        self,
    ) -> tuple[bool | None, list[tuple[datetime, str | None]], bool]:
        """Return whether the entity itself changed in the window, and how.

        None when that is not known: without its history, without a single
        state on record for the window, or when not all of it was read and
        what was read held no change. Last, whether the changes are all of
        them.
        """
        if (history := self.histories.get(self.entity_id)) is None:
            return None, [], False
        # Nothing before the window and nothing in it, like a window from
        # before the recorder first saw it: nothing says it stayed the same.
        if history.before is None and not history.changes:
            return None, [], False
        changes = history.distinct_changes()
        # Without a state before the window, the first one is where it
        # started, like when it was set up, not a change.
        if history.before is None:
            changes = changes[1:]
        if not changes and not history.complete:
            return None, [], False
        return bool(changes), changes, history.complete

    def target_unavailable(self) -> list[JsonObjectType]:
        """Return when the entity itself could not be reached in the window."""
        if (history := self.histories.get(self.entity_id)) is None:
            return []
        return [
            {"state": state, "start": as_time(since), "end": as_time(until)}
            for state, since, until in history.periods(self.start, self.end)
            if state in _UNAVAILABLE
        ]


# Which finding tells most about why it did not act, the first found first.
# What the automation did when it ran comes before what it was waiting for.
_TELLING: Final = (
    "condition_said_no",
    "still_running",
    "too_many_runs",
    "error",
    "target_unavailable",
    "other_branch",
    "did_not_act",
    "was_off",
    "was_not_on",
    "never_triggered",
    "no_action_starts",
    "no_runs_seen",
    "ran_without_trace",
    "acted",
    "trigger_did_not_fire",
    "traces_do_not_reach_back",
    "is_off_now",
    "no_traces",
)

_FIRST_SENTENCE: Final = re.compile(r"(?<=\.)\s")

# What the most telling finding about an automation comes down to. A fixed
# list, so a model can rely on it. What is not in here cannot be told.
_VERDICTS: Final = {
    "condition_said_no": "condition_failed",
    "still_running": "blocked_by_mode",
    "too_many_runs": "blocked_by_mode",
    "error": "error",
    "target_unavailable": "acted_while_unavailable",
    "other_branch": "ran_without_acting",
    "did_not_act": "ran_without_acting",
    "was_off": "off",
    "was_not_on": "off",
    "never_triggered": "did_not_trigger",
    "acted": "acted",
}
CANNOT_TELL: Final = "cannot_tell"


def _lead(row: JsonObjectType) -> JsonObjectType | None:
    """Return the finding that tells most about one automation."""
    return min(
        row["findings"],
        key=lambda finding: _TELLING.index(finding["finding"]),
        default=None,
    )


def _verdict(row: JsonObjectType) -> str:
    """Return the verdict about one automation, from its most telling finding.

    The same finding the summary tells, so the two never disagree.
    """
    if (lead := _lead(row)) is None:
        return CANNOT_TELL
    return _VERDICTS.get(str(lead["finding"]), CANNOT_TELL)


def _changed_summary(
    name: str,
    changes: list[tuple[datetime, str | None]],
    *,
    changed: bool | None,
    complete: bool,
) -> str:
    """Return one sentence on whether the entity changed in the window."""
    if changed is None:
        return f"Whether {name} changed in the window is not on record."
    if not changed:
        return f"{name} did not change in the window."
    when, to = changes[-1]
    times = "once" if len(changes) == 1 else f"{len(changes)} times"
    if not complete:
        # More was in the window than was read: a floor, and not the last.
        return f"{name} did change in the window, at least {times}."
    return (
        f"{name} did change in the window, {times}, the last time to {to} "
        f"{spoken_time(when)}."
    )


def _entity_changed(why_not: _WhyNot, name: str) -> tuple[JsonObjectType, str]:
    """Return whether the entity changed in the window, as fields and in words."""
    changed, changes, complete = why_not.target_changes()
    fields: JsonObjectType = {"entity_changed": changed}
    if changes:
        last_changes = changes[-5:]
        fields["entity_changes"] = [
            {"when": as_time(when), "to": state} for when, state in last_changes
        ]
        # Only the last ones are listed: say how many there were in all.
        if len(changes) > len(last_changes):
            fields["entity_changes_count"] = len(changes)
        if not complete:
            fields["entity_changes_incomplete"] = True
    return fields, _changed_summary(name, changes, changed=changed, complete=complete)


def _summary_of_rows(rows: list[JsonObjectType]) -> str:
    """Return one sentence per automation, the most telling automation first."""
    ranked = sorted(
        rows,
        key=lambda row: (
            len(_TELLING)
            if (lead := _lead(row)) is None
            else _TELLING.index(lead["finding"])
        ),
    )
    return " ".join(_row_summary(row) for row in ranked)


def _row_summary(row: JsonObjectType) -> str:
    """Return one sentence about one automation, from its most telling finding.

    Every detail is written about "it", so the name of the automation takes
    its place.
    """
    if (told := _lead(row)) is None:
        return f"{row['name']} has nothing on record in the window."

    sentence = _FIRST_SENTENCE.split(told["detail"], maxsplit=1)[0]
    return f"{row['name']}{sentence.removeprefix('It')}"


async def async_why_not(
    hass: HomeAssistant, entity_id: str, start: datetime | None, end: datetime | None
) -> JsonObjectType:
    """Deduce why the automations that act on an entity did not, in a window."""
    end = end or dt_util.utcnow()
    start = start or end - DEFAULT_WINDOW
    if start >= end:
        msg = "The start of the window has to be before its end."
        raise WhyError(msg, "no_window")

    why_not = _WhyNot(hass, entity_id, start, end)
    why_not.keep_to_what_is_kept()

    name = name_of(hass, entity_id)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "name": name,
        "window": {"start": as_time(why_not.start), "end": as_time(end)},
    }

    automations = automations_acting_on(hass, entity_id)
    await why_not.async_read(
        [automation for automation, _via in automations], entity_id
    )

    # First whether it changed at all: then the question may be another.
    changed, changed_summary = _entity_changed(why_not, name)
    answer.update(changed)

    if not automations:
        answer["automations"] = []
        answer["summary"] = (
            f"{changed_summary} No automation acts on {name}: none has it as a "
            "target, directly, through its device, area, floor or label, or "
            "through a script it calls. A target written as a template is not "
            "read."
        )
        if why_not.notes:
            answer["notes"] = why_not.notes
        return answer

    rows = [why_not.analyze(automation, via) for automation, via in automations]

    answer["deduction"] = (
        "This is a deduction from the records. Each finding says what it rests on."
    )
    if unavailable := why_not.target_unavailable():
        answer["entity_unavailable"] = unavailable
    answer["automations"] = rows
    answer["summary"] = f"{changed_summary} {_summary_of_rows(rows)}"
    if why_not.notes:
        answer["notes"] = why_not.notes
    return answer

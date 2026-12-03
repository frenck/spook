"""Spook - Your homie. How the recent runs of an automation ended.

Home Assistant keeps a trace of the last few runs of every automation that
has an ID: what triggered it, every step, and how it ended. That is the
whole record, and this reads it as a short list: when, why, how it ended,
how long it took. A plain list of runs, not a verdict on the automation.

Spook keeps one thing next to it: when the automation started a run, since
Spook itself started. That reaches further back than five traces do, and
says whether the traces cover every run or only the last of many.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.trace.const import DATA_TRACE, DEFAULT_STORED_TRACES
from homeassistant.components.trace.util import async_restore_traces
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.util import dt as dt_util

from .house_diagnostics import without_secrets
from .llm_tools import MAX_LIMIT
from .run_history import DATA_RUN_HISTORY, MAX_RUNS_REMEMBERED, TRACKED_ENTITIES
from .trace_errors import safe_error_message
from .why_tools import as_time

if TYPE_CHECKING:
    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# How Home Assistant says a run ended, in words a model can pass on.
_ENDED: Final = {
    "finished": "finished",
    "failed_conditions": "conditions_failed",
    "failed_single": "skipped_still_running",
    "failed_max_runs": "skipped_max_runs",
    "cancelled": "cancelled",
    "aborted": "aborted",
    "error": "error",
    "disallowed_recursion_detected": "skipped_recursion",
}


# Sorts first, for a run or step that holds no moment at all.
_NO_MOMENT: Final = datetime.min.replace(tzinfo=dt_util.UTC)


class AutomationRunsError(Exception):
    """Raised when there are no runs to read. The message is for a model."""


def _moment(value: Any) -> datetime | None:
    """Return a moment from a trace, which holds it as a datetime or a string."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        return dt_util.parse_datetime(value)
    return None


def _steps(trace: BaseTrace) -> list[dict[str, Any]]:
    """Return the steps of a run, in the order they ran."""
    steps = [
        step
        for elements in (trace.as_extended_dict().get("trace") or {}).values()
        for step in elements
    ]
    steps.sort(key=lambda step: _moment(step.get("timestamp")) or _NO_MOMENT)
    return steps


def _run_row(trace: BaseTrace) -> JsonObjectType:
    """Return how one run went, short."""
    short = trace.as_short_dict()
    started = _moment(short["timestamp"]["start"])
    finished = _moment(short["timestamp"]["finish"])
    steps = _steps(trace)

    row: JsonObjectType = {
        "started": None if started is None else as_time(started),
    }
    # Whoever runs an automation can describe its trigger, a URL included.
    if trigger := short.get("trigger"):
        row["trigger"] = str(without_secrets(str(trigger)))

    error = short.get("error")
    execution = short.get("script_execution")
    stop = next(
        (
            result
            for step in steps
            if isinstance(result := step.get("result"), dict) and "stop" in result
        ),
        None,
    )

    # An error that ended the run goes before a stop: in parallel, another
    # branch can have stopped on its own while this one failed.
    if short.get("state") == "running":
        row["ended"] = "still_running"
    elif error and not (stop is not None and stop.get("error")):
        row["ended"] = "error"
    elif stop is not None:
        # A stop action, which says why in its own words. Those words can
        # quote what went wrong, a URL with a login in it among them.
        row["ended"] = "stopped"
        row["reason"] = safe_error_message(str(stop["stop"]))
        if stop.get("error"):
            row["as_error"] = True
    elif error or execution == "error":
        row["ended"] = "error"
    else:
        # A run Home Assistant left no word on still gets one.
        row["ended"] = _ENDED.get(execution or "", execution or "unknown")

    if error:
        row["error"] = safe_error_message(str(error))

        # The last step with an error ended the run. An earlier one can have
        # an error too, when it was set to continue on error.
        if failed_at := next(
            (step.get("path") for step in reversed(steps) if step.get("error")),
            None,
        ):
            row["at_step"] = failed_at

    if started is not None and finished is not None:
        row["seconds"] = round((finished - started).total_seconds(), 2)

    row["trace_id"] = f"{AUTOMATION_DOMAIN}:{trace.run_id}"
    return row


def _started(trace: BaseTrace) -> datetime:
    """Return when a run started, to put runs in order.

    A live trace holds a datetime, a restored one the string JSON made of
    it. Compared as text, those two sort wrong on the same day.
    """
    return _moment(trace.as_short_dict()["timestamp"]["start"]) or _NO_MOMENT


def _seen_by_spook(hass: HomeAssistant, entity_id: str) -> int | None:
    """Return how many runs Spook still remembers, None when it was not looking.

    A lower bound, never the exact count: Spook keeps the last runs of each
    automation only, and forgets an automation altogether once enough
    others ran after it.
    """
    if (history := hass.data.get(DATA_RUN_HISTORY)) is None:
        return None

    count: int = history.async_runs_within(entity_id, timedelta.max)
    return min(count, MAX_RUNS_REMEMBERED)


async def async_automation_runs(
    hass: HomeAssistant, entity_id: str, limit: int
) -> JsonObjectType:
    """Return how the kept runs of one automation ended, the newest first."""
    component = hass.data.get(DATA_INSTANCES, {}).get(AUTOMATION_DOMAIN)
    automation = None if component is None else component.get_entity(entity_id)
    if automation is None:
        msg = f"No automation {entity_id}. Automations are named automation.<name>."
        raise AutomationRunsError(msg)

    name = automation.name or entity_id
    if automation.unique_id is None:
        msg = (
            f"{name} has no id in its configuration, so Home Assistant keeps "
            "no traces of its runs. Give it an id to have them kept."
        )
        raise AutomationRunsError(msg)

    trace_config = (getattr(automation, "raw_config", None) or {}).get("trace") or {}
    stored = int(trace_config.get("stored_traces", DEFAULT_STORED_TRACES))
    if not stored:
        msg = f"{name} is set to keep no traces, so there are no runs to read."
        raise AutomationRunsError(msg)

    if DATA_TRACE not in hass.data:
        msg = "Home Assistant's traces are not loaded, so there are no runs to read."
        raise AutomationRunsError(msg)

    # Until somebody asks, the traces of before the last restart are still
    # on disk. The trace tools of Home Assistant restore them first too.
    await async_restore_traces(hass)
    buckets = hass.data[DATA_TRACE].get(f"{AUTOMATION_DOMAIN}.{automation.unique_id}")

    # A trace of a trigger that looked at a change and did not fire is not a
    # run, so it is left out.
    traces = [] if buckets is None else list(buckets.runs.values())
    traces.sort(key=_started, reverse=True)

    answer: JsonObjectType = {
        "entity_id": entity_id,
        "name": name,
        "keeps_traces": stored,
        "kept": len(traces),
        "runs": [_run_row(trace) for trace in traces[:limit]],
    }

    if (seen := _seen_by_spook(hass, entity_id)) is not None:
        answer["runs_since_spook_started_at_least"] = seen

        # A run a condition turned down is traced, but never announced.
        answer["note"] = (
            "runs_since_spook_started_at_least is a lower bound: Spook "
            f"remembers the last {MAX_RUNS_REMEMBERED} runs of the "
            f"{TRACKED_ENTITIES} automations that ran most recently, and "
            "leaves out runs a condition turned down."
        )

    if not traces:
        state = hass.states.get(entity_id)
        last = None if state is None else state.attributes.get("last_triggered")
        answer["hint"] = (
            f"No run of {name} is kept. Its state says it last ran at "
            f"{as_time(last)}, longer ago than the traces reach."
            if isinstance(last, datetime)
            else f"No run of {name} is kept, and its state says it never ran."
        )

    if len(traces) > limit:
        answer["next"] = _next(len(traces) - limit, limit)
    return answer


def _next(older: int, limit: int) -> str:
    """Return how to read the older runs, which a higher limit reaches until the cap."""
    if limit < MAX_LIMIT:
        return f"{older} older runs are kept. Ask again with a higher limit."
    return (
        f"{older} older runs are kept, past the most that can be asked for at "
        f"once ({MAX_LIMIT}). The automation's traces in Home Assistant show "
        "them all."
    )

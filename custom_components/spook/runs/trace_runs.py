"""Spook - Your homie. How the kept runs of an automation or script went.

Home Assistant keeps a trace of the last few runs of every automation that
has an ID, and of every script: what started it, every step, and how it
ended. A trace holds far more than how it went: the variables of the run,
the configuration, the states it read. Secrets among them. This reads it as
a summary only: when, why, how it ended, how long it took. What a trace
says in words of its own, its trigger, errors and stop reasons, is cleaned
of what looks secret first.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import TYPE_CHECKING, Any, Final, TypeVar

import voluptuous as vol

from homeassistant.components.trace.const import DATA_TRACE, DEFAULT_STORED_TRACES
from homeassistant.components.trace.util import async_restore_traces
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity import Entity
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..house.integration_diagnostics import without_secrets
from ..services import AbstractSpookEntityComponentService
from .arguments import as_time
from .trace_errors import safe_error_message

if TYPE_CHECKING:
    from homeassistant.components.trace.models import BaseTrace, TraceData
    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

ATTR_LIMIT = "limit"
ATTR_ONLY_FAILED = "only_failed"

_TracedT = TypeVar("_TracedT", bound=Entity)

# Spook's reads of the traces wait on each other until they are restored.
_RESTORE_LOCK: HassKey[asyncio.Lock] = HassKey("spook_trace_restore_lock")

# How Home Assistant says a run ended, in plain words.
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


def moment_of(value: Any) -> datetime | None:
    """Return a moment from a trace, which holds it as a datetime or a string."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        return dt_util.parse_datetime(value)
    return None


def steps(trace: BaseTrace) -> list[dict[str, Any]]:
    """Return the steps of a run, in the order they ran."""
    ran = [
        step
        for elements in (trace.as_extended_dict().get("trace") or {}).values()
        for step in elements
    ]
    ran.sort(key=lambda step: moment_of(step.get("timestamp")) or _NO_MOMENT)
    return ran


def started(trace: BaseTrace) -> datetime:
    """Return when a run started, to put runs in order.

    A live trace holds a datetime, a restored one the string JSON made of
    it. Compared as text, those two sort wrong on the same day.
    """
    return moment_of(trace.as_short_dict()["timestamp"]["start"]) or _NO_MOMENT


def finished(trace: BaseTrace) -> datetime | None:
    """Return when a run finished, None while it is still running."""
    return moment_of(trace.as_short_dict()["timestamp"]["finish"])


def _stop_step(ran: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the step with the stop that ended the run, if one did."""
    stop_steps = [
        step
        for step in ran
        if isinstance(result := step.get("result"), dict) and "stop" in result
    ]

    # In parallel, one branch can stop as planned while another stops with
    # an error. Home Assistant ends the run without an error of its own then,
    # so the stop with the error is the one that tells.
    return next(
        (step for step in stop_steps if step["result"].get("error")), None
    ) or next(iter(stop_steps), None)


def _failed_at(
    ran: list[dict[str, Any]],
    *,
    run_error: bool,
    error_stop: dict[str, Any] | None,
) -> str | None:
    """Return the path of the step the run failed at, if it failed."""
    # A stop with an error leaves the run without an error of its own: the
    # stop is where it failed.
    if error_stop is not None:
        return error_stop.get("path")

    if not run_error:
        return None

    # The last step with an error ended the run. An earlier one can have an
    # error too, when it was set to continue on error.
    return next((step.get("path") for step in reversed(ran) if step.get("error")), None)


def run_summary(trace: BaseTrace) -> JsonObjectType:
    """Return how one run went, short: never the variables or the config."""
    short = trace.as_short_dict()
    start = moment_of(short["timestamp"]["start"])
    finish = moment_of(short["timestamp"]["finish"])
    ran = steps(trace)

    row: JsonObjectType = {
        "started": None if start is None else as_time(start),
    }
    # Whoever runs an automation can describe its trigger, a URL included.
    if trigger := short.get("trigger"):
        row["trigger"] = str(without_secrets(str(trigger)))

    error = short.get("error")
    execution = short.get("script_execution")
    stop_step = _stop_step(ran)
    stop = None if stop_step is None else stop_step["result"]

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

    error_stop = stop_step if row.get("as_error") else None
    if failed_at := _failed_at(ran, run_error=bool(error), error_stop=error_stop):
        row["at_step"] = failed_at

    if start is not None and finish is not None:
        row["seconds"] = round((finish - start).total_seconds(), 2)

    return row


def ended_in_an_error(row: JsonObjectType) -> bool:
    """Return whether a summarized run ended in an error.

    A stop with `error: true` counts, a stop without it is the run doing
    what it was written to do.
    """
    return row["ended"] == "error" or bool(row.get("as_error"))


def stored_traces(entity: Entity) -> int:
    """Return how many traces an automation or script is set to keep."""
    trace_config = (getattr(entity, "raw_config", None) or {}).get("trace") or {}
    return int(trace_config.get("stored_traces", DEFAULT_STORED_TRACES))


async def async_restored_traces(hass: HomeAssistant) -> TraceData | None:
    """Return every trace Home Assistant keeps, the ones from disk included.

    None when Home Assistant's traces are not loaded at all.
    """
    if DATA_TRACE not in hass.data:
        return None

    # Until somebody asks, the traces of before the last restart are still
    # on disk. The trace tools of Home Assistant restore them first too.
    # Home Assistant marks them restored before it has read them, so a
    # second read in the meantime finds nothing: one action for several
    # automations reads for all of them at once. The lock makes those wait.
    async with hass.data.setdefault(_RESTORE_LOCK, asyncio.Lock()):
        await async_restore_traces(hass)
    return hass.data[DATA_TRACE]


async def async_kept_runs(
    hass: HomeAssistant, domain: str, item_id: str
) -> list[BaseTrace] | None:
    """Return the runs Home Assistant kept a trace of, the newest first.

    None when Home Assistant's traces are not loaded at all. A trace of a
    trigger that looked at a change and did not fire is not a run, so it
    is left out.
    """
    if (kept := await async_restored_traces(hass)) is None:
        return None
    buckets = kept.get(f"{domain}.{item_id}")

    # Home Assistant 2027.1 keeps the runs in a bucket per way they ended
    # (home-assistant/core#179608), where 2026.12 has one `runs` bucket.
    # Every trace still says whether it is a run, in both.
    traces = (
        []
        if buckets is None
        else [trace for trace in buckets.all_traces() if not trace.not_triggered]
    )
    traces.sort(key=started, reverse=True)
    return traces


def last_step(trace: BaseTrace) -> str | None:
    """Return the path of the last step a run reached, None before the first."""
    if ran := steps(trace):
        return ran[-1].get("path")
    return None


def _action_row(trace: BaseTrace, *, with_trigger: bool) -> JsonObjectType:
    """Return one run the way the get_traces actions hand it out.

    Every key is always there, None when it does not apply, so a template
    can read `run.error` without checking first.
    """
    summary = run_summary(trace)
    finish = finished(trace)

    row: JsonObjectType = {
        "run_id": trace.run_id,
        "started": summary["started"],
        "finished": None if finish is None else as_time(finish),
        "seconds": summary.get("seconds"),
    }
    if with_trigger:
        row["trigger"] = summary.get("trigger")

    row.update(
        {
            "ended": summary["ended"],
            "failed": ended_in_an_error(summary),
            "error": summary.get("error"),
            "error_step": summary.get("at_step"),
            "stop_reason": summary.get("reason"),
            "last_step": last_step(trace),
        }
    )
    return row


class AbstractGetTracesService(AbstractSpookEntityComponentService[_TracedT]):
    """Entity action that summarizes the kept runs of an automation or script.

    Admin only, like Home Assistant's own trace listing: a run says what
    the house did and when. The summary leaves out the variables, the
    configuration and the states of a trace, where secrets live.
    """

    service = "get_traces"
    admin_only = True
    supports_response = SupportsResponse.ONLY
    schema = {
        vol.Optional(ATTR_LIMIT): vol.All(vol.Coerce(int), vol.Range(min=1)),
        vol.Optional(ATTR_ONLY_FAILED, default=False): cv.boolean,
    }

    #: Whether runs have a trigger to tell: automations do, scripts do not.
    with_trigger: bool

    async def async_handle_service(
        self,
        entity: _TracedT,
        call: ServiceCall,
    ) -> ServiceResponse:
        """Handle the service call."""
        # An automation without an ID is never traced. It is not refused:
        # a call for every automation would fail on one without.
        if entity.unique_id is None or not (stored := stored_traces(entity)):
            return {"stored_traces": 0, "runs": []}

        traces = await async_kept_runs(self.hass, self.domain, entity.unique_id) or []
        runs = [_action_row(trace, with_trigger=self.with_trigger) for trace in traces]

        # Filtered first and cut after, so a limit of 3 means the last three
        # that failed, not whichever failed among the last three.
        if call.data[ATTR_ONLY_FAILED]:
            runs = [run for run in runs if run["failed"]]
        if (limit := call.data.get(ATTR_LIMIT)) is not None:
            runs = runs[:limit]

        return {"stored_traces": stored, "runs": runs}

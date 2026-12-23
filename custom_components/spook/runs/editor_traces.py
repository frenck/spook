"""Bounded searches of retained traces for the editor, without runtime payloads."""

from __future__ import annotations

import asyncio
from datetime import datetime
from heapq import nlargest
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.trace.models import RestoredTrace
from homeassistant.components.trace.util import async_get_trace, async_list_traces
from homeassistant.const import STATE_OFF, STATE_UNAVAILABLE
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.util import dt as dt_util

from ..writing.config_writing import kind_of, load_error
from .trace_errors import aborting_error, safe_error_message
from .trace_runs import async_restored_traces, stored_traces

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity

_DOMAINS: Final = ("automation", "script")
_LIMIT: Final = 250

# How Home Assistant says that a run went wrong. An aborted run can be one
# too, but its steps have to tell.
_FAILED: Final = frozenset({"error", "disallowed_recursion_detected"})


def _seconds(moment: Any) -> float:
    """Read both live datetimes and restored ISO timestamps."""
    if isinstance(moment, str):
        moment = dt_util.parse_datetime(moment)
    return moment.timestamp() if isinstance(moment, datetime) else 0


def _start(info: dict[str, Any]) -> float:
    """Return when a run started, to put runs in order."""
    return _seconds(info["timestamp"]["start"])


def summary(hass: HomeAssistant, trace: dict[str, Any]) -> dict[str, Any] | None:
    """Return only the fields needed to identify and display a run."""
    domain = trace["domain"]
    owner = er.async_get(hass).async_get_entity_id(domain, domain, trace["item_id"])
    if not owner:
        return None
    return {
        "entity_id": owner,
        **{
            field: trace[field]
            for field in (
                "domain",
                "item_id",
                "run_id",
                "timestamp",
                "state",
                "script_execution",
                "not_triggered",
            )
            if field in trace
        },
    }


async def async_search(
    hass: HomeAssistant,
    match: Callable[[dict[str, Any]], dict[str, Any] | None],
) -> dict[str, Any]:
    """Look for evidence in the newest retained runs across both domains."""
    summaries = []
    if "trace" in hass.config.components:
        for domain in _DOMAINS:
            summaries.extend(await async_list_traces(hass, domain, None))
    runs = []
    limited = len(summaries) > _LIMIT
    for index, info in enumerate(nlargest(_LIMIT, summaries, key=_start)):
        if index and index % 20 == 0:
            await asyncio.sleep(0)
        run = summary(hass, info)
        if not run:
            limited = True
            continue
        try:
            trace = await async_get_trace(
                hass, f"{info['domain']}.{info['item_id']}", info["run_id"]
            )
        except KeyError:
            limited = True
            continue
        if evidence := match(trace):
            runs.append({**run, **evidence})
    return {"runs": runs, "limited": limited}


def _cut_off(trace: BaseTrace) -> bool:
    """Return whether Home Assistant stopped while this run was still going.

    What comes back from disk is from before the last start. A run that
    says it is running there never got to an end.
    """
    return (
        isinstance(trace, RestoredTrace) and trace.as_short_dict()["state"] == "running"
    )


def _ending(trace: BaseTrace) -> dict[str, bool]:
    """Return what the short version of a run does not say of its end."""
    short = trace.as_short_dict()
    if _cut_off(trace):
        return {"cut_off": True}
    if short.get("error") or short.get("script_execution") in _FAILED:
        return {"failed": True}
    if short.get("script_execution") == "failed_conditions":
        return {"by_condition": True}

    # An error and a condition in the actions both end a run as aborted.
    if short.get("script_execution") == "aborted" and (
        steps := trace.as_extended_dict().get("trace")
    ):
        return {"by_condition" if aborting_error(steps) is None else "failed": True}
    return {}


def _entity(hass: HomeAssistant, entity_id: str) -> Entity | None:
    """Return the automation or script itself, which knows its configuration."""
    component = hass.data.get(DATA_INSTANCES, {}).get(entity_id.partition(".")[0])
    return None if component is None else component.get_entity(entity_id)


def _kept(entity: Entity | None) -> int | None:
    """Return how many runs are kept, None when that cannot be read.

    One that did not load can hold anything here.
    """
    if entity is None:
        return None
    try:
        return stored_traces(entity)
    except AttributeError, TypeError, ValueError:
        return None


def _why_not_running(hass: HomeAssistant, entity_id: str) -> dict[str, str] | None:
    """Return what keeps one item from running at all, if anything does."""
    domain = entity_id.partition(".")[0]
    if (state := hass.states.get(entity_id)) is None:
        return {"why": "unknown"}
    if domain == "automation" and state.state == STATE_OFF:
        return {"why": "off"}
    if state.state != STATE_UNAVAILABLE:
        return None

    problem = load_error(hass, kind_of(domain), entity_id)
    return {"why": "not_loaded", **({"load_error": problem} if problem else {})}


def _why_not_kept(
    hass: HomeAssistant, entity_id: str, buckets: dict[str, Any] | None
) -> dict[str, str]:
    """Return why nothing is kept of one item, only when that is sure."""
    if (entity := _entity(hass, entity_id)) is None:
        return {"why": "unknown"}
    if entity.unique_id is None:
        return {"why": "no_id"}
    if (kept := _kept(entity)) == 0:
        return {"why": "keeps_none"}
    if kept is None or buckets is None:
        return {"why": "unknown"}

    # A place to keep runs with nothing in it had runs that are gone now,
    # like when it kept none until a moment ago.
    bucket = buckets.get(f"{entity_id.partition('.')[0]}.{entity.unique_id}")
    if bucket is not None and not any(bucket.all_traces()):
        return {"why": "unknown"}
    return {"why": "not_since_start"}


async def async_recent_runs(
    hass: HomeAssistant, *, entity_id: str | None = None, only: str | None = None
) -> dict[str, Any]:
    """Return the newest kept runs of every automation and script, or of one.

    A filter goes over every run that is kept, and the limit after it. So
    the last failure is found, however many runs went well since.
    """
    buckets = await async_restored_traces(hass)
    if entity_id is not None:
        item = er.async_get(hass).async_get(entity_id)
        key = f"{item.domain}.{item.unique_id}" if item else None
        wanted = [(buckets or {}).get(key)]
    else:
        wanted = list((buckets or {}).values())

    # A trigger that looked at a change and did not fire is not a run. It
    # does tell something about the one item somebody asked for.
    kept = [
        trace
        for bucket in wanted
        if bucket is not None
        for trace in bucket.all_traces()
        if entity_id is not None or not trace.not_triggered
    ]
    rows = []
    for index, trace in enumerate(kept):
        if index and index % 200 == 0:
            await asyncio.sleep(0)
        row = summary(hass, trace.as_short_dict())
        if row is None:
            continue
        row.update(_ending(trace))
        if only is None or row.get("failed" if only == "errors" else "by_condition"):
            rows.append(row)

    runs = nlargest(_LIMIT, rows, key=_start)
    answer: dict[str, Any] = {
        "runs": runs,
        "limited": len(rows) > _LIMIT,
        # How many runs each of these keeps, for who wants more of them.
        "kept": {
            owner: count
            for owner in {run["entity_id"] for run in runs}
            | ({entity_id} if entity_id else set())
            if (count := _kept(_entity(hass, owner))) is not None
        },
    }
    if entity_id is not None and not kept:
        answer.update(
            _why_not_running(hass, entity_id) or _why_not_kept(hass, entity_id, buckets)
        )
    return answer


def _step_errors(steps: dict[str, list[dict[str, Any]]]) -> Iterator[dict[str, Any]]:
    """Return the errors of a run where they happened, cleaned."""
    for path, elements in steps.items():
        for element in elements:
            # What went wrong in a template does not always end the step.
            errors = [element.get("error"), *(element.get("template_errors") or [])]
            if text := next((error for error in errors if error), None):
                yield {
                    "path": path,
                    "step_time": element["timestamp"],
                    "error": safe_error_message(str(text)),
                }


def _replaced(trace: BaseTrace, others: list[BaseTrace]) -> bool:
    """Return whether a newer run of the same item stopped this one.

    In restart mode a new run stops the one before it. One that its
    conditions turned down never came that far.
    """
    short = trace.as_short_dict()
    config = trace.as_extended_dict().get("config")
    if (
        short.get("script_execution") != "cancelled"
        or not isinstance(config, dict)
        or config.get("mode") != "restart"
    ):
        return False

    finished = _seconds(short["timestamp"]["finish"])
    return any(
        _start(short) < _start(other.as_short_dict()) <= finished
        and other.as_short_dict().get("script_execution") != "failed_conditions"
        for other in others
        if other is not trace and not other.not_triggered
    )


def _caller(
    hass: HomeAssistant, trace: BaseTrace, buckets: dict[str, Any]
) -> str | None:
    """Return the automation or script that called this run, when it is kept."""
    domain, item_id = trace.key.split(".", 1)
    child = {"domain": domain, "item_id": item_id, "run_id": trace.run_id}
    contexts = {trace.context.id, trace.context.parent_id} - {None}
    for bucket in buckets.values():
        for other in bucket.all_traces():
            # A call hands its context on. That leaves few runs to read.
            if other is trace or other.context.id not in contexts:
                continue
            if any(
                element.get("child_id") == child
                for elements in (other.as_extended_dict().get("trace") or {}).values()
                for element in elements
            ):
                owner = summary(hass, other.as_short_dict())
                return owner and owner["entity_id"]
    return None


async def async_run_ending(
    hass: HomeAssistant, domain: str, item_id: str, run_id: str
) -> dict[str, Any] | None:
    """Return what one run does not say in words that are safe to show.

    None when Home Assistant does not keep the run any more.
    """
    buckets = await async_restored_traces(hass) or {}
    bucket = buckets.get(f"{domain}.{item_id}")
    others = [] if bucket is None else list(bucket.all_traces())
    trace = next((other for other in others if other.run_id == run_id), None)
    if trace is None:
        return None

    errors = list(_step_errors(trace.as_extended_dict().get("trace") or {}))
    answer: dict[str, Any] = {
        # A step in a loop can fail a thousand times. The last ones tell most.
        "errors": errors[-_LIMIT:],
        **_ending(trace),
    }
    if error := trace.as_short_dict().get("error"):
        answer["error"] = safe_error_message(str(error))
    if _replaced(trace, others):
        answer["replaced"] = True
    if caller := _caller(hass, trace, buckets):
        answer["called_by"] = caller
    return answer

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
from typing import TYPE_CHECKING

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ..llm_tools.base import MAX_LIMIT
from .arguments import as_time
from .history import DATA_RUN_HISTORY, MAX_RUNS_REMEMBERED, TRACKED_ENTITIES
from .trace_runs import async_kept_runs, run_summary, stored_traces

if TYPE_CHECKING:
    from homeassistant.components.trace.models import BaseTrace
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType


class AutomationRunsError(Exception):
    """Raised when there are no runs to read. The message is for a model."""


def _run_row(trace: BaseTrace) -> JsonObjectType:
    """Return how one run went, short, with the ID of its trace."""
    row = run_summary(trace)
    row["trace_id"] = f"{AUTOMATION_DOMAIN}:{trace.run_id}"
    return row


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

    stored = stored_traces(automation)
    if not stored:
        msg = f"{name} is set to keep no traces, so there are no runs to read."
        raise AutomationRunsError(msg)

    traces = await async_kept_runs(hass, AUTOMATION_DOMAIN, automation.unique_id)
    if traces is None:
        msg = "Home Assistant's traces are not loaded, so there are no runs to read."
        raise AutomationRunsError(msg)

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

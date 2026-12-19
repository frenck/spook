"""Bounded searches of retained traces for the editor, without runtime payloads."""

from __future__ import annotations

import asyncio
from datetime import datetime
from heapq import nlargest
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.trace.util import async_get_trace, async_list_traces
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

_LIMIT: Final = 250


def _start(info: dict[str, Any]) -> float:
    """Sort both live datetimes and restored ISO timestamps."""
    start = info["timestamp"]["start"]
    if isinstance(start, str):
        start = dt_util.parse_datetime(start)
    return start.timestamp() if isinstance(start, datetime) else 0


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
        for domain in ("automation", "script"):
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

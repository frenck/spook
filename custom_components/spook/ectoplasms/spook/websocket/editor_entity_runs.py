"""Find retained runs related to an entity without sending their payloads."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import datetime
from heapq import nlargest
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.trace.util import async_get_trace, async_list_traces
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.util import dt as dt_util

from ....base.websocket import AbstractSpookWebSocketCommand
from ..editor import ENTITY_RUNS, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_LIMIT: Final = 250


def _targets(value: Any, entity_id: str) -> bool:
    """Only explicit entity targets are evidence, never a payload substring."""
    if not isinstance(value, Mapping):
        return False
    ids = value.get("entity_id")
    return ids == entity_id or (isinstance(ids, list) and entity_id in ids)


def _configured(config: Any, entity_id: str) -> bool:
    """Follow action sequences only, ignoring conditions, triggers and variables."""
    if not isinstance(config, Mapping):
        return False
    pending = [config.get("actions", config.get("action", config.get("sequence")))]
    seen = set()
    while pending:
        step = pending.pop()
        if id(step) in seen:
            continue
        seen.add(id(step))
        if isinstance(step, list):
            pending.extend(step)
        elif isinstance(step, Mapping):
            if (
                any(key in step for key in ("action", "service", "service_template"))
            ) and (
                _targets(step, entity_id)
                or _targets(step.get("target"), entity_id)
                or _targets(step.get("data"), entity_id)
            ):
                return True
            pending.extend(
                step[key]
                for key in (
                    "sequence",
                    "parallel",
                    "repeat",
                    "then",
                    "else",
                    "choose",
                    "default",
                )
                if key in step
            )
    return False


def _evidence(
    trace: dict[str, Any], entity_id: str, context_id: str | None
) -> dict[str, Any] | None:
    """Prefer a recorded target to shared context or configuration alone."""
    for path, entries in trace.get("trace", {}).items():
        if not path.startswith(("action/", "sequence/")):
            continue
        for entry in entries:
            result = entry.get("result")
            params = result.get("params") if isinstance(result, Mapping) else None
            if isinstance(params, Mapping) and any(
                _targets(params.get(key), entity_id)
                for key in ("target", "service_data")
            ):
                return {
                    "evidence": "target",
                    "path": path,
                    "step_time": entry.get("timestamp"),
                }
    context = trace.get("context")
    # Restored traces have a serialized context. Live traces hold a Context.
    run_context = (
        context.get("id")
        if isinstance(context, Mapping)
        else getattr(context, "id", None)
    )
    if context_id and run_context == context_id:
        return {"evidence": "context"}
    if _configured(trace.get("config"), entity_id):
        return {"evidence": "configured"}
    return None


def _start(summary: dict[str, Any]) -> float:
    """Sort both live datetimes and restored ISO timestamps."""
    start = summary["timestamp"]["start"]
    if isinstance(start, str):
        start = dt_util.parse_datetime(start)
    return start.timestamp() if isinstance(start, datetime) else 0


async def _search(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Search the newest retained traces across both domains."""
    summaries = []
    if "trace" in hass.config.components:
        for domain in ("automation", "script"):
            summaries.extend(await async_list_traces(hass, domain, None))
    registry = er.async_get(hass)
    state = hass.states.get(entity_id)
    context_id = state.context.id if state else None
    runs = []
    limited = len(summaries) > _LIMIT
    for index, summary in enumerate(nlargest(_LIMIT, summaries, key=_start)):
        if index and index % 20 == 0:
            await asyncio.sleep(0)
        domain, key = summary["domain"], summary["item_id"]
        owner = registry.async_get_entity_id(domain, domain, key)
        if not owner:
            limited = True
            continue
        try:
            trace = await async_get_trace(hass, f"{domain}.{key}", summary["run_id"])
        except KeyError:
            limited = True
            continue
        if evidence := _evidence(trace, entity_id, context_id):
            runs.append(
                {
                    **{
                        field: summary[field]
                        for field in (
                            "domain",
                            "item_id",
                            "run_id",
                            "timestamp",
                            "state",
                            "script_execution",
                            "not_triggered",
                        )
                        if field in summary
                    },
                    "entity_id": owner,
                    **evidence,
                }
            )
    return {"runs": runs, "limited": limited}


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Report links to an entity without inferring the cause of a state change."""

    command = ENTITY_RUNS
    admin_only = True
    schema = {vol.Required("entity_id"): cv.entity_id}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and after the search."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            result = await _search(hass, msg["entity_id"])
            check()
            connection.send_result(msg["id"], result)

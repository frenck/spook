"""Find retained runs related to an entity without sending their payloads."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from heapq import nsmallest
from operator import itemgetter
import re
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.editor_traces import async_search
from ....editor.session import ENTITY_RUNS, editor_request

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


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


_VISIT_LIMIT: Final = 25
_ACTION_PATH: Final = re.compile(
    r"(?:action|sequence)/[0-9]+(?:/(?:[0-9]+|repeat|sequence|choose|default|then|else|parallel))*"
)


def _visits(trace: dict[str, Any], entity_id: str) -> Iterator[tuple[datetime, str]]:
    """Read only timed service calls explicitly targeting this entity."""
    steps = trace.get("trace")
    if not isinstance(steps, Mapping):
        return
    for path, entries in steps.items():
        if (
            not isinstance(path, str)
            or not _ACTION_PATH.fullmatch(path)
            or not isinstance(entries, list)
        ):
            continue
        for entry in entries:
            if not isinstance(entry, Mapping):
                continue
            result = entry.get("result")
            params = result.get("params") if isinstance(result, Mapping) else None
            if not isinstance(params, Mapping) or not any(
                _targets(params.get(key), entity_id)
                for key in ("target", "service_data")
            ):
                continue
            stamp = entry.get("timestamp")
            if isinstance(stamp, str):
                try:
                    stamp = datetime.fromisoformat(stamp)
                except ValueError:
                    continue
            if isinstance(stamp, datetime) and stamp.tzinfo is not None:
                yield stamp, path


def _evidence(
    trace: dict[str, Any], entity_id: str, context_id: str | None
) -> dict[str, Any] | None:
    """Prefer a recorded target to shared context or configuration alone."""
    context = trace.get("context")
    # Restored traces have a serialized context. Live traces hold a Context.
    run_context = (
        context.get("id")
        if isinstance(context, Mapping)
        else getattr(context, "id", None)
    )
    shared = bool(context_id and run_context == context_id)
    # Traces group entries by path, so visits to different paths can interleave.
    first = nsmallest(_VISIT_LIMIT + 1, _visits(trace, entity_id), key=itemgetter(0))
    if first:
        visits = [
            {"path": path, "step_time": stamp.isoformat()}
            for stamp, path in first[:_VISIT_LIMIT]
        ]
        return {
            "evidence": "target",
            **visits[0],
            "visits": visits,
            "visits_limited": len(first) > _VISIT_LIMIT,
            "shared_context": shared,
        }
    if shared:
        return {"evidence": "context"}
    if _configured(trace.get("config"), entity_id):
        return {"evidence": "configured"}
    return None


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
            entity_id = msg["entity_id"]
            state = hass.states.get(entity_id)
            context_id = state.context.id if state else None
            result = await async_search(
                hass, lambda trace: _evidence(trace, entity_id, context_id)
            )
            check()
            connection.send_result(msg["id"], result)

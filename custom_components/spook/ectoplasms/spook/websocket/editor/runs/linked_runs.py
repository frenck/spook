"""Follow explicit calls between retained automation and script runs."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.components.trace.util import async_get_trace

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.editor_traces import async_search, summary
from ....editor.session import LINKED_RUNS, editor_request

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _calls(trace: dict[str, Any]) -> Iterator[tuple[dict[str, Any], dict[str, Any]]]:
    """Keep the caller's exact visit, including when a step repeats."""
    for path, entries in trace.get("trace", {}).items():
        for entry in entries:
            child = entry.get("child_id")
            if isinstance(child, dict):
                yield child, {"path": path, "step_time": entry["timestamp"]}


async def _summary(
    hass: HomeAssistant, target: dict[str, Any]
) -> dict[str, Any] | None:
    """Resolve just one retained run by its complete identity."""
    try:
        trace = await async_get_trace(
            hass, f"{target['domain']}.{target['item_id']}", target["run_id"]
        )
    except KeyError:
        return None
    return summary(hass, trace)


async def _links(hass: HomeAssistant, msg: dict[str, Any]) -> dict[str, Any]:
    """Find callers by search, then resolve children even outside that window."""
    if "trace" not in hass.config.components:
        return {"runs": [], "limited": True}
    # An open step knows the child ID even after the caller expires.
    if msg.get("summary_only"):
        run = await _summary(hass, msg)
        return {"runs": [run] if run else [], "limited": not run}
    target = {key: msg[key] for key in ("domain", "item_id", "run_id")}

    def caller(trace: dict[str, Any]) -> dict[str, Any] | None:
        for child, visit in _calls(trace):
            if child == target:
                return {"relation": "caller", **visit}
        return None

    result = await async_search(hass, caller)
    try:
        source = await async_get_trace(
            hass, f"{msg['domain']}.{msg['item_id']}", msg["run_id"]
        )
    except KeyError:
        result["limited"] = True
        return result

    for child, visit in _calls(source):
        if child.get("domain") not in ("automation", "script") or not all(
            isinstance(child.get(field), str) and child[field]
            for field in ("item_id", "run_id")
        ):
            result["limited"] = True
            continue
        run = await _summary(hass, child)
        if not run:
            result["limited"] = True
            continue
        result["runs"].append({**run, "relation": "child", **visit})
    return result


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Report callers and children recorded by Home Assistant."""

    command = LINKED_RUNS
    admin_only = True
    schema = {
        vol.Optional("summary_only"): bool,
        vol.Required("domain"): vol.In(("automation", "script")),
        vol.Required("item_id"): vol.All(str, vol.Length(min=1)),
        vol.Required("run_id"): vol.All(str, vol.Length(min=1)),
    }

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
            result = await _links(hass, msg)
            check()
            connection.send_result(msg["id"], result)

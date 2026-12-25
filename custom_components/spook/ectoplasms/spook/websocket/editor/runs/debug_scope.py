"""Send a bounded view of the current action's scope with its breakpoint hit."""

from __future__ import annotations

from collections.abc import Mapping
from inspect import currentframe
from itertools import islice
from math import isfinite
import re
from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from homeassistant.core import callback
from homeassistant.helpers import script, trace
from homeassistant.helpers.dispatcher import (
    DATA_DISPATCHER,
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.script_variables import ScriptRunVariables
from homeassistant.util.hass_dict import HassKey

from ......base.websocket import (
    ERR_NOT_LOADED,
    AbstractSpookWebSocketCommand,
    async_end_with_spook,
)
from ......const import DOMAIN
from ....editor.capabilities import DEBUG_SCOPE
from ....editor.session import current_session, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

_STOPS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey("spook_debug_scope_stops")
_MAX_DEPTH = 4
_MAX_METADATA = 128
_TOKEN_LENGTH = 32
_PRIVATE = re.compile(
    r"pass|secret|token|key|auth|pin|code|credential|cookie|signature|webhook|session|latitude|longitude|phone|otp|pwd|account|salary|address|postal|card_number|(?:^|_)(?:lat|lon|lng|gps|ssn|iban)(?:_|$)|[a-f0-9]{32}",
    re.IGNORECASE,
)
_NUMERIC = frozenset(
    [
        "brightness",
        "brightness_pct",
        "count",
        "current_position",
        "delay",
        "dim_level",
        "duration",
        "hours",
        "level",
        "lux",
        "milliseconds",
        "minutes",
        "percentage",
        "position",
        "seconds",
        "speed",
        "transition",
        "volume_level",
    ]
)
_FIELDS = _NUMERIC | {
    "items",
    "first",
    "last",
    "item",
    "result",
    "results",
    "data",
    "state",
    "attributes",
    "value",
    "enabled",
    "ready",
    "done",
    "note",
    "success",
}


def _safe_key(key: object) -> bool:
    """Hide identifiers which could themselves be secrets."""
    return (
        isinstance(key, str)
        and bool(re.fullmatch(r"[a-zA-Z_]\w{0,63}", key, re.ASCII))
        and (key == "sleeping" or not _PRIVATE.search(key))
        and not (
            len(key) >= _TOKEN_LENGTH
            and re.search("[A-Z]", key)
            and re.search("[a-z]", key)
            and re.search("[0-9]", key)
        )
    )


def _metadata(name: str, data: Mapping[str, Any]) -> list[dict[str, str]]:
    """Do not walk event payloads, state attributes or user context."""
    allowed = {"entity_id": r"[a-z0-9_]+\.[a-z0-9_]+"}
    if name == "trigger":
        allowed.update(platform=r"[a-z0-9_]+", idx=r"[0-9]{1,6}")
    else:
        allowed.update(state=r"on|off|unavailable|unknown")
    return [
        {"name": key, "value": value}
        for key, pattern in allowed.items()
        if isinstance(value := data.get(key), str)
        and len(value) <= _MAX_METADATA
        and re.fullmatch(pattern, value)
        and not _PRIVATE.search(value)
    ]


# pylint: disable-next=too-few-public-methods
class _Projection:
    """Share one node budget across all variables at a single stop."""

    remaining = 500

    def row(
        self, name: str, value: Any, depth: int, *, repeat_index: bool = False
    ) -> dict[str, Any]:
        """Project one supported value without calling arbitrary string conversions."""
        self.remaining -= 1
        children: list[dict[str, Any]] = []
        if value is None:
            summary = "Null"
        elif isinstance(value, bool):
            summary = "true" if value else "false"
        elif type(value) in (float, int):
            summary = (
                str(value)
                if (name in _NUMERIC or repeat_index)
                and abs(value) <= 2**53
                and isfinite(value)
                else "Number hidden"
            )
        elif isinstance(value, (dict, list, tuple)):
            mapping = isinstance(value, dict)
            unit = "field" if mapping else "item"
            summary = f"{len(value)} {unit}{'' if len(value) == 1 else 's'}"
            if depth < _MAX_DEPTH and name.lower() not in {
                "payload",
                "event",
                "context",
                "this",
                "trigger",
            }:
                entries = value.items() if mapping else enumerate(value)
                for index, (key, item) in enumerate(islice(entries, 50)):
                    if self.remaining <= 0:
                        break
                    if mapping and (
                        not _safe_key(key)
                        or key.lower()
                        in {"payload", "event", "context", "trigger", "this"}
                    ):
                        continue
                    is_index = depth == 0 and name == "repeat" and key == "index"
                    label = (
                        (key if key in _FIELDS or is_index else f"Field {index + 1}")
                        if mapping
                        else f"[{index}]"
                    )
                    children.append(
                        self.row(label, item, depth + 1, repeat_index=is_index)
                    )
        else:
            summary = "Text hidden"
        return {
            "name": name,
            "value": summary,
            **({"children": children} if children else {}),
        }


def _snapshot(values: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Materialize display rows immediately, never retaining live objects."""
    projection = _Projection()
    result: list[dict[str, Any]] = []
    for name in ("trigger", "this"):
        if isinstance(data := values.get(name), Mapping):
            children = _metadata(name, data)
            result.append(
                {
                    "name": name,
                    "value": "Trigger" if name == "trigger" else "Entity",
                    "children": children,
                }
            )
    for key, value in islice(values.items(), 100):
        if projection.remaining <= 0:
            break
        if _safe_key(key) and key not in {"trigger", "this", "context"}:
            result.append(projection.row(key, value, 0))
    return result


def _parallel_scope() -> list[dict[str, Any]] | None:
    """Project the exact branch that synchronously dispatched this breakpoint."""
    # Core passes only non_parallel_scope to trace_action. The full mapping is
    # still on the calling script run. Never search other tasks or reconstruct
    # it from sibling traces. If Core changes this call site, omit the snapshot.
    # pylint: disable=protected-access
    frame = currentframe()
    try:
        for _ in range(16):
            if frame is None:
                break
            if frame.f_code is script.trace_action.__aenter__.__code__:
                action = frame.f_locals.get("self")
                frame = frame.f_back
                if (
                    frame is None
                    or frame.f_code is not script._ScriptRun._async_step.__code__  # noqa: SLF001
                ):
                    return None
                run = frame.f_locals.get("self")
                variables = run._variables  # noqa: SLF001
                if (
                    isinstance(variables, ScriptRunVariables)
                    and variables.non_parallel_scope is action._variables  # noqa: SLF001
                    and run._stop is action._stop  # noqa: SLF001
                ):
                    return _snapshot(variables.data)
                return None
            frame = frame.f_back
    finally:
        del frame
    return None


def _current_scope(key: str, run_id: str, node: str) -> list[dict[str, Any]] | None:
    """Read the action task's snapshot before leaving its synchronous callback."""
    # Core exposes a partial scope for parallel branches. A future Core may
    # move this context variable. In either case still deliver the native hit.
    snapshot = getattr(trace, "variables_cv", None)
    if snapshot is None:
        return None
    try:
        if (
            trace.trace_id_get() == (key, run_id)
            and trace.trace_path_get() == node
            and isinstance(scope := snapshot.get(), dict)
        ):
            if "/parallel/" in node:
                return _parallel_scope()
            return _snapshot(scope)
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        # A custom object must never swallow the breakpoint hit or be logged.
        return None
    return None


def _resume_if_last(hass: HomeAssistant) -> None:
    """Mirror Core's trace/debug/breakpoint/subscribe cleanup across clients."""
    # Core counts every dispatcher listener, including ours, as a debugger.
    if not hass.data.get(DATA_DISPATCHER, {}).get(script.SCRIPT_BREAKPOINT_HIT):
        script.breakpoint_clear_all(hass)
        async_dispatcher_send(hass, script.SCRIPT_DEBUG_CONTINUE_ALL)


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Replace the native breakpoint subscription for a single attached document."""

    command = DEBUG_SCOPE
    admin_only = True
    schema = {
        vol.Required("domain"): vol.In(("script", "automation")),
        vol.Required("item_id"): vol.All(str, vol.Length(min=1, max=255)),
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Observe only this negotiated session until it ends or Spook unloads."""
        msg_id = msg["id"]
        with editor_request(hass, connection, msg_id) as check:
            check()
            if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
                connection.send_error(
                    msg_id, ERR_NOT_LOADED, "Spook is not loaded right now."
                )
                return
            session = current_session(hass, connection)
            if session is None:
                return
            target = f"{msg['domain']}.{msg['item_id']}"
            user_id = connection.user.id

            @callback
            def hit(key: str, run_id: str, node: str) -> None:
                if key != target or connection.subscriptions.get(msg_id) is not stop:
                    return
                if (
                    current_session(hass, connection) is not session
                    or not connection.user.is_admin
                    or connection.user.id != user_id
                ):
                    hass.loop.call_soon(unload)
                    return
                event: dict[str, Any] = {
                    "domain": msg["domain"],
                    "item_id": msg["item_id"],
                    "run_id": run_id,
                    "node": node,
                }
                if (rows := _current_scope(key, run_id, node)) is not None:
                    event["scope"] = rows
                connection.send_event(msg_id, event)

            @callback
            def stop() -> None:
                remove()
                cancel_unload()
                session.debug_stops.discard(unload)
                _resume_if_last(hass)

            @callback
            def unload() -> None:
                if connection.subscriptions.pop(msg_id, None) is not stop:
                    return
                stop()
                connection.send_event(msg_id, {"ended": True})

            remove = async_dispatcher_connect(hass, script.SCRIPT_BREAKPOINT_HIT, hit)
            cancel_unload = async_end_with_spook(hass, _STOPS, entries[0], unload)
            session.debug_stops.add(unload)
            connection.subscriptions[msg_id] = stop
            connection.send_result(msg_id)

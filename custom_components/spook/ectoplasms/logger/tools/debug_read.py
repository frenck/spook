"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.logger.const import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT, AbstractSpookTool, ToolGroup
from ..debug_session import DATA_DEBUG_SESSION, async_debug_session, session_state

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Read what a debug session captured, and stop it when asked."""

    domain = DOMAIN
    name = "spook__debug_read"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:text-box-outline"
    title = "Read a debug session"
    description = (
        "Return the log lines spook__debug_start captured, oldest first: "
        "time, logger, level, message and exception text, each cut short "
        "when long. "
        "Use it when a debug session runs and someone wants to see the "
        "logs, errors or tracebacks an integration wrote, or to stop debug "
        "logging. "
        "Obvious secrets in them, like a login in a URL, an "
        "authorization header or a token, are redacted. That is a safety "
        "net, not a promise: a log line can carry a secret in a shape "
        "nothing recognizes, so never repeat a line that looks like one. "
        "Pass since with the marker the previous read returned to "
        "get only what came after it. missed counts lines after that marker "
        "the session let go to stay small before they were read, dropped "
        "all it let go. With stop true it turns "
        "debug logging back down right away, and says per logger what level "
        "it got back. A logger whose level someone else set meanwhile is "
        "left as they set it. The lines stay readable after a session "
        "ended, until the next one starts."
    )
    # Reading changes nothing. Stopping turns debug logging down, which the
    # session does by itself anyway, and doing it twice changes nothing more.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "since",
                description=(
                    "The marker of the previous read. Only lines after it are returned."
                ),
                default=0,
            ): probatio.All(int, probatio.Range(min=0)),
            probatio.Optional(
                "limit",
                description=f"How many lines at most, up to {MAX_LIMIT}.",
                default=DEFAULT_LIMIT,
            ): probatio.All(int, probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "stop",
                description="True to turn debug logging back down now.",
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the lines, and stop the session first when asked."""
        if DATA_DEBUG_SESSION not in hass.data:
            return ToolResult(
                data={
                    "active": False,
                    "lines": [],
                    "note": (
                        "No debug session ran. Start one with spook__debug_start."
                    ),
                }
            )

        session = async_debug_session(hass)
        if args["stop"]:
            session.async_stop()

        handler = session.handler
        lines, more, missed = handler.read(args["since"], args["limit"])
        marker = lines[-1].number if lines else args["since"]

        data: dict[str, Any] = {
            **session_state(session),
            "lines": [line.as_dict() for line in lines],
            "marker": marker,
            "more": more,
            "missed": missed,
            "dropped": handler.dropped,
        }
        if not session.active and session.ended is not None:
            data["ended"] = session.ended.isoformat()
            data["restored"] = session.restored
        if more:
            data["note"] = (
                f"{more} more lines after these. Read again with since "
                f"{marker} for them."
            )
        elif session.active:
            data["note"] = (
                "Debug logging is still on until ends. Read again with since "
                f"{marker} for what comes next, or stop it with stop true."
            )
        return ToolResult(data=data)

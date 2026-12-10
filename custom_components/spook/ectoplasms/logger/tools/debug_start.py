"""Spook - Your homie."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.logger.const import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import DATA_TOOLS, AbstractSpookTool, ToolGroup, error
from ..debug_session import (
    DEFAULT_MINUTES,
    MAX_LINES,
    MAX_MINUTES,
    UnknownIntegrationError,
    async_debug_session,
    async_loggers_of,
    session_state,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# How many integrations, and named loggers, one call turns up at most.
MAX_NAMES = 20

_LOGGER_NAME = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$")

# Debug for all of Home Assistant at once floods the log, and the lines of
# the one thing being looked at drown in it.
_TOO_BROAD = frozenset(
    {"root", "homeassistant", "homeassistant.components", "custom_components"}
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Turn debug logging up for a while, and capture what it brings."""

    domain = DOMAIN
    name = "spook__debug_start"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:bug-outline"
    title = "Start a debug session"
    description = (
        "Turn on debug logging for one or more integrations, by domain like "
        "hue or zha (with every logger the integration logs through, as "
        "Enable debug logging on the integration page does), or for named "
        "Python loggers like zigpy or homeassistant.core, for a few minutes. "
        "Use it when someone wants debug logs, verbose logging or more "
        "detail on why an integration, device or connection misbehaves, "
        "errors or drops out, or for a bug report. "
        "What they log is captured in memory, read it with "
        "spook__debug_read. It turns itself back down when the time is up, "
        "when spook__debug_read is called with stop true, and when Spook "
        "unloads: every logger gets back exactly the level it had, also a "
        "level the logger integration or the person set. A level someone "
        "sets meanwhile, through the logger integration's actions or the "
        "integration page, wins: that logger is left as they set it. "
        "Starting again adds loggers and extends the session from now, "
        "never a second capture. While it runs, the debug lines also go to "
        "Home Assistant's own log. Keeps the last "
        f"{MAX_LINES} lines, and counts what it dropped. Refused: an "
        "integration Home Assistant does not know, and loggers for all of "
        "Home Assistant at once, like homeassistant or the root logger."
    )
    # It changes how much Home Assistant logs, and changes it back by itself.
    # Calling it again extends the time, nothing more.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "integrations",
                description=(
                    "Integration domains, like hue or zwave_js, with every "
                    "logger they log through."
                ),
                default=list,
            ): probatio.All([str], probatio.Length(max=MAX_NAMES)),
            probatio.Optional(
                "loggers",
                description=(
                    "Python logger names, like zigpy or homeassistant.helpers.template."
                ),
                default=list,
            ): probatio.All([str], probatio.Length(max=MAX_NAMES)),
            probatio.Optional(
                "minutes",
                description=(
                    f"How long, from now, at most {MAX_MINUTES}. Debug "
                    "logging is turned back down after."
                ),
                default=DEFAULT_MINUTES,
            ): probatio.All(
                probatio.Coerce(float),
                probatio.Range(min=0, min_included=False, max=MAX_MINUTES),
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the loggers, check them, and turn them up."""
        domains = [domain.strip().lower() for domain in args["integrations"]]
        named = [name.strip() for name in args["loggers"]]
        if not domains and not named:
            return error("Name at least one integration or logger to debug.")

        for name in named:
            if not _LOGGER_NAME.match(name):
                return error(f"{name!r} is not a Python logger name.")
            if name in _TOO_BROAD:
                return error(
                    f"{name} covers all of Home Assistant, and floods the log. "
                    "Name the integration or the library to look at."
                )

        loggers = set(named)
        for domain in domains:
            try:
                loggers |= await async_loggers_of(hass, domain)
            except UnknownIntegrationError:
                return error(
                    f"Home Assistant knows no integration {domain}. Nothing "
                    "was turned up."
                )

        # Spook may have unloaded while the loggers were looked up. A session
        # started now would have nobody to turn it down but its timer.
        if DATA_TOOLS not in hass.data:
            return error("Spook unloaded meanwhile. Nothing was turned up.")

        session = async_debug_session(hass)
        added = session.async_start(loggers, args["minutes"])

        return ToolResult(
            data={
                **session_state(session),
                "added": added,
                "note": (
                    "Debug logging is on for these loggers until ends, and "
                    "each gets back the level it had then. Reproduce the problem, then read "
                    "the lines with spook__debug_read. Stop it with stop true "
                    "once you have what you need."
                ),
            }
        )

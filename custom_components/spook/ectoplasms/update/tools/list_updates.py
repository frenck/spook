"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.update import DOMAIN
from homeassistant.const import STATE_ON
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)
from ....system.update_tools import row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the updates of this Home Assistant."""

    domain = DOMAIN
    name = "spook__list_updates"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:package-up"
    title = "List updates"
    description = (
        "List the updates waiting in Home Assistant: Home Assistant itself, "
        "its apps, integrations, and devices with firmware. "
        "Use it when someone asks what can be updated, which updates or "
        "upgrades are available, whether they are up to date, or about new "
        "firmware or versions. "
        "Each with its "
        "installed and latest version, a short release summary and link, "
        "whether it is skipped, being installed right now, or installs by "
        "itself, and what it supports: installing, a specific version, a "
        "backup first, release notes. Answers 'what can be updated' and "
        "'is the update done yet'. Use spook__release_notes for what changed, "
        "spook__install_update to install one, spook__skip_update to skip one."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "include_all",
                description=(
                    "Also list what is up to date, skipped or unavailable, "
                    "not only what has an update waiting (default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of updates to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the update entities, by name.

        From the state machine, as the updates page reads them. On is an
        update waiting: a skipped one is off, and so is one that is up to
        date. Nothing is asked of the integrations behind them.
        """
        states = hass.states.async_all(DOMAIN)
        waiting = [state for state in states if state.state == STATE_ON]
        listed = sorted(
            states if args["include_all"] else waiting,
            key=lambda state: (state.name.casefold(), state.entity_id),
        )

        return ToolResult(
            data={
                "total": len(listed),
                "updates_waiting": len(waiting),
                "updates": [row(state) for state in listed[: args["limit"]]],
            }
        )

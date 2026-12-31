"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, ToolGroup
from ....system.apps import AbstractSpookAppTool
from ....system.resolution import (
    UNHEALTHY,
    UNSUPPORTED,
    async_resolution,
    issue_row,
    reasons,
    suggestion_row,
)

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """List what the Supervisor finds wrong with the system."""

    name = "spook__system_issues"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "spook:wrench-alert"
    title = "List the system's issues"
    description = (
        "List what the Supervisor's resolution center finds wrong with the "
        "system. Gives each issue with its type, what it is about and what "
        "it means, the suggestions that fix it with their uuid, what applying "
        "each does and what it restarts, and the reasons the system is unhealthy or "
        "unsupported, each explained. Use it when someone asks why their "
        "system is unhealthy or unsupported, what the Supervisor complains "
        "about, or what is wrong with the host, disks, network storage or "
        "apps. For Spook's repairs, use spook__list_ghosts instead. A code "
        "Spook has no words for has explanation null: say the code, do not "
        "guess. Apply or dismiss a suggestion with spook__apply_suggestion. "
        "These are the Supervisor's own issues, next to the repairs of Home "
        "Assistant itself. Changes nothing."
    )
    annotations = READ_ONLY
    doing = "read its resolution center"
    parameters = probatio.Schema({})

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """List the issues, their suggestions, and why the system is not well."""
        resolution = await async_resolution(client)
        info = resolution.info

        data: JsonObjectType = {
            "healthy": not info.unhealthy,
            "supported": not info.unsupported,
            "unhealthy_reasons": reasons(info.unhealthy, UNHEALTHY),
            "unsupported_reasons": reasons(info.unsupported, UNSUPPORTED),
            "issues": [
                issue_row(issue, resolution.by_issue.get(issue.uuid.hex, []))
                for issue in info.issues
            ],
        }

        # Rare, but the Supervisor can hold a suggestion that fixes no issue
        # it lists. Left out, nobody would know it is there.
        if orphans := resolution.without_issue():
            data["other_suggestions"] = [suggestion_row(item) for item in orphans]

        if info.unhealthy:
            data["unhealthy_note"] = (
                "While the system is unhealthy, the Supervisor refuses updates, "
                "installing apps, and other jobs."
            )
        if info.unsupported:
            data["unsupported_note"] = (
                "An unsupported system keeps working, but it is not a setup "
                "the Home Assistant project supports."
            )
        if not info.issues and not info.unhealthy and not info.unsupported:
            data["note"] = "The Supervisor finds nothing wrong."
        return ToolResult(data=data)

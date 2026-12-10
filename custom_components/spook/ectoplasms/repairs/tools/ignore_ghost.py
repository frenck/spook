"""Spook - Your homie."""

from __future__ import annotations

import probatio

from homeassistant.components.repairs import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations

from ....issues.tools import AbstractSpookIgnoreTool
from ....llm_tools.base import ToolGroup


# What it does lives in the base it shares with the other ignore tool.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookIgnoreTool):
    """Ignore a repair issue, for good or until a time, Spook's or another's."""

    domain = DOMAIN
    name = "spook__ignore_ghost"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:asleep"
    title = "Ignore a repair issue"
    description = (
        "Ignore one repair issue, the same as selecting ignore in the Repairs "
        "dashboard. Use it when someone wants to hide, dismiss, silence or "
        "snooze a repair they do not care about, for good or for a while. "
        "Spook's own ghosts by default, or any integration's issue from "
        "repairs__get_issues when its domain is given. With until, only until "
        "then: it comes back by itself, a restart in between included, like "
        "the repairs.snooze action. Refuses an issue of another integration "
        "that the dashboard has no ignore for, like one that comes with a fix."
    )
    # Undone with spook__unignore_ghost, and ignoring it twice is ignoring it.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = AbstractSpookIgnoreTool.parameters.extend(
        {
            probatio.Optional(
                "until",
                description=(
                    "When it comes back, as an ISO 8601 date and time, like "
                    "'2027-01-15T09:00:00', in Home Assistant's time zone "
                    "unless it says otherwise. Leave it out to ignore it for "
                    "good. Ignoring without it ends an earlier until."
                ),
            ): str,
        }
    )
    ignore = True
    undo_tool = "spook__unignore_ghost"

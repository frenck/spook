"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.repairs import DOMAIN

from ....issue_tools import AbstractSpookIgnoreTool


# What it does lives in the base it shares with the other ignore tool.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookIgnoreTool):
    """Ignore a repair issue, Spook's own or another integration's."""

    domain = DOMAIN
    name = "spook__ignore_ghost"
    title = "Ignore a repair issue"
    description = (
        "Ignore one repair issue, the same as selecting ignore in the Repairs "
        "dashboard. Spook's own ghosts by default, or any integration's issue "
        "from repairs__get_issues when its domain is given. Refuses an issue "
        "of another integration that the dashboard has no ignore for, like "
        "one that comes with a fix."
    )
    ignore = True
    undo_tool = "spook__unignore_ghost"

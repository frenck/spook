"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.repairs import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations

from ....issues.tools import AbstractSpookIgnoreTool
from ....llm_tools.base import ToolGroup


# What it does lives in the base it shares with the other ignore tool.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookIgnoreTool):
    """Stop ignoring a repair issue, Spook's own or another integration's."""

    domain = DOMAIN
    name = "spook__unignore_ghost"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:looking"
    title = "Stop ignoring a repair issue"
    description = (
        "Stop ignoring one repair issue, so it shows up again. Use it when "
        "someone wants an ignored or snoozed repair back, or to undo an "
        "ignore. Spook's own ghosts by default, or any integration's issue "
        "from repairs__get_issues when its domain is given."
    )
    # Undone with spook__ignore_ghost, and an issue shown is shown.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    ignore = False
    undo_tool = "spook__ignore_ghost"

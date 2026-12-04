"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.repairs import DOMAIN

from ....issue_tools import AbstractSpookIgnoreTool


# What it does lives in the base it shares with the other ignore tool.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookIgnoreTool):
    """Stop ignoring a repair issue, Spook's own or another integration's."""

    domain = DOMAIN
    name = "spook__unignore_ghost"
    title = "Stop ignoring a repair issue"
    description = (
        "Stop ignoring one repair issue, so it shows up again. Spook's own "
        "ghosts by default, or any integration's issue from "
        "repairs__get_issues when its domain is given."
    )
    ignore = False
    undo_tool = "spook__ignore_ghost"

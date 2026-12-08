"""Spook - Your homie. What the tools about backups share.

What only the tools need: the state of the backups in words a model
reads, and the backup manager or why there is none. What the actions need
too lives in `backups.py`. Kept here rather than in one of the tools, so
none of them imports another.
"""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.helpers import issue_registry as ir

from ..llm_tools.base import AbstractSpookTool, error
from .backups import BACKUP_DOMAIN, BLOCKED, IDLE, async_get_backup_manager

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult
    from homeassistant.util.json import JsonObjectType


# The backup integration keeps one issue about the automatic backup. Made
# when one fails, and deleted once one reaches every location with all it
# should hold. Its translation key says what went wrong.
_AUTOMATIC_BACKUP_FAILED: Final = "automatic_backup_failed"
_WHAT_WENT_WRONG: Final = {
    "automatic_backup_failed_create": (
        "The backup could not be made. The log of Home Assistant says why."
    ),
    "automatic_backup_failed_upload_agents": (
        "The backup was made, but did not reach every location."
    ),
    "automatic_backup_failed_addons": (
        "The backup was made, but without some of the apps."
    ),
    "automatic_backup_failed_folders": (
        "The backup was made, but without some of the folders."
    ),
    "automatic_backup_failed_agents_addons_folders": (
        "The backup was made, with errors."
    ),
}

# Its placeholders name what failed, the way the backup page names them:
# a location by its name, or its ID when it was not there at all. Joined
# into one text by Home Assistant, and handed on like that: a name can
# hold a comma too.
_WHAT_FAILED: Final = {
    "failed_agents": "failed_locations",
    "failed_addons": "failed_apps",
    "failed_folders": "failed_folders",
}

# What the issue puts in a placeholder that names nothing.
_NOTHING: Final = "-"


def _iso(when: datetime | None) -> str | None:
    """Return a moment the way a model reads it best, None for never."""
    return None if when is None else when.isoformat()


def _last_automatic_backup_failed(manager: BackupManager) -> bool | None:
    """Return whether the last automatic backup failed, None when unknown.

    Every attempt is stamped when it starts, and only one that reached every
    location is stamped as completed. So an attempt after the last
    completion failed, unless it is still running. A running backup could
    be that one, so then it is not known yet.
    """
    config = manager.config.data
    if (attempted := config.last_attempted_automatic_backup) is None:
        return None

    if manager.state != IDLE:
        return None

    completed = config.last_completed_automatic_backup
    return completed is None or completed < attempted


def _last_automatic_backup_problem(manager: BackupManager) -> JsonObjectType | None:
    """Return what went wrong with the last automatic backup, None for nothing.

    What the issue of the backup integration says, and nothing more. Not
    while the manager is busy: that could be the next attempt, which
    replaces the issue or deletes it.
    """
    if manager.state != IDLE:
        return None

    issue = ir.async_get(manager.hass).async_get_issue(
        BACKUP_DOMAIN, _AUTOMATIC_BACKUP_FAILED
    )
    if issue is None or issue.translation_key is None:
        return None

    problem: JsonObjectType = {
        # A key this does not know yet is still better than nothing.
        "what": _WHAT_WENT_WRONG.get(issue.translation_key, issue.translation_key),
    }
    placeholders = issue.translation_placeholders or {}
    for placeholder, field in _WHAT_FAILED.items():
        if (named := placeholders.get(placeholder)) and named != _NOTHING:
            problem[field] = named
    return problem


def status(manager: BackupManager) -> JsonObjectType:
    """Return where the backups stand, as the top of the backup page shows it."""
    config = manager.config.data
    answer: JsonObjectType = {
        # Idle, or busy: making, receiving or restoring a backup, or
        # blocked while Home Assistant starts.
        "state": str(manager.state),
        "automatic_backups_configured": config.automatic_backups_configured,
        "automatic_backup_locations": list(config.create_backup.agent_ids),
        "last_attempted_automatic_backup": _iso(config.last_attempted_automatic_backup),
        "last_completed_automatic_backup": _iso(config.last_completed_automatic_backup),
        "last_automatic_backup_failed": _last_automatic_backup_failed(manager),
        "next_automatic_backup": _iso(config.schedule.next_automatic_backup),
    }

    # Also when it did not fail: made without some apps still counts as made.
    if (problem := _last_automatic_backup_problem(manager)) is not None:
        answer["last_automatic_backup_problem"] = problem
    return answer


def busy(manager: BackupManager) -> ToolResult | None:
    """Return the answer for a manager that cannot start a backup now, if so.

    The manager starts one only when it is idle, and says why not with an
    error that names its state. This says it in words.
    """
    if (state := str(manager.state)) == IDLE:
        return None

    if state == BLOCKED:
        return error(
            "Home Assistant is still starting, and backups wait until it is "
            "done. Try again in a minute."
        )

    return error(
        f"The backup manager is busy right now ({state}): a backup is being "
        "made, uploaded or restored. One at a time. spook__list_backups "
        "shows its state, which is idle again once it is done."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class AbstractSpookBackupTool(AbstractSpookTool):
    """What every backup tool shares: the backup manager, or why there is none."""

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Get the backup manager, then run."""
        if (manager := async_get_backup_manager(hass)) is None:
            return error(
                "The backup integration of Home Assistant is not available "
                "right now. Try again once Home Assistant has started."
            )

        return await self._async_run_with(hass, manager, args, llm_context)

    @abstractmethod
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        manager: BackupManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Do what the tool does, with the backup manager at hand."""

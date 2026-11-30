"""Spook - Your homie. What the tools about backups share.

The backup integration's manager makes, keeps and lists the backups, on a
Home Assistant Operating System too: there it hands the work to the
Supervisor, and stays the one to ask. These tools ask it what its panel
asks it. Kept here rather than in one of the tools, so none of them
imports another.
"""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError

from .llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolResult
    from homeassistant.util.json import JsonObjectType

BACKUP_DOMAIN: Final = "backup"

# By value: importing the backup integration needs its libraries, and those
# are only there once it is set up. Every tool module is imported when Spook
# sets up, whether the backup integration is there or not.
IDLE: Final = "idle"
BLOCKED: Final = "blocked"


def _iso(when: datetime | None) -> str | None:
    """Return a moment the way a model reads it best, None for never."""
    return None if when is None else when.isoformat()


@callback
def _async_manager(hass: HomeAssistant) -> BackupManager | None:
    """Return the backup manager, or None when there is none."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.backup import async_get_manager  # noqa: PLC0415

    try:
        return async_get_manager(hass)
    except HomeAssistantError:
        return None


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


def status(manager: BackupManager) -> JsonObjectType:
    """Return where the backups stand, as the top of the backup page shows it."""
    config = manager.config.data
    return {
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
        if (manager := _async_manager(hass)) is None:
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

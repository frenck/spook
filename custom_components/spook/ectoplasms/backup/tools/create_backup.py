"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....system.backup_tools import AbstractSpookBackupTool, busy, status
from ....system.backups import BACKUP_DOMAIN

if TYPE_CHECKING:
    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_SET_UP = (
    "Automatic backups are not set up in this Home Assistant, so there are "
    "no settings to make a backup with: where it goes, what it holds, its "
    "encryption key. The user sets them up once under Settings > System > "
    "Backups. This tool does not choose them for the user."
)


def _keeps_a_number_of_copies(manager: BackupManager) -> bool:
    """Return whether the settings keep only so many automatic backups.

    After every backup the manager deletes the oldest automatic ones beyond
    that number, for all locations or per location.
    """
    config = manager.config.data
    return config.retention.copies is not None or any(
        agent.retention is not None and agent.retention.copies is not None
        for agent in config.agents.values()
    )


def _refusal(manager: BackupManager) -> ToolResult | None:
    """Return why no backup can be started now, or None if one can."""
    if (refusal := busy(manager)) is not None:
        return refusal

    config = manager.config.data
    if not config.automatic_backups_configured or not config.create_backup.agent_ids:
        return error(_NOT_SET_UP)

    # The manager makes the backup when at least one location is there.
    if not any(
        agent_id in manager.backup_agents for agent_id in config.create_backup.agent_ids
    ):
        return error(
            "None of the locations the automatic backup goes to is "
            f"available right now: {', '.join(config.create_backup.agent_ids)}. "
            "Their integrations may be starting, or not set up anymore. "
            "Settings > System > Backups shows which."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookBackupTool):
    """Make a backup with the automatic backup settings."""

    domain = BACKUP_DOMAIN
    name = "spook__create_backup"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "spook:backup-plus"
    title = "Make a backup"
    description = (
        "Make a backup now, with the automatic backup settings of the user: "
        "the same locations, contents and encryption as the scheduled backups. "
        "Use it when someone wants to back up now, make a backup or snapshot "
        "before an update, upgrade or big change, or keep a copy of their "
        "configuration safe. Like 'Back up now' on the backup page of Home "
        "Assistant, and the backup.create_automatic action. Good before a big "
        "change, like installing an update. The backup runs in the background "
        "and can take minutes: the result says it started, and "
        "spook__list_backups shows it once it is done. Only when automatic "
        "backups are set up, and only one backup at a time. Afterwards the "
        "settings may delete the oldest automatic backups beyond the number "
        "they keep, as after every automatic backup."
    )
    # It can delete old backups by the user's own settings, and it sends
    # the backup to every location, the cloud and the network too.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=True
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        manager: BackupManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Start the backup, and do not wait for it.

        As the `backup/generate_with_automatic_settings` websocket command
        of the backup page does: the same settings as the
        `backup.create_automatic` action, which waits for the backup to be
        done, and that can take longer than a conversation does.
        """
        if (refusal := _refusal(manager)) is not None:
            return refusal

        config = manager.config.data
        try:
            new_backup = await manager.async_initiate_backup(
                agent_ids=config.create_backup.agent_ids,
                include_addons=config.create_backup.include_addons,
                include_all_addons=config.create_backup.include_all_addons,
                include_database=config.create_backup.include_database,
                include_folders=config.create_backup.include_folders,
                include_homeassistant=True,
                name=config.create_backup.name,
                password=config.create_backup.password,
                with_automatic_settings=True,
            )
        except HomeAssistantError as err:
            return error(f"The backup could not be started: {err}")

        note = (
            "The backup runs in the background, and can take minutes. Home "
            "Assistant keeps running meanwhile. spook__list_backups shows "
            "the new backup once it is done, and the state idle again. "
            "Should it fail, or miss a location, an app or a folder, "
            "spook__list_backups says which, and what went wrong."
        )
        if _keeps_a_number_of_copies(manager):
            note += (
                " Once it is done, the backup settings delete the oldest "
                "automatic backups beyond the number they keep."
            )

        return ToolResult(
            data={
                "action": "backup_started",
                "backup_job_id": new_backup.backup_job_id,
                **status(manager),
                "note": note,
            }
        )

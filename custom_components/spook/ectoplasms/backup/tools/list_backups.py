"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....backup_tools import AbstractSpookBackupTool, status
from ....backups import BACKUP_DOMAIN, location_name, newest_first, row
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT

if TYPE_CHECKING:
    from homeassistant.components.backup.manager import BackupManager, ManagerBackup
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


_FAILED: Final = ("failed_locations", "failed_apps", "failed_folders")


def _row(manager: BackupManager, backup: ManagerBackup) -> JsonObjectType:
    """Return a backup the way a model reads it best.

    The row of the `backup.list` action, which keeps every field so a
    template can count on it. A model pays for every word, so what did not
    fail is left out here, and a location that failed gets its name too:
    its ID alone does not say which one it is.
    """
    described = row(manager, backup)
    described["failed_locations"] = [
        {"id": agent_id, "name": location_name(manager, agent_id)}
        for agent_id in backup.failed_agent_ids
    ]

    for failed in _FAILED:
        if not described[failed]:
            del described[failed]
    return described


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookBackupTool):
    """List the backups of this Home Assistant."""

    domain = BACKUP_DOMAIN
    name = "spook__list_backups"
    title = "List backups"
    description = (
        "List the backups of Home Assistant, newest first, as its backup page "
        "shows them: name, date, age, size, where each is stored, whether it "
        "is encrypted, whether it was made automatically, what it holds, and "
        "which locations, apps and folders failed. Also the state of the "
        "backups: whether one is being made right now, when the last "
        "automatic backup was made, whether it failed and what went wrong, "
        "and when the next one is due. Answers 'do I have a recent backup' "
        "and 'is the backup done yet'. Use spook__create_backup to make one."
    )
    # Every location is asked for its own list, the cloud and the network too.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of backups to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        manager: BackupManager,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """List the backups, newest first.

        As the `backup/info` websocket command of the backup page gets them:
        from every location, with what failed for each. A location that
        could not be asked leaves the rest standing, so it is told rather
        than returned as an error.
        """
        backups, location_errors = await manager.async_get_backups()

        ordered = newest_first(backups.values())

        data: JsonObjectType = {
            **status(manager),
            "total": len(ordered),
            "backups": [_row(manager, backup) for backup in ordered[: args["limit"]]],
        }
        if location_errors:
            data["locations_not_reached"] = {
                agent_id: str(err) or type(err).__name__
                for agent_id, err in location_errors.items()
            }
            data["note"] = (
                "Some locations could not be asked for their backups, so "
                "backups kept only there are missing from this list."
            )

        return ToolResult(data=data)

"""Spook - Your homie."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import dt as dt_util

from ....backup_tools import BACKUP_DOMAIN, AbstractSpookBackupTool, status
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT

if TYPE_CHECKING:
    from homeassistant.components.backup.manager import BackupManager, ManagerBackup
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_SECONDS_PER_DAY = 86400
_BYTES_PER_MB = 1024 * 1024


def _made_at(backup: ManagerBackup) -> datetime | None:
    """Return when the backup was made, None when its date cannot be read.

    Always with a timezone, so it compares with now and with the others.
    """
    if (made_at := dt_util.parse_datetime(backup.date)) is None:
        return None
    return dt_util.as_utc(made_at)


def _row(manager: BackupManager, backup: ManagerBackup) -> JsonObjectType:
    """Return what the backup page shows of a backup."""
    made_at = _made_at(backup)
    age_days = (
        None
        if made_at is None
        else round((dt_util.utcnow() - made_at).total_seconds() / _SECONDS_PER_DAY, 1)
    )

    # Every location keeps the same file, so they report the same size.
    size = max((location.size for location in backup.agents.values()), default=0)

    return {
        "backup_id": backup.backup_id,
        "name": backup.name,
        "date": backup.date,
        "age_days": age_days,
        "size_mb": round(size / _BYTES_PER_MB, 1),
        # True: made with the automatic backup settings. False: made by hand.
        # None: made by another installation, or before Home Assistant kept
        # track of it.
        "automatic": backup.with_automatic_settings,
        "locations": [
            {
                "id": agent_id,
                "name": (
                    agent.name
                    if (agent := manager.backup_agents.get(agent_id))
                    else agent_id
                ),
                "encrypted": location.protected,
            }
            for agent_id, location in backup.agents.items()
        ],
        "failed_locations": list(backup.failed_agent_ids),
        "homeassistant_version": backup.homeassistant_version,
        "contents": {
            "homeassistant": backup.homeassistant_included,
            "database": backup.database_included,
            "apps": [addon.name or addon.slug for addon in backup.addons],
            "folders": [str(folder) for folder in backup.folders],
        },
        "failed_apps": [addon.name or addon.slug for addon in backup.failed_addons],
        "failed_folders": [str(folder) for folder in backup.failed_folders],
    }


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
        "is encrypted, whether it was made automatically, and what it holds. "
        "Also the state of the backups: whether one is being made right now, "
        "when the last automatic backup was made, whether it failed, and when "
        "the next one is due. Answers 'do I have a recent backup' and 'is the "
        "backup done yet'. Use spook__create_backup to make one."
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

        # A date that cannot be read sorts last, rather than not at all.
        oldest = datetime.min.replace(tzinfo=dt_util.UTC)
        ordered = sorted(
            backups.values(),
            key=lambda backup: _made_at(backup) or oldest,
            reverse=True,
        )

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

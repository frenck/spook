"""Spook - Your homie. What the backup tools and actions share.

The backup integration's manager makes, keeps and lists the backups, on a
Home Assistant Operating System too: there it hands the work to the
Supervisor, and stays the one to ask. Spook's tools and actions ask it what
its backup page asks it, and show a backup the way that page does.

Kept apart from the tools: the actions are there on every Home Assistant
Spook runs on, the tools only on one that can hold them.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.backup.manager import BackupManager, ManagerBackup
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

BACKUP_DOMAIN: Final = "backup"

# By value: importing the backup integration needs its libraries, and those
# are only there once it is set up. Every tool and action module is imported
# when Spook sets up, whether the backup integration is there or not.
IDLE: Final = "idle"
BLOCKED: Final = "blocked"

_SECONDS_PER_DAY = 86400
_BYTES_PER_MB = 1024 * 1024


@callback
def async_get_backup_manager(hass: HomeAssistant) -> BackupManager | None:
    """Return the backup manager, or None when there is none."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.backup import async_get_manager  # noqa: PLC0415

    try:
        return async_get_manager(hass)
    except HomeAssistantError:
        return None


def made_at(backup: ManagerBackup) -> datetime | None:
    """Return when the backup was made, None when its date cannot be read.

    Always with a timezone, so it compares with now and with the others.
    """
    if (when := dt_util.parse_datetime(backup.date)) is None:
        return None
    return dt_util.as_utc(when)


def newest_first(backups: Iterable[ManagerBackup]) -> list[ManagerBackup]:
    """Return the backups newest first, as the backup page lists them.

    A date that cannot be read sorts last, rather than not at all.
    """
    oldest = datetime.min.replace(tzinfo=dt_util.UTC)
    return sorted(backups, key=lambda backup: made_at(backup) or oldest, reverse=True)


def location_name(manager: BackupManager, agent_id: str) -> str:
    """Return the name the backup page shows for a location, or its ID.

    Only a location that is there has a name: one whose integration is gone
    or not loaded is known by its ID alone.
    """
    if (agent := manager.backup_agents.get(agent_id)) is None:
        return agent_id
    return agent.name


def row(manager: BackupManager, backup: ManagerBackup) -> JsonObjectType:
    """Return what the backup page shows of a backup."""
    when = made_at(backup)
    age_days = (
        None
        if when is None
        else round((dt_util.utcnow() - when).total_seconds() / _SECONDS_PER_DAY, 1)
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
                "name": location_name(manager, agent_id),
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

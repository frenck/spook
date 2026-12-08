"""Spook - Your homie. What the backup actions share.

The backup manager, whether it can start something now, whether a backup
it made landed whole, and deleting backups the way the delete on the backup
page does.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import HomeAssistantError

from ...const import DOMAIN
from ...system.backups import BLOCKED, IDLE, async_get_backup_manager

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant


def get_manager(hass: HomeAssistant) -> BackupManager:
    """Return the backup manager, or say there is none yet."""
    if (manager := async_get_backup_manager(hass)) is None:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_not_ready",
        )
    return manager


def raise_if_busy(manager: BackupManager) -> None:
    """Refuse when the manager is making, receiving or restoring a backup.

    The manager starts a backup only when it is idle, and says why not with
    an error that names its state. This says it in words.
    """
    if (state := str(manager.state)) == IDLE:
        return

    if state == BLOCKED:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_starting",
        )

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="backup_busy",
        translation_placeholders={"state": state},
    )


def known_backup_ids(manager: BackupManager) -> set[str]:
    """Return the IDs of every backup the manager made or received so far.

    The manager does not hand back the ID of a new backup: with a
    Supervisor, it only knows it once the backup is done, and the job ID it
    does hand back is not it. It keeps track of every backup it made, so
    the new one is the one it did not know before.
    """
    return {known["backup_id"] for known in manager.known_backups.to_list()}


def new_backup_id(manager: BackupManager, known_before: set[str]) -> str | None:
    """Return the ID of the backup just made, after checking it landed whole.

    The manager does not raise when the backup could not be stored in a
    location, or left an app or folder out: the backup page shows it, an
    automation would not know. Not a backup to go on with, so this raises.
    """
    backup_id = next(
        (
            known["backup_id"]
            for known in manager.known_backups.to_list()
            if known["backup_id"] not in known_before
        ),
        None,
    )

    known = None if backup_id is None else manager.known_backups.get(backup_id)
    if known is not None and known.failed_agent_ids:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_not_stored",
            translation_placeholders={
                "backup_id": known.backup_id,
                "locations": ", ".join(known.failed_agent_ids),
            },
        )

    # With a Supervisor, an app or folder that could not be backed up
    # leaves it out, and the backup is made all the same.
    if known is not None and (known.failed_addons or known.failed_folders):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_incomplete",
            translation_placeholders={
                "backup_id": known.backup_id,
                "missing": ", ".join(
                    [addon.name or addon.slug for addon in known.failed_addons]
                    + [str(folder) for folder in known.failed_folders]
                ),
            },
        )

    return backup_id


def location_errors(errors: dict[str, Exception]) -> str:
    """Return what went wrong per location, for an error message."""
    return ", ".join(
        f"{agent_id} ({str(err) or type(err).__name__})"
        for agent_id, err in errors.items()
    )


def _failures(failed: dict[str, dict[str, Exception]]) -> str:
    """Return which backups could not be deleted where, for an error message."""
    return "; ".join(
        f"{backup_id} in {location_errors(errors)}"
        for backup_id, errors in failed.items()
    )


def _raise_if_busy_while_deleting(
    manager: BackupManager,
    deleted: list[str],
    failed: dict[str, dict[str, Exception]],
) -> None:
    """Refuse to delete on while a backup is made or restored.

    A restore reads the backup it restores, and it can start while another
    backup is being deleted. Once some were tried, the error says what is
    gone and what a location could not delete: stopping loses neither.
    """
    if not deleted and not failed:
        raise_if_busy(manager)
        return

    if str(manager.state) == IDLE:
        return

    if not failed:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_busy_stopped_deleting",
            translation_placeholders={"deleted": ", ".join(deleted)},
        )

    if not deleted:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_busy_stopped_after_failures",
            translation_placeholders={"failures": _failures(failed)},
        )

    raise HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="backup_busy_stopped_deleting_with_failures",
        translation_placeholders={
            "deleted": ", ".join(deleted),
            "failures": _failures(failed),
        },
    )


async def async_delete_backups(
    manager: BackupManager, backup_ids: Iterable[str]
) -> None:
    """Delete the backups from every location, as the backup page does.

    A location that does not have the backup is fine. One that fails does
    not stop the rest: everything that can go, goes, and then the error
    names what is left behind, and where. A backup being made or restored
    does stop the rest, checked before each one.
    """
    failed: dict[str, dict[str, Exception]] = {}
    deleted: list[str] = []
    for backup_id in backup_ids:
        _raise_if_busy_while_deleting(manager, deleted, failed)
        if errors := await manager.async_delete_backup(backup_id):
            failed[backup_id] = errors
        else:
            deleted.append(backup_id)

    if failed:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="backup_delete_failed",
            translation_placeholders={"failures": _failures(failed)},
        )

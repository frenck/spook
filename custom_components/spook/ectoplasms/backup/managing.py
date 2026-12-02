"""Spook - Your homie. What the backup actions share.

The backup manager, whether it can start something now, and deleting
backups the way the delete on the backup page does.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import HomeAssistantError

from ...backups import BLOCKED, IDLE, async_get_backup_manager
from ...const import DOMAIN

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

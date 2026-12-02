"""The backup actions, on Home Assistant's own backup integration.

The manager is the one the fixtures of the backup tools set up. What would
list, delete or make a backup is replaced per test, on the manager itself.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock

from homeassistant.components.backup.manager import (
    RestoreBackupEvent,
    RestoreBackupState,
)
from homeassistant.core import Context
import pytest

from custom_components.spook.ectoplasms.backup.services import (
    create_manual,
    delete,
    list as list_action,
    purge,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager, ManagerBackup
    from homeassistant.core import HomeAssistant, ServiceResponse


@pytest.fixture(autouse=True)
def actions(hass: HomeAssistant, manager: BackupManager) -> None:
    """Register the backup actions, now the backup integration is there."""
    _ = manager
    for module in (create_manual, delete, list_action, purge):
        assert module.SpookService(hass).async_register()


def list_backups(manager: BackupManager, *backups: ManagerBackup) -> AsyncMock:
    """Have the manager list these backups, and no location fail."""
    get_backups = AsyncMock(
        return_value=({backup.backup_id: backup for backup in backups}, {})
    )
    manager.async_get_backups = get_backups
    return get_backups


def start_restoring(manager: BackupManager) -> None:
    """Have the manager start to restore a backup, as from the backup page."""
    manager.async_on_backup_event(
        RestoreBackupEvent(
            reason=None, stage=None, state=RestoreBackupState.IN_PROGRESS
        )
    )


@pytest.fixture
def deleting(manager: BackupManager) -> AsyncMock:
    """Stand in for deleting a backup, which every location manages to do."""
    delete_backup = AsyncMock(return_value={})
    manager.async_delete_backup = delete_backup
    return delete_backup


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call one of the backup actions as this user."""
    return await hass.services.async_call(
        "backup",
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )

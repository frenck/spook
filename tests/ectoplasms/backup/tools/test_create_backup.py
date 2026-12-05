"""Tests for the spook__create_backup tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from homeassistant.components.backup.manager import (
    BlockedEvent,
    CreateBackupEvent,
    CreateBackupState,
    NewBackup,
)
from homeassistant.components.backup.models import BackupManagerError

import pytest
from tests.ectoplasms.backup.conftest import ENCRYPTION_KEY, LOCAL

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager

    from tests.ectoplasms.backup.conftest import CallTool

_NAME = "spook__create_backup"


@pytest.fixture
def initiate(manager: BackupManager) -> AsyncMock:
    """Stand in for starting the backup, which would write one to disk."""
    initiate_backup = AsyncMock(return_value=NewBackup(backup_job_id="job-1"))
    manager.async_initiate_backup = initiate_backup
    return initiate_backup


@pytest.mark.usefixtures("automatic_backups")
async def test_create_backup(
    hass_admin_user: MockUser, initiate: AsyncMock, call: CallTool
) -> None:
    """Test a backup starts with the automatic backup settings, and runs on."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["action"] == "backup_started"
    assert result.data["backup_job_id"] == "job-1"
    assert result.data["automatic_backup_locations"] == [LOCAL]
    assert "runs in the background" in result.data["note"]
    assert "spook__list_backups shows the new backup" in result.data["note"]
    assert "says which, and what went wrong" in result.data["note"]
    assert "delete" not in result.data["note"]
    initiate.assert_awaited_once_with(
        agent_ids=[LOCAL],
        include_addons=None,
        include_all_addons=False,
        include_database=True,
        include_folders=None,
        include_homeassistant=True,
        name=None,
        password=ENCRYPTION_KEY,
        with_automatic_settings=True,
    )


async def test_create_backup_says_old_ones_go(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test the answer says the settings delete old backups, when they do."""
    automatic_backups.config.update(retention={"copies": 3, "days": None})

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert "delete the oldest automatic backups" in result.data["note"]
    initiate.assert_awaited_once()


@pytest.mark.usefixtures("manager")
async def test_not_set_up(
    hass_admin_user: MockUser, initiate: AsyncMock, call: CallTool
) -> None:
    """Test there is no backup without the user's own settings."""
    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "not set up" in result.data["error"]
    assert "Settings > System > Backups" in result.data["error"]
    initiate.assert_not_awaited()


async def test_locations_without_the_set_up(
    hass_admin_user: MockUser,
    manager: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test a location alone is not the user's own settings.

    The backup page asks the user to set automatic backups up until they did,
    whatever was stored before that.
    """
    manager.config.update(create_backup={"agent_ids": [LOCAL]})

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "not set up" in result.data["error"]
    initiate.assert_not_awaited()


async def test_set_up_without_a_location(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test settings that go nowhere are as good as none."""
    automatic_backups.config.update(create_backup={"agent_ids": []})

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "not set up" in result.data["error"]
    initiate.assert_not_awaited()


async def test_no_location_available(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test a backup with nowhere to go now is refused, and says where it would."""
    automatic_backups.config.update(create_backup={"agent_ids": ["cloud.cloud"]})

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "None of the locations" in result.data["error"]
    assert "cloud.cloud" in result.data["error"]
    initiate.assert_not_awaited()


async def test_already_running(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test a second backup is refused while one runs."""
    automatic_backups.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "busy right now (create_backup)" in result.data["error"]
    assert "spook__list_backups" in result.data["error"]
    initiate.assert_not_awaited()


async def test_still_starting(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    initiate: AsyncMock,
    call: CallTool,
) -> None:
    """Test a Home Assistant that is still starting makes no backup yet."""
    automatic_backups.async_on_backup_event(BlockedEvent())

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "still starting" in result.data["error"]
    initiate.assert_not_awaited()


@pytest.mark.usefixtures("automatic_backups")
async def test_manager_refuses(
    hass_admin_user: MockUser, initiate: AsyncMock, call: CallTool
) -> None:
    """Test what the manager itself refuses is an answer, not raised."""
    initiate.side_effect = BackupManagerError("Backup manager busy: create_backup")

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert result.data["error"] == (
        "The backup could not be started: Backup manager busy: create_backup"
    )


@pytest.mark.usefixtures("automatic_backups")
async def test_create_is_for_administrators(
    hass_read_only_user: MockUser, initiate: AsyncMock, call: CallTool
) -> None:
    """Test a user who is not an administrator makes no backup."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]
    initiate.assert_not_awaited()


@pytest.mark.usefixtures("automatic_backups")
async def test_create_needs_a_user(initiate: AsyncMock, call: CallTool) -> None:
    """Test a backup without a user is refused."""
    result = await call(_NAME, None)

    assert result.error
    assert "no user" in result.data["error"]
    initiate.assert_not_awaited()

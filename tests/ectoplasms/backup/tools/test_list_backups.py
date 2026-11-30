"""Tests for the spook__list_backups tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from homeassistant.components.backup.manager import (
    AgentBackupStatus,
    CreateBackupEvent,
    CreateBackupState,
    ManagerBackup,
)
from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.components.backup.models import AddonInfo, Folder
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import MAX_LIMIT
import probatio
import pytest
from tests.ectoplasms.backup.conftest import BACKUP_TOOLS, LOCAL, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.backup.conftest import CallTool

_NAME = "spook__list_backups"


def _backup(backup_id: str, days_ago: float, **fields: object) -> ManagerBackup:
    """Return a backup as the manager lists it, made so many days ago."""
    return ManagerBackup(
        **{
            "agents": {LOCAL: AgentBackupStatus(protected=True, size=50 * 1024 * 1024)},
            "addons": [],
            "backup_id": backup_id,
            "date": (dt_util.utcnow() - timedelta(days=days_ago)).isoformat(),
            "database_included": True,
            "extra_metadata": {},
            "failed_addons": [],
            "failed_agent_ids": [],
            "failed_folders": [],
            "folders": [],
            "homeassistant_included": True,
            "homeassistant_version": "2026.11.3",
            "name": f"Backup {backup_id}",
            "with_automatic_settings": True,
            **fields,
        }
    )


@pytest.fixture
def listed(manager: BackupManager) -> AsyncMock:
    """Have the manager list three backups, in no particular order."""
    backups = {
        "middle": _backup("middle", 2),
        "newest": _backup(
            "newest",
            0.5,
            addons=[AddonInfo(name="Mosquitto broker", slug="mqtt", version="6.5")],
            folders=[Folder.SHARE],
            failed_addons=[AddonInfo(name=None, slug="broken", version=None)],
            with_automatic_settings=False,
        ),
        "oldest": _backup("oldest", 9, with_automatic_settings=None),
    }
    get_backups = AsyncMock(return_value=(backups, {}))
    manager.async_get_backups = get_backups
    return get_backups


def test_no_backup_integration_no_tools(hass: HomeAssistant) -> None:
    """Test no backup tool is handed out without the backup integration."""
    assert not offered(hass) & BACKUP_TOOLS


@pytest.mark.usefixtures("manager")
def test_backup_integration_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every backup tool is handed out once it is set up."""
    assert offered(hass) >= BACKUP_TOOLS


@pytest.mark.usefixtures("listed")
async def test_list_backups(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the backups come newest first, with what they hold and where."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 3  # noqa: PLR2004
    assert [backup["backup_id"] for backup in result.data["backups"]] == [
        "newest",
        "middle",
        "oldest",
    ]

    newest = result.data["backups"][0]
    assert newest["age_days"] == 0.5  # noqa: PLR2004
    assert newest["size_mb"] == 50.0  # noqa: PLR2004
    assert newest["automatic"] is False
    assert newest["locations"] == [{"id": LOCAL, "name": "local", "encrypted": True}]
    assert newest["contents"] == {
        "homeassistant": True,
        "database": True,
        "apps": ["Mosquitto broker"],
        "folders": ["share"],
    }
    assert newest["failed_apps"] == ["broken"]
    assert result.data["backups"][2]["automatic"] is None
    assert "locations_not_reached" not in result.data


@pytest.mark.usefixtures("listed")
async def test_the_state_of_the_backups(
    hass_admin_user: MockUser, automatic_backups: BackupManager, call: CallTool
) -> None:
    """Test the state of the manager and the automatic backup come along."""
    config = automatic_backups.config.data
    config.last_attempted_automatic_backup = dt_util.now() - timedelta(hours=1)
    config.last_completed_automatic_backup = dt_util.now() - timedelta(days=1)

    result = await call(_NAME, hass_admin_user)

    assert result.data["state"] == "idle"
    assert result.data["automatic_backups_configured"] is True
    assert result.data["automatic_backup_locations"] == [LOCAL]
    assert result.data["last_automatic_backup_failed"] is True
    assert result.data["last_completed_automatic_backup"] == (
        config.last_completed_automatic_backup.isoformat()
    )

    config.last_completed_automatic_backup = dt_util.now()
    result = await call(_NAME, hass_admin_user)

    assert result.data["last_automatic_backup_failed"] is False


@pytest.mark.usefixtures("listed")
async def test_a_running_backup_is_not_a_failed_one(
    hass_admin_user: MockUser, automatic_backups: BackupManager, call: CallTool
) -> None:
    """Test an attempt that may still be running is not called failed."""
    automatic_backups.config.data.last_attempted_automatic_backup = dt_util.now()
    automatic_backups.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    result = await call(_NAME, hass_admin_user)

    assert result.data["state"] == "create_backup"
    assert result.data["last_automatic_backup_failed"] is None


@pytest.mark.usefixtures("manager")
async def test_never_attempted(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a home that never made an automatic backup has nothing failed."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["total"] == 0
    assert result.data["last_automatic_backup_failed"] is None
    assert result.data["automatic_backups_configured"] is False


async def test_a_location_that_cannot_be_asked(
    hass_admin_user: MockUser, listed: AsyncMock, call: CallTool
) -> None:
    """Test a location out of reach leaves the rest of the list standing."""
    backups, _ = listed.return_value
    listed.return_value = (backups, {"cloud.cloud": BackupAgentUnreachableError()})

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 3  # noqa: PLR2004
    assert result.data["locations_not_reached"] == {
        "cloud.cloud": "The backup agent is unreachable."
    }
    assert "missing from this list" in result.data["note"]


@pytest.mark.usefixtures("listed")
async def test_limit_keeps_the_total(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a limit cuts the list from the oldest, and the total counts them all."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["total"] == 3  # noqa: PLR2004
    assert [backup["backup_id"] for backup in result.data["backups"]] == ["newest"]

    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, limit=MAX_LIMIT + 1)


async def test_list_is_for_administrators(
    hass_read_only_user: MockUser, listed: AsyncMock, call: CallTool
) -> None:
    """Test a user who is not an administrator is refused, and nothing is asked."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]
    listed.assert_not_awaited()


@pytest.mark.usefixtures("listed")
async def test_list_without_a_user(call: CallTool) -> None:
    """Test a read without a user is answered, as every read only tool is."""
    result = await call(_NAME, None)

    assert not result.error
    assert result.data["total"] == 3  # noqa: PLR2004

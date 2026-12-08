"""Tests for the spook__list_backups tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from homeassistant.components.backup.manager import (
    AgentBackupStatus,
    CreateBackupEvent,
    CreateBackupState,
)
from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.components.backup.models import AddonInfo, Folder
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools.base import MAX_LIMIT
import probatio
import pytest
from tests.ectoplasms.backup.conftest import (
    BACKUP_TOOLS,
    LOCAL,
    backup as _backup,
    offered,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.backup.conftest import CallTool

_NAME = "spook__list_backups"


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

    # What did not fail is left out, rather than listed empty.
    assert "failed_locations" not in newest
    assert "failed_folders" not in newest
    assert not {"failed_locations", "failed_apps", "failed_folders"} & set(
        result.data["backups"][1]
    )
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


async def test_a_failed_location_is_named(
    hass_admin_user: MockUser,
    manager: BackupManager,
    listed: AsyncMock,
    call: CallTool,
) -> None:
    """Test a location a backup did not reach comes with the name the page shows.

    One that is not there anymore has no name, so its ID stands in.
    """
    manager.backup_agents["backblaze_b2.bucket"] = SimpleNamespace(name="Backblaze B2")
    backups, _ = listed.return_value
    backups["newest"] = _backup(
        "newest",
        0.5,
        failed_agent_ids=["backblaze_b2.bucket", "cloud.cloud"],
        failed_folders=[Folder.MEDIA],
    )

    result = await call(_NAME, hass_admin_user)

    newest = result.data["backups"][0]
    assert newest["failed_locations"] == [
        {"id": "backblaze_b2.bucket", "name": "Backblaze B2"},
        {"id": "cloud.cloud", "name": "cloud.cloud"},
    ]
    assert newest["failed_folders"] == ["media"]
    assert "failed_apps" not in newest


def _automatic_backup_failed(
    hass: HomeAssistant, translation_key: str, placeholders: dict[str, str] | None
) -> None:
    """Raise the issue the backup integration raises for a failed automatic backup."""
    ir.async_create_issue(
        hass,
        "backup",
        "automatic_backup_failed",
        is_fixable=False,
        is_persistent=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key=translation_key,
        translation_placeholders=placeholders,
    )


@pytest.mark.usefixtures("listed", "automatic_backups")
async def test_what_went_wrong_with_the_automatic_backup(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the issue of the backup integration says what failed, by name."""
    result = await call(_NAME, hass_admin_user)
    assert "last_automatic_backup_problem" not in result.data

    _automatic_backup_failed(
        hass,
        "automatic_backup_failed_upload_agents",
        {"failed_agents": "Backblaze B2, cloud.cloud"},
    )
    result = await call(_NAME, hass_admin_user)

    assert result.data["last_automatic_backup_problem"] == {
        "what": "The backup was made, but did not reach every location.",
        "failed_locations": "Backblaze B2, cloud.cloud",
    }

    # A placeholder that names nothing is left out.
    _automatic_backup_failed(
        hass,
        "automatic_backup_failed_agents_addons_folders",
        {
            "failed_agents": "-",
            "failed_addons": "Mosquitto broker",
            "failed_folders": "-",
        },
    )
    result = await call(_NAME, hass_admin_user)

    assert result.data["last_automatic_backup_problem"] == {
        "what": "The backup was made, with errors.",
        "failed_apps": "Mosquitto broker",
    }

    _automatic_backup_failed(hass, "automatic_backup_failed_create", None)
    result = await call(_NAME, hass_admin_user)

    assert result.data["last_automatic_backup_problem"] == {
        "what": "The backup could not be made. The log of Home Assistant says why."
    }


@pytest.mark.usefixtures("listed")
async def test_a_running_backup_hides_what_went_wrong_before(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    call: CallTool,
) -> None:
    """Test the issue of an earlier attempt is not told while one runs.

    The running one could be the next automatic backup, which replaces it.
    """
    _automatic_backup_failed(
        hass,
        "automatic_backup_failed_upload_agents",
        {"failed_agents": "Backblaze B2"},
    )
    automatic_backups.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    result = await call(_NAME, hass_admin_user)

    assert "last_automatic_backup_problem" not in result.data


async def test_a_backup_missing_from_an_automatic_location(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    listed: AsyncMock,
    call: CallTool,
) -> None:
    """Test a backup says which automatic backup locations it is not on.

    The real case: kept on this machine only, while the automatic backups
    go to the cloud and Backblaze B2 too. A location whose integration is
    not loaded is not asked, so no backup is said to miss it: older ones
    may well be there. It is named apart instead.
    """
    automatic_backups.backup_agents["backblaze_b2.bucket"] = SimpleNamespace(
        name="Backblaze B2"
    )
    automatic_backups.config.update(
        create_backup={"agent_ids": [LOCAL, "backblaze_b2.bucket", "cloud.cloud"]}
    )
    backups, _ = listed.return_value
    backups["middle"] = _backup(
        "middle",
        2,
        agents={
            LOCAL: AgentBackupStatus(protected=True, size=1),
            "backblaze_b2.bucket": AgentBackupStatus(protected=True, size=1),
            "cloud.cloud": AgentBackupStatus(protected=True, size=1),
        },
    )

    result = await call(_NAME, hass_admin_user)

    newest, middle, _ = result.data["backups"]
    assert newest["missing_locations"] == [
        {"id": "backblaze_b2.bucket", "name": "Backblaze B2"},
    ]
    assert "missing_locations" not in middle
    assert result.data["automatic_backup_locations_not_available"] == ["cloud.cloud"]


async def test_a_location_not_reached_is_not_missing(
    hass_admin_user: MockUser,
    automatic_backups: BackupManager,
    listed: AsyncMock,
    call: CallTool,
) -> None:
    """Test a backup is not said to miss a location that could not be asked.

    Home Assistant leaves a location whose list failed out of every backup.
    The copy there may well be fine: the page says it was not reached.
    """
    automatic_backups.backup_agents["backblaze_b2.bucket"] = SimpleNamespace(
        name="Backblaze B2"
    )
    automatic_backups.config.update(
        create_backup={"agent_ids": [LOCAL, "backblaze_b2.bucket"]}
    )
    backups, _ = listed.return_value
    listed.return_value = (
        backups,
        {"backblaze_b2.bucket": BackupAgentUnreachableError()},
    )

    result = await call(_NAME, hass_admin_user)

    assert not any("missing_locations" in backup for backup in result.data["backups"])
    assert "backblaze_b2.bucket" in result.data["locations_not_reached"]


@pytest.mark.usefixtures("listed")
async def test_nothing_missing_without_automatic_backups(
    hass_admin_user: MockUser, manager: BackupManager, call: CallTool
) -> None:
    """Test no location is missing when the automatic backups are not set up.

    The wizard was never finished, so a location it lists is no promise.
    """
    manager.config.update(create_backup={"agent_ids": [LOCAL, "cloud.cloud"]})

    result = await call(_NAME, hass_admin_user)

    assert not any("missing_locations" in backup for backup in result.data["backups"])
    assert "automatic_backup_locations_not_available" not in result.data

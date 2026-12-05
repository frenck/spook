"""Tests for the backup.list action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.components.backup.const import DATA_MANAGER
from homeassistant.components.backup.models import AddonInfo, Folder
from homeassistant.exceptions import HomeAssistantError, Unauthorized
import pytest

from tests.ectoplasms.backup.conftest import LOCAL, backup

from .conftest import async_call, list_backups

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant


async def test_lists_every_backup_newest_first(
    hass: HomeAssistant, manager: BackupManager, hass_admin_user: MockUser
) -> None:
    """Every backup, newest first, and one without a readable date last."""
    list_backups(
        manager,
        backup("middle", 2),
        backup("unreadable", 0, date="not a date"),
        backup(
            "newest",
            0.5,
            addons=[AddonInfo(name="Mosquitto broker", slug="mqtt", version="6.5")],
            folders=[Folder.SHARE],
            with_automatic_settings=False,
        ),
        backup("oldest", 9, with_automatic_settings=None),
    )

    response = await async_call(hass, "list", hass_admin_user)

    assert [row["backup_id"] for row in response["backups"]] == [
        "newest",
        "middle",
        "oldest",
        "unreadable",
    ]
    newest = response["backups"][0]
    assert newest["name"] == "Backup newest"
    assert newest["age_days"] == 0.5  # noqa: PLR2004
    assert newest["automatic"] is False
    assert newest["locations"] == [{"id": LOCAL, "name": "local", "encrypted": True}]
    assert newest["contents"]["apps"] == ["Mosquitto broker"]
    assert newest["contents"]["folders"] == ["share"]
    assert response["backups"][2]["automatic"] is None
    assert response["backups"][3]["age_days"] is None
    assert response["locations_not_reached"] == {}

    # Unlike the assistant's list, every field is there, empty or not, so a
    # template can count on it. A failed location by its ID.
    assert newest["failed_locations"] == []
    assert newest["failed_apps"] == []
    assert newest["failed_folders"] == []


async def test_a_failed_location_is_listed_by_its_id(
    hass: HomeAssistant, manager: BackupManager, hass_admin_user: MockUser
) -> None:
    """The failed locations of a backup keep the shape the documentation gives."""
    list_backups(manager, backup("failed", 1, failed_agent_ids=["cloud.cloud"]))

    response = await async_call(hass, "list", hass_admin_user)

    assert response["backups"][0]["failed_locations"] == ["cloud.cloud"]


async def test_tells_a_location_it_could_not_ask(
    hass: HomeAssistant, manager: BackupManager, hass_admin_user: MockUser
) -> None:
    """A location out of reach leaves the rest of the list standing."""
    get_backups = list_backups(manager, backup("kept", 1))
    backups, _ = get_backups.return_value
    get_backups.return_value = (
        backups,
        {"cloud.cloud": BackupAgentUnreachableError(), "nas.share": OSError()},
    )

    response = await async_call(hass, "list", hass_admin_user)

    assert [row["backup_id"] for row in response["backups"]] == ["kept"]
    assert response["locations_not_reached"] == {
        "cloud.cloud": "The backup agent is unreachable.",
        "nas.share": "OSError",
    }


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, manager: BackupManager, hass_read_only_user: MockUser
) -> None:
    """A backup holds everything of the home, so its list is for an admin."""
    get_backups = list_backups(manager)

    with pytest.raises(Unauthorized):
        await async_call(hass, "list", hass_read_only_user)

    get_backups.assert_not_awaited()


@pytest.mark.usefixtures("manager")
async def test_says_the_backups_are_not_ready(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Without the manager, there is nothing to ask."""
    hass.data.pop(DATA_MANAGER)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "list", hass_admin_user)

    assert raised.value.translation_key == "backup_not_ready"

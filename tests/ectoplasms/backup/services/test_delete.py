"""Tests for the backup.delete action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import call

from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.exceptions import HomeAssistantError, Unauthorized
import pytest
import voluptuous as vol

from tests.ectoplasms.backup.conftest import backup

from .conftest import async_call, list_backups, start_restoring

if TYPE_CHECKING:
    from unittest.mock import AsyncMock

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant


async def test_deletes_each_from_every_location(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Each once, from every location, and what was not there is not an error."""
    list_backups(manager, backup("old", 9), backup("older", 20), backup("kept", 1))

    response = await async_call(
        hass,
        "delete",
        hass_admin_user,
        backup_id=["old", "gone", "older", "old"],
    )

    assert response == {
        "deleted": ["old", "older"],
        "not_found": ["gone"],
        "not_listed": [],
    }
    # No locations named: the manager asks every location it has.
    assert deleting.await_args_list == [call("old"), call("gone"), call("older")]


async def test_one_backup_id_will_do(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A single ID, not in a list."""
    list_backups(manager, backup("old", 9))

    response = await async_call(hass, "delete", hass_admin_user, backup_id="old")

    assert response == {"deleted": ["old"], "not_found": [], "not_listed": []}
    deleting.assert_awaited_once_with("old")


async def test_without_a_response_nothing_is_listed(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Listing asks every location, the cloud too: only for the response."""
    get_backups = list_backups(manager, backup("old", 9))

    response = await async_call(
        hass, "delete", hass_admin_user, return_response=False, backup_id="old"
    )

    assert response is None
    get_backups.assert_not_awaited()
    deleting.assert_awaited_once_with("old")


async def test_a_failing_location_is_raised_after_the_rest(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Every backup is tried, and the error names what stayed, and where."""
    list_backups(manager, backup("first", 9), backup("second", 20))
    deleting.side_effect = [
        {"cloud.cloud": BackupAgentUnreachableError(), "nas.share": OSError()},
        {},
    ]

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, backup_id=["first", "second"])

    assert raised.value.translation_key == "backup_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": (
            "first in cloud.cloud (The backup agent is unreachable.), "
            "nas.share (OSError)"
        )
    }
    assert deleting.await_count == 2  # noqa: PLR2004


async def test_not_listed_is_not_not_found(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A location missing from the list could have it: not known to be gone."""
    get_backups = list_backups(manager, backup("old", 9))
    get_backups.return_value = (
        get_backups.return_value[0],
        {"cloud.cloud": BackupAgentUnreachableError()},
    )

    response = await async_call(
        hass, "delete", hass_admin_user, backup_id=["old", "in_the_cloud"]
    )

    assert response == {
        "deleted": ["old"],
        "not_found": [],
        "not_listed": ["in_the_cloud"],
    }
    assert deleting.await_count == 2  # noqa: PLR2004


async def test_refused_while_restoring(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A restore reads the backup it restores: nothing is deleted under it."""
    start_restoring(manager)

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, "delete", hass_admin_user, return_response=False, backup_id="old"
        )

    assert raised.value.translation_key == "backup_busy"
    assert raised.value.translation_placeholders == {"state": "restore_backup"}
    deleting.assert_not_awaited()


async def test_stops_when_a_restore_starts_between_deletes(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """The rest stays, and the error says what is already gone."""
    list_backups(manager, backup("first", 9), backup("second", 20))

    async def _delete(_: str) -> dict[str, Exception]:
        start_restoring(manager)
        return {}

    deleting.side_effect = _delete

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, backup_id=["first", "second"])

    assert raised.value.translation_key == "backup_busy_stopped_deleting"
    assert raised.value.translation_placeholders == {"deleted": "first"}
    deleting.assert_awaited_once_with("first")


async def test_a_failure_survives_a_restore_starting(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """The first fails in the cloud, then a restore starts: both are told."""
    list_backups(manager, backup("first", 9), backup("second", 20))

    async def _delete(_: str) -> dict[str, Exception]:
        start_restoring(manager)
        return {"cloud.cloud": BackupAgentUnreachableError()}

    deleting.side_effect = _delete

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "delete", hass_admin_user, backup_id=["first", "second"])

    assert raised.value.translation_key == "backup_busy_stopped_after_failures"
    assert raised.value.translation_placeholders == {
        "failures": "first in cloud.cloud (The backup agent is unreachable.)"
    }
    deleting.assert_awaited_once_with("first")


async def test_deleted_and_failed_survive_a_restore_starting(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """One gone, one stuck in the cloud, then a restore: all of it is told."""
    list_backups(manager, backup("first", 9), backup("second", 20), backup("third", 30))
    results: list[dict[str, Exception]] = [
        {},
        {"cloud.cloud": BackupAgentUnreachableError()},
    ]

    async def _delete(_: str) -> dict[str, Exception]:
        if len(results) == 1:
            start_restoring(manager)
        return results.pop(0)

    deleting.side_effect = _delete

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass, "delete", hass_admin_user, backup_id=["first", "second", "third"]
        )

    assert raised.value.translation_key == "backup_busy_stopped_deleting_with_failures"
    assert raised.value.translation_placeholders == {
        "deleted": "first",
        "failures": "second in cloud.cloud (The backup agent is unreachable.)",
    }
    assert deleting.await_args_list == [call("first"), call("second")]


@pytest.mark.usefixtures("manager")
async def test_needs_a_backup_id(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An empty list deletes nothing, and says so."""
    with pytest.raises(vol.Invalid):
        await async_call(hass, "delete", hass_admin_user, backup_id=[])


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, deleting: AsyncMock, hass_read_only_user: MockUser
) -> None:
    """A backup is what brings the home back: deleting it is for an admin."""
    with pytest.raises(Unauthorized):
        await async_call(hass, "delete", hass_read_only_user, backup_id="old")

    deleting.assert_not_awaited()

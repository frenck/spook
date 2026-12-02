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

from .conftest import async_call, list_backups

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

    assert response == {"deleted": ["old", "older"], "not_found": ["gone"]}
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

    assert response == {"deleted": ["old"], "not_found": []}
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

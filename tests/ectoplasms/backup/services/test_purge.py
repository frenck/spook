"""Tests for the backup.purge action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import call

from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.components.backup.manager import (
    BlockedEvent,
    CreateBackupEvent,
    CreateBackupState,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest
import voluptuous as vol

from tests.ectoplasms.backup.conftest import backup

from .conftest import async_call, list_backups, start_restoring

if TYPE_CHECKING:
    from unittest.mock import AsyncMock

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant, ServiceResponse


@pytest.fixture
def listed(manager: BackupManager) -> AsyncMock:
    """Have the manager list six backups, in no particular order.

    Made automatically, by hand, and by another installation, which Home
    Assistant knows as neither. One has a date nobody can read.
    """
    return list_backups(
        manager,
        backup("auto_40", 40),
        backup("hand_1", 1, with_automatic_settings=False),
        backup("unreadable", 0, date="not a date", with_automatic_settings=False),
        backup("auto_2", 2),
        backup("hand_30", 30, with_automatic_settings=False),
        backup("elsewhere_60", 60, with_automatic_settings=None),
    )


def _ids(response: ServiceResponse, which: str) -> list[str]:
    """Return the IDs of the backups the response says were deleted, or kept."""
    assert response is not None
    return [summary["backup_id"] for summary in response[which]]  # type: ignore[index,union-attr]


async def _purge(
    hass: HomeAssistant, user: MockUser, **data: object
) -> ServiceResponse:
    """Purge as this user, with the response."""
    return await async_call(hass, "purge", user, **data)


@pytest.mark.usefixtures("listed")
async def test_keeps_the_newest(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The newest so many stay, and the rest goes, the oldest first.

    A date nobody can read counts as the oldest.
    """
    response = await _purge(hass, hass_admin_user, keep=2)

    assert _ids(response, "kept") == ["hand_1", "auto_2"]
    assert _ids(response, "deleted") == [
        "hand_30",
        "auto_40",
        "elsewhere_60",
        "unreadable",
    ]
    assert deleting.await_args_list == [
        call("unreadable"),
        call("elsewhere_60"),
        call("auto_40"),
        call("hand_30"),
    ]


@pytest.mark.usefixtures("listed")
async def test_deletes_by_age(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Older than the age goes, and a date nobody can read is never old enough."""
    response = await _purge(hass, hass_admin_user, older_than={"days": 29})

    assert _ids(response, "deleted") == ["hand_30", "auto_40", "elsewhere_60"]
    assert _ids(response, "kept") == ["hand_1", "auto_2", "unreadable"]
    assert deleting.await_count == 3  # noqa: PLR2004


async def test_age_alone_keeps_the_newest(
    manager: BackupManager,
    hass: HomeAssistant,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A schedule that broke weeks ago makes every backup old: the newest stays."""
    list_backups(
        manager, backup("old_50", 50), backup("old_20", 20), backup("old_90", 90)
    )

    response = await _purge(hass, hass_admin_user, older_than={"days": 7})

    assert _ids(response, "kept") == ["old_20"]
    assert _ids(response, "deleted") == ["old_50", "old_90"]
    assert deleting.await_args_list == [call("old_90"), call("old_50")]


@pytest.mark.usefixtures("listed")
@pytest.mark.parametrize(
    ("automatic", "expected"),
    [
        (True, {"kept": ["auto_2"], "deleted": ["auto_40"]}),
        # The one nobody can read is never old enough, whichever the rule.
        (False, {"kept": ["hand_1", "unreadable"], "deleted": ["hand_30"]}),
    ],
)
async def test_age_alone_keeps_the_newest_of_its_kind(
    hass: HomeAssistant,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
    automatic: bool,  # noqa: FBT001
    expected: dict[str, list[str]],
) -> None:
    """The newest among the backups the rule looks at, however old."""
    response = await _purge(
        hass, hass_admin_user, older_than={"hours": 1}, automatic=automatic
    )

    assert _ids(response, "kept") == expected["kept"]
    assert _ids(response, "deleted") == expected["deleted"]
    assert deleting.await_args_list == [
        call(backup_id) for backup_id in expected["deleted"]
    ]


async def test_age_alone_dry_run_keeps_the_newest(
    manager: BackupManager,
    hass: HomeAssistant,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A dry run says the newest stays, too."""
    list_backups(manager, backup("old_50", 50), backup("old_20", 20))

    response = await _purge(hass, hass_admin_user, older_than={"days": 7}, dry_run=True)

    assert _ids(response, "kept") == ["old_20"]
    assert _ids(response, "deleted") == ["old_50"]
    deleting.assert_not_awaited()


@pytest.mark.usefixtures("listed")
async def test_both_rules_must_agree(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Beyond the newest to keep, and older than the age: only then it goes."""
    response = await _purge(hass, hass_admin_user, keep=3, older_than={"days": 35})

    # hand_30 is beyond the newest three, but not old enough. The one that
    # cannot be read is beyond them too, and never old enough.
    assert _ids(response, "deleted") == ["auto_40", "elsewhere_60"]
    assert _ids(response, "kept") == ["hand_1", "auto_2", "hand_30", "unreadable"]
    assert deleting.await_args_list == [call("elsewhere_60"), call("auto_40")]


@pytest.mark.usefixtures("listed")
async def test_keep_counts_before_the_age(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """An old backup among the newest to keep stays, however old it is."""
    response = await _purge(hass, hass_admin_user, keep=5, older_than={"days": 1})

    assert _ids(response, "deleted") == []
    deleting.assert_not_awaited()


@pytest.mark.usefixtures("listed")
async def test_only_automatic_backups(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Only what the automatic backup settings made, counted among themselves."""
    response = await _purge(hass, hass_admin_user, keep=1, automatic=True)

    assert _ids(response, "kept") == ["auto_2"]
    assert _ids(response, "deleted") == ["auto_40"]
    deleting.assert_awaited_once_with("auto_40")


@pytest.mark.usefixtures("listed")
async def test_only_the_other_backups(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Only the ones made otherwise, not the one of another installation."""
    response = await _purge(hass, hass_admin_user, keep=1, automatic=False)

    assert _ids(response, "kept") == ["hand_1"]
    assert _ids(response, "deleted") == ["hand_30", "unreadable"]
    assert deleting.await_count == 2  # noqa: PLR2004


@pytest.mark.usefixtures("listed")
async def test_dry_run_deletes_nothing(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The same answer, and nothing gone."""
    response = await _purge(hass, hass_admin_user, keep=4, dry_run=True)

    assert _ids(response, "deleted") == ["elsewhere_60", "unreadable"]
    # Each by its ID, name and date, the date as Home Assistant has it.
    assert response["deleted"][1] == {  # type: ignore[index]
        "backup_id": "unreadable",
        "name": "Backup unreadable",
        "date": "not a date",
    }
    assert _ids(response, "kept") == ["hand_1", "auto_2", "hand_30", "auto_40"]
    deleting.assert_not_awaited()


@pytest.mark.parametrize("dry_run", [False, True])
async def test_refused_when_a_restore_starts_while_listing(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
    dry_run: bool,  # noqa: FBT001
) -> None:
    """Listing takes a while, and a restore can start in the meantime.

    A dry run deletes nothing, and would not notice it otherwise.
    """
    get_backups = list_backups(manager, backup("old_50", 50), backup("old_90", 90))
    listing = get_backups.return_value

    async def _list() -> object:
        start_restoring(manager)
        return listing

    get_backups.side_effect = _list

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, keep=1, dry_run=dry_run)

    assert raised.value.translation_key == "backup_busy"
    assert raised.value.translation_placeholders == {"state": "restore_backup"}
    deleting.assert_not_awaited()


async def test_stops_when_a_restore_starts_between_deletes(
    hass: HomeAssistant,
    manager: BackupManager,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """The oldest is gone, the rest stays, and the error says so."""
    list_backups(manager, backup("new", 1), backup("old_50", 50), backup("old_90", 90))

    async def _delete(_: str) -> dict[str, Exception]:
        start_restoring(manager)
        return {}

    deleting.side_effect = _delete

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, keep=1)

    assert raised.value.translation_key == "backup_busy_stopped_deleting"
    assert raised.value.translation_placeholders == {"deleted": "old_90"}
    deleting.assert_awaited_once_with("old_90")


@pytest.mark.usefixtures("listed")
async def test_without_a_response(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """It still deletes, and answers nothing."""
    response = await async_call(
        hass, "purge", hass_admin_user, return_response=False, keep=5
    )

    assert response is None
    deleting.assert_awaited_once_with("unreadable")


@pytest.mark.usefixtures("listed")
async def test_needs_a_rule(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Without a rule, nothing says what is to go: refused."""
    with pytest.raises(ServiceValidationError) as raised:
        await _purge(hass, hass_admin_user, automatic=False)

    assert raised.value.translation_key == "backup_purge_without_a_rule"
    deleting.assert_not_awaited()


@pytest.mark.usefixtures("manager")
async def test_keeps_at_least_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Keeping none is not a way to keep."""
    with pytest.raises(vol.Invalid):
        await _purge(hass, hass_admin_user, keep=0)


async def test_refused_when_a_location_cannot_be_listed(
    hass: HomeAssistant,
    listed: AsyncMock,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A backup only there would be missing from the newest to keep."""
    backups, _ = listed.return_value
    listed.return_value = (backups, {"cloud.cloud": BackupAgentUnreachableError()})

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, keep=1, dry_run=True)

    assert raised.value.translation_key == "backup_purge_locations_not_listed"
    assert raised.value.translation_placeholders == {
        "locations": "cloud.cloud (The backup agent is unreachable.)"
    }
    deleting.assert_not_awaited()


async def test_refused_while_a_backup_is_made(
    hass: HomeAssistant,
    manager: BackupManager,
    listed: AsyncMock,
    deleting: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """The backup being made would be missing from the newest to keep."""
    manager.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, keep=1)

    assert raised.value.translation_key == "backup_busy"
    assert raised.value.translation_placeholders == {"state": "create_backup"}
    listed.assert_not_awaited()
    deleting.assert_not_awaited()


async def test_refused_while_starting(
    hass: HomeAssistant,
    manager: BackupManager,
    listed: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Backups wait until Home Assistant has started, and so does this."""
    manager.async_on_backup_event(BlockedEvent())

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, keep=1)

    assert raised.value.translation_key == "backup_starting"
    listed.assert_not_awaited()


@pytest.mark.usefixtures("listed")
async def test_a_failing_location_is_raised(
    hass: HomeAssistant, deleting: AsyncMock, hass_admin_user: MockUser
) -> None:
    """What could go, went, and the error names what stayed."""
    deleting.side_effect = [{}, {"cloud.cloud": BackupAgentUnreachableError()}]

    with pytest.raises(HomeAssistantError) as raised:
        await _purge(hass, hass_admin_user, older_than={"days": 35})

    assert raised.value.translation_key == "backup_delete_failed"
    assert raised.value.translation_placeholders == {
        "failures": "auto_40 in cloud.cloud (The backup agent is unreachable.)"
    }


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    listed: AsyncMock,
    deleting: AsyncMock,
    hass_read_only_user: MockUser,
) -> None:
    """A backup is what brings the home back: deleting it is for an admin."""
    with pytest.raises(Unauthorized):
        await _purge(hass, hass_read_only_user, keep=1)

    listed.assert_not_awaited()
    deleting.assert_not_awaited()

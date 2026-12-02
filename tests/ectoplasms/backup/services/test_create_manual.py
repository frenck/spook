"""Tests for the backup.create_manual action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, Mock, patch

from homeassistant.components.backup.agent import (
    BackupAgent,
    BackupAgentUnreachableError,
)
from homeassistant.components.backup.manager import (
    AddonErrorData,
    BlockedEvent,
    CreateBackupEvent,
    CreateBackupState,
    NewBackup,
)
from homeassistant.components.backup.models import (
    AddonInfo,
    AgentBackup,
    BackupManagerError,
    Folder,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest
import voluptuous as vol

from tests.ectoplasms.backup.conftest import ENCRYPTION_KEY, LOCAL, backup

from .conftest import async_call

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant

_NEW = "c0ffee42"


@pytest.fixture
def creating(manager: BackupManager) -> AsyncMock:
    """Stand in for making a backup, which would write one to disk.

    Like the manager, it keeps track of the backup it made, with the
    locations it could not be stored in, and the apps and folders it could
    not back up. The job ID is not the backup ID: with a Supervisor, it is
    not.
    """
    failed: dict[str, Exception] = {}
    failed_apps: dict[str, AddonErrorData] = {}
    failed_folders: dict[Folder, list[tuple[str, str]]] = {}

    async def _create(**_: Any) -> NewBackup:
        manager.known_backups.add(
            AgentBackup(
                addons=[],
                backup_id=_NEW,
                database_included=True,
                date="2026-12-02T10:00:00+00:00",
                extra_metadata={},
                folders=[],
                homeassistant_included=True,
                homeassistant_version="2026.12.0",
                name="Before the big update",
                protected=True,
                size=1024,
            ),
            failed,
            failed_apps,
            failed_folders,
            [],
        )
        return NewBackup(backup_job_id="job-1")

    create_backup = AsyncMock(side_effect=_create)
    create_backup.failed = failed
    create_backup.failed_apps = failed_apps
    create_backup.failed_folders = failed_folders
    manager.async_create_backup = create_backup
    manager.async_get_backup = AsyncMock(
        return_value=(backup(_NEW, 0, name="Before the big update"), {})
    )
    return create_backup


@pytest.fixture
def supervisor() -> Iterator[None]:
    """Have a Supervisor, as on Home Assistant Operating System."""
    with patch(
        "custom_components.spook.ectoplasms.backup.services.create_manual.is_hassio",
        return_value=True,
    ):
        yield


def _made_with(creating: AsyncMock) -> dict[str, Any]:
    """Return what the backup was made with."""
    creating.assert_awaited_once()
    return creating.await_args.kwargs


async def test_defaults_without_automatic_backups(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The first location on this machine, with the database, as backup.create.

    Without the automatic backups set up there is no key yet, so without
    encryption: the backup does not leave this machine.
    """
    response = await async_call(hass, "create_manual", hass_admin_user)

    assert response == {"backup_id": _NEW, "name": "Before the big update"}
    assert _made_with(creating) == {
        "agent_ids": [LOCAL],
        "include_addons": None,
        "include_all_addons": False,
        "include_database": True,
        "include_folders": None,
        "include_homeassistant": True,
        "name": None,
        "password": None,
    }


async def test_locations_without_the_set_up(
    hass: HomeAssistant,
    manager: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """A location stored before the set up is not the user's choice yet.

    The backup page asks to set automatic backups up until it is done,
    whatever was stored before.
    """
    manager.config.update(create_backup={"agent_ids": ["cloud.cloud"]})

    await async_call(hass, "create_manual", hass_admin_user)

    assert _made_with(creating)["agent_ids"] == [LOCAL]


@pytest.mark.usefixtures("automatic_backups")
async def test_defaults_with_automatic_backups(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Where the automatic backups go, encrypted with their key."""
    await async_call(hass, "create_manual", hass_admin_user, name="Before")

    made_with = _made_with(creating)
    assert made_with["agent_ids"] == [LOCAL]
    assert made_with["password"] == ENCRYPTION_KEY
    assert made_with["name"] == "Before"
    # A manual backup: the settings never delete it.
    assert "with_automatic_settings" not in made_with


async def test_a_location_of_the_settings_not_there_is_left_out(
    hass: HomeAssistant,
    automatic_backups: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """As the automatic backup does, while one location is there."""
    automatic_backups.config.update(create_backup={"agent_ids": ["cloud.cloud", LOCAL]})

    await async_call(hass, "create_manual", hass_admin_user)

    assert _made_with(creating)["agent_ids"] == [LOCAL]


async def test_no_location_of_the_settings_there(
    hass: HomeAssistant,
    automatic_backups: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """With none of them there, it says which it would have used."""
    automatic_backups.config.update(create_backup={"agent_ids": ["cloud.cloud"]})

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user)

    assert raised.value.translation_key == "backup_locations_not_available"
    assert raised.value.translation_placeholders == {"locations": "cloud.cloud"}
    creating.assert_not_awaited()


async def test_no_location_on_this_machine(
    hass: HomeAssistant,
    manager: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Nowhere to go without settings: it asks for the locations."""
    monkeypatch.setattr(manager, "local_backup_agents", {})

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user, encrypted=False)

    assert raised.value.translation_key == "backup_no_location"
    creating.assert_not_awaited()


async def test_the_supervisor_location_on_this_machine(
    hass: HomeAssistant,
    manager: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On Home Assistant Operating System, the Supervisor keeps them here.

    Home Assistant's own location is off there, and the Supervisor's is not
    one the manager counts as local.
    """
    supervisor_local = Mock(spec=BackupAgent, domain="hassio", unique_id="local")
    supervisor_local.name = "local"
    monkeypatch.setattr(manager, "local_backup_agents", {})
    monkeypatch.setattr(manager, "backup_agents", {"hassio.local": supervisor_local})

    await async_call(hass, "create_manual", hass_admin_user)

    assert _made_with(creating)["agent_ids"] == ["hassio.local"]


@pytest.mark.usefixtures("automatic_backups")
async def test_the_locations_asked_for(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The locations given, each once, instead of the settings."""
    await async_call(hass, "create_manual", hass_admin_user, locations=[LOCAL, LOCAL])

    assert _made_with(creating)["agent_ids"] == [LOCAL]


@pytest.mark.usefixtures("automatic_backups")
async def test_unknown_locations_are_refused(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """A typo is named, with the locations there are."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "create_manual",
            hass_admin_user,
            locations=[LOCAL, "cloud.cloud", "backup.lcoal"],
        )

    assert raised.value.translation_key == "backup_location_unknown"
    assert raised.value.translation_placeholders == {
        "locations": "cloud.cloud, backup.lcoal",
        "available": LOCAL,
    }
    creating.assert_not_awaited()


@pytest.mark.usefixtures("manager")
async def test_needs_a_location_when_given(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An empty list of locations is not the default."""
    with pytest.raises(vol.Invalid):
        await async_call(hass, "create_manual", hass_admin_user, locations=[])


async def test_encrypted_needs_a_key(
    hass: HomeAssistant,
    manager: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Asked for encryption, never quietly without: without a key, it says so.

    A key left empty is no key either, as the backup page takes it.
    """
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "create_manual", hass_admin_user, encrypted=True)

    assert raised.value.translation_key == "backup_no_encryption_key"

    manager.config.update(create_backup={"password": ""})
    with pytest.raises(ServiceValidationError):
        await async_call(hass, "create_manual", hass_admin_user, encrypted=True)

    creating.assert_not_awaited()


async def test_encrypted_left_out_with_an_empty_key(
    hass: HomeAssistant,
    manager: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """An empty key is no key: left out, the backup is made without one."""
    manager.config.update(create_backup={"password": ""})

    await async_call(hass, "create_manual", hass_admin_user)

    assert _made_with(creating)["password"] is None


@pytest.mark.usefixtures("automatic_backups")
async def test_encrypted_with_the_key_when_asked(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Asked for, and there is a key: encrypted with it."""
    await async_call(hass, "create_manual", hass_admin_user, encrypted=True)

    assert _made_with(creating)["password"] == ENCRYPTION_KEY


@pytest.mark.usefixtures("automatic_backups")
async def test_not_encrypted_when_asked(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The key is there, and not used."""
    await async_call(
        hass,
        "create_manual",
        hass_admin_user,
        encrypted=False,
        include_database=False,
    )

    made_with = _made_with(creating)
    assert made_with["password"] is None
    assert made_with["include_database"] is False


@pytest.mark.parametrize(
    "contents",
    [
        {"include_all_apps": True},
        {"include_apps": ["core_mosquitto"]},
        {"include_folders": ["share"]},
    ],
)
@pytest.mark.usefixtures("automatic_backups")
async def test_apps_and_folders_need_a_supervisor(
    hass: HomeAssistant,
    creating: AsyncMock,
    hass_admin_user: MockUser,
    contents: dict[str, Any],
) -> None:
    """Without a Supervisor, Home Assistant only backs up itself."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "create_manual", hass_admin_user, **contents)

    assert raised.value.translation_key == "backup_apps_and_folders_need_supervisor"
    creating.assert_not_awaited()


@pytest.mark.usefixtures("automatic_backups")
async def test_apps_and_folders_with_a_supervisor(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The Supervisor gets the apps and folders asked for."""
    with patch(
        "custom_components.spook.ectoplasms.backup.services.create_manual.is_hassio",
        return_value=True,
    ):
        await async_call(
            hass,
            "create_manual",
            hass_admin_user,
            include_apps=["core_mosquitto", "core_ssh"],
            include_folders=["addons/local", "media"],
        )

        made_with = _made_with(creating)
        assert made_with["include_addons"] == ["core_mosquitto", "core_ssh"]
        assert made_with["include_all_addons"] is False
        assert made_with["include_folders"] == [Folder.ADDONS, Folder.MEDIA]

        creating.reset_mock()
        await async_call(hass, "create_manual", hass_admin_user, include_all_apps=True)

        made_with = _made_with(creating)
        assert made_with["include_addons"] is None
        assert made_with["include_all_addons"] is True


@pytest.mark.usefixtures("automatic_backups")
async def test_all_apps_or_some(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Both at once is refused, as the manager would."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_call(
            hass,
            "create_manual",
            hass_admin_user,
            include_all_apps=True,
            include_apps=["core_ssh"],
        )

    assert raised.value.translation_key == "backup_all_apps_and_apps"
    creating.assert_not_awaited()


@pytest.mark.usefixtures("manager")
async def test_only_folders_there_are(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """A folder the backup does not know is refused."""
    with pytest.raises(vol.Invalid):
        await async_call(
            hass, "create_manual", hass_admin_user, include_folders=["homeassistant"]
        )


async def test_one_backup_at_a_time(
    hass: HomeAssistant,
    automatic_backups: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """While one is made, another is refused, in words."""
    automatic_backups.async_on_backup_event(
        CreateBackupEvent(reason=None, stage=None, state=CreateBackupState.IN_PROGRESS)
    )

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user)

    assert raised.value.translation_key == "backup_busy"
    creating.assert_not_awaited()


async def test_not_while_starting(
    hass: HomeAssistant,
    automatic_backups: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Backups wait until Home Assistant has started."""
    automatic_backups.async_on_backup_event(BlockedEvent())

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user)

    assert raised.value.translation_key == "backup_starting"
    creating.assert_not_awaited()


@pytest.mark.usefixtures("automatic_backups")
async def test_the_manager_refuses(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """What the manager raises comes back translated, with its own words."""
    creating.side_effect = BackupManagerError("Backup manager busy: create_backup")

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user)

    assert raised.value.translation_key == "backup_create_failed"
    assert raised.value.translation_placeholders == {
        "error": "Backup manager busy: create_backup"
    }


@pytest.mark.usefixtures("automatic_backups")
async def test_a_backup_not_stored_everywhere(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """The manager does not raise for it, the action does."""
    creating.failed["backup.local"] = BackupAgentUnreachableError()

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(hass, "create_manual", hass_admin_user)

    assert raised.value.translation_key == "backup_not_stored"
    assert raised.value.translation_placeholders == {
        "backup_id": _NEW,
        "locations": "backup.local",
    }


@pytest.mark.usefixtures("supervisor")
async def test_a_backup_without_an_app(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """An app that could not be backed up: by its name, or its slug without one."""
    error = [("backup_failed", "Could not back it up")]
    creating.failed_apps["core_mosquitto"] = AddonErrorData(
        addon=AddonInfo(name="Mosquitto broker", slug="core_mosquitto", version="6.5"),
        errors=error,
    )
    creating.failed_apps["local_thing"] = AddonErrorData(
        addon=AddonInfo(name=None, slug="local_thing", version="1.0"),  # type: ignore[arg-type]
        errors=error,
    )

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "create_manual",
            hass_admin_user,
            encrypted=False,
            include_all_apps=True,
        )

    assert raised.value.translation_key == "backup_incomplete"
    assert raised.value.translation_placeholders == {
        "backup_id": _NEW,
        "missing": "Mosquitto broker, local_thing",
    }


@pytest.mark.usefixtures("supervisor")
async def test_a_backup_without_a_folder(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """A folder that could not be backed up, by its value."""
    creating.failed_folders[Folder.SHARE] = [("backup_failed", "No space")]
    creating.failed_folders[Folder.ADDONS] = [("backup_failed", "No space")]

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "create_manual",
            hass_admin_user,
            encrypted=False,
            include_folders=["share", "addons/local"],
        )

    assert raised.value.translation_key == "backup_incomplete"
    assert raised.value.translation_placeholders == {
        "backup_id": _NEW,
        "missing": "share, addons/local",
    }


async def test_without_a_response(
    hass: HomeAssistant,
    automatic_backups: BackupManager,
    creating: AsyncMock,
    hass_admin_user: MockUser,
) -> None:
    """Made, and nothing asked of the locations afterwards."""
    response = await async_call(
        hass, "create_manual", hass_admin_user, return_response=False
    )

    assert response is None
    creating.assert_awaited_once()
    automatic_backups.async_get_backup.assert_not_awaited()


@pytest.mark.usefixtures("automatic_backups")
async def test_a_backup_the_manager_did_not_keep_track_of(
    hass: HomeAssistant, creating: AsyncMock, hass_admin_user: MockUser
) -> None:
    """Made, but which one is not known: the response says so, not a guess."""
    creating.side_effect = None
    creating.return_value = NewBackup(backup_job_id="job-1")

    response = await async_call(hass, "create_manual", hass_admin_user)

    assert response == {"backup_id": None, "name": None}


@pytest.mark.usefixtures("automatic_backups")
async def test_refused_for_a_non_admin(
    hass: HomeAssistant, creating: AsyncMock, hass_read_only_user: MockUser
) -> None:
    """A backup holds everything of the home: making one is for an admin."""
    with pytest.raises(Unauthorized):
        await async_call(hass, "create_manual", hass_read_only_user)

    creating.assert_not_awaited()

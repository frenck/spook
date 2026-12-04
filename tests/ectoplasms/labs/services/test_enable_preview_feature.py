"""Tests for the labs.enable_preview_feature action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

from homeassistant.components import labs as labs_component
from homeassistant.components.backup import async_get_manager
from homeassistant.components.backup.agent import BackupAgentUnreachableError
from homeassistant.components.backup.models import (
    AgentBackup,
    BackupManagerError,
    Folder,
)
from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_update_preview_feature,
)
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.loader import Integration

from custom_components.spook.ectoplasms.labs.services import (
    disable_preview_feature,
    enable_preview_feature,
)
import pytest
from tests.ectoplasms.labs.conftest import (
    NOT_SET_UP,
    WINTER_MODE,
    async_call,
    stored,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import Event, HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

_ACTION = "enable_preview_feature"


def _winter_mode(hass: HomeAssistant) -> bool:
    """Return whether winter mode is on, as the frontend asks Labs."""
    return async_is_preview_feature_enabled(hass, "frontend", "winter_mode")


@pytest.fixture(autouse=True)
def actions(hass: HomeAssistant) -> None:
    """Register the Labs actions, now Labs is there."""
    for module in (enable_preview_feature, disable_preview_feature):
        assert module.SpookService(hass).async_register()


async def test_winter_mode_on(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    labs_updated: list[Event],
) -> None:
    """Test it switches winter mode on, stored, and tells the frontend."""
    await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)

    assert _winter_mode(hass)
    assert stored(hass_storage) == [
        {"domain": "frontend", "preview_feature": "winter_mode"}
    ]
    assert [event.data for event in labs_updated] == [
        {"domain": "frontend", "preview_feature": "winter_mode", "enabled": True}
    ]


async def test_on_after_labs_sets_up_again(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test winter mode is still on once Labs reads it back, as after a restart."""
    await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)

    hass.data.pop(LABS_DATA)
    assert await labs_component.async_setup(hass, {})

    assert _winter_mode(hass)


async def test_on_already_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test a second call writes nothing, and tells nobody.

    Labs itself would store it again, and fire the event an integration can
    reload on.
    """
    await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)
    labs_updated.clear()

    with patch.object(hass.data[LABS_DATA].store, "async_save") as save:
        await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)

    assert _winter_mode(hass)
    save.assert_not_called()
    assert not labs_updated


async def test_backup_first(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test the backup is made before the switch, the stand-in checks it is off."""
    await async_call(
        hass,
        _ACTION,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        create_backup=True,
    )

    backup.assert_awaited_once_with()
    assert _winter_mode(hass)


async def test_no_backup_unless_asked(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test no backup is made when the call does not ask for one."""
    await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)

    backup.assert_not_awaited()
    assert _winter_mode(hass)


async def test_no_backup_when_on_already(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    backup: AsyncMock,
    labs_updated: list[Event],
) -> None:
    """Test nothing changes to need a backup, so none is made."""
    await async_call(hass, _ACTION, hass_admin_user, preview_feature=WINTER_MODE)
    labs_updated.clear()

    await async_call(
        hass,
        _ACTION,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        create_backup=True,
    )

    backup.assert_not_awaited()
    assert not labs_updated


async def test_failing_backup_leaves_it_off(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    backup: AsyncMock,
    labs_updated: list[Event],
) -> None:
    """Test a backup that fails is refused, and nothing changes."""
    backup.side_effect = BackupManagerError("The disk is full")

    with pytest.raises(
        HomeAssistantError,
        match=(
            r"The backup before switching on frontend\.winter_mode failed: "
            r"The disk is full\. The preview feature stays off"
        ),
    ):
        await async_call(
            hass,
            _ACTION,
            hass_admin_user,
            preview_feature=WINTER_MODE,
            create_backup=True,
        )

    assert not _winter_mode(hass)
    assert "core.labs" not in hass_storage
    assert not labs_updated


def _lands(
    hass: HomeAssistant,
    *,
    agent_errors: dict[str, Exception] | None = None,
    failed_folders: dict[Folder, list[tuple[str, str]]] | None = None,
) -> Callable[[], Awaitable[None]]:
    """Return a backup that the manager keeps track of, as it lands.

    Home Assistant does not raise for a backup that could not be stored in
    a location, or left a folder out. It only notes it with the backup.
    """

    async def _make() -> None:
        """Make the backup, and note what did not land."""
        async_get_manager(hass).known_backups.add(
            AgentBackup(
                addons=[],
                backup_id="c0ffee42",
                database_included=True,
                date="2026-12-04T10:00:00+00:00",
                extra_metadata={},
                folders=[],
                homeassistant_included=True,
                homeassistant_version="2026.12.0",
                name="Automatic backup",
                protected=True,
                size=1024,
            ),
            agent_errors or {},
            {},
            failed_folders or {},
            [],
        )

    return _make


@pytest.mark.parametrize(
    "landing",
    [
        (
            {"agent_errors": {"cloud.cloud": BackupAgentUnreachableError()}},
            "backup_not_stored",
        ),
        (
            {"failed_folders": {Folder.SHARE: [("backup_failed", "No space")]}},
            "backup_incomplete",
        ),
    ],
    ids=["not stored everywhere", "without a folder"],
)
async def test_backup_not_landed_whole_leaves_it_off(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    backup: AsyncMock,
    labs_updated: list[Event],
    landing: tuple[dict[str, Any], str],
) -> None:
    """Test a backup Home Assistant made only in part is refused, it stays off."""
    failures, translation_key = landing
    backup.side_effect = _lands(hass, **failures)

    with pytest.raises(
        HomeAssistantError,
        match=(
            r"The backup before switching on frontend\.winter_mode failed: "
            r"The backup c0ffee42 .* The preview feature stays off"
        ),
    ) as raised:
        await async_call(
            hass,
            _ACTION,
            hass_admin_user,
            preview_feature=WINTER_MODE,
            create_backup=True,
        )

    # The same check, and the same words, as backup.create_manual.
    assert isinstance(raised.value.__cause__, HomeAssistantError)
    assert raised.value.__cause__.translation_key == translation_key
    assert not _winter_mode(hass)
    assert not labs_updated


async def test_backup_landed_whole(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test a backup the manager notes nothing wrong with lets it switch on."""
    backup.side_effect = _lands(hass)

    await async_call(
        hass,
        _ACTION,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        create_backup=True,
    )

    assert _winter_mode(hass)


async def test_unexpected_backup_error_leaves_it_off(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    backup: AsyncMock,
    labs_updated: list[Event],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test an error nobody saw coming is refused in words, and logged whole."""
    backup.side_effect = OSError("No space left on device")

    with pytest.raises(
        HomeAssistantError,
        match=r"failed: No space left on device\. The preview feature stays off",
    ):
        await async_call(
            hass,
            _ACTION,
            hass_admin_user,
            preview_feature=WINTER_MODE,
            create_backup=True,
        )

    assert not _winter_mode(hass)
    assert not labs_updated
    [record] = [record for record in caplog.records if record.levelno == logging.ERROR]
    assert "frontend.winter_mode" in record.getMessage()
    assert record.exc_info is not None
    assert isinstance(record.exc_info[1], OSError)


async def test_switched_on_during_the_backup(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    backup: AsyncMock,
    labs_updated: list[Event],
) -> None:
    """Test it is not switched again when the Labs page did it meanwhile."""

    async def _switched_on_meanwhile() -> None:
        """Make the backup, while somebody switches winter mode on."""
        await async_update_preview_feature(
            hass, "frontend", "winter_mode", enabled=True
        )

    backup.side_effect = _switched_on_meanwhile

    with patch.object(
        hass.data[LABS_DATA].store,
        "async_save",
        wraps=hass.data[LABS_DATA].store.async_save,
    ) as save:
        await async_call(
            hass,
            _ACTION,
            hass_admin_user,
            preview_feature=WINTER_MODE,
            create_backup=True,
        )

    assert _winter_mode(hass)
    # Only the switch on the Labs page saved and told.
    assert save.call_count == 1
    assert len(labs_updated) == 1


async def test_no_backup_integration_leaves_it_off(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test a backup that cannot be made is refused, and nothing changes."""
    with pytest.raises(
        HomeAssistantError, match=r"the backup integration .* is not loaded"
    ):
        await async_call(
            hass,
            _ACTION,
            hass_admin_user,
            preview_feature=WINTER_MODE,
            create_backup=True,
        )

    assert not _winter_mode(hass)
    assert not labs_updated


async def test_unknown_preview_feature(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test a preview feature Labs does not know is refused, by its name."""
    with pytest.raises(
        HomeAssistantError,
        match=r"Home Assistant Labs has no preview feature frontend\.summer_mode\.",
    ):
        await async_call(
            hass, _ACTION, hass_admin_user, preview_feature="frontend.summer_mode"
        )

    assert not labs_updated


async def test_not_set_up_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test one of an integration not set up stays off.

    The Labs page would not show it, so nobody could switch it off there.
    """
    with pytest.raises(
        HomeAssistantError,
        match=(
            r"kitchen_sink\.special_repair is a preview feature of kitchen_sink, "
            r"which is not loaded"
        ),
    ):
        await async_call(hass, _ACTION, hass_admin_user, preview_feature=NOT_SET_UP)

    assert not async_is_preview_feature_enabled(hass, "kitchen_sink", "special_repair")
    assert not labs_updated


async def test_on_already_while_not_set_up_is_fine(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test a call that changes nothing never fails, set up or not."""
    await async_update_preview_feature(
        hass, "kitchen_sink", "special_repair", enabled=True
    )
    labs_updated.clear()

    with patch.object(hass.data[LABS_DATA].store, "async_save") as save:
        await async_call(hass, _ACTION, hass_admin_user, preview_feature=NOT_SET_UP)

    assert async_is_preview_feature_enabled(hass, "kitchen_sink", "special_repair")
    save.assert_not_called()
    assert not labs_updated


async def test_custom_integration(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_storage: dict[str, Any]
) -> None:
    """Test a preview feature of a custom integration, from its manifest."""
    haunted_house = Integration(
        hass,
        "custom_components.haunted_house",
        Path(),
        {
            "domain": "haunted_house",
            "name": "Haunted house",
            "preview_features": {"poltergeist": {"learn_more_url": ""}},
        },
    )
    hass.data.pop(LABS_DATA)
    with patch(
        "homeassistant.components.labs.async_get_custom_components",
        return_value={"haunted_house": haunted_house},
    ):
        assert await labs_component.async_setup(hass, {})
    hass.config.components.add("haunted_house")

    await async_call(
        hass, _ACTION, hass_admin_user, preview_feature="haunted_house.poltergeist"
    )
    assert async_is_preview_feature_enabled(hass, "haunted_house", "poltergeist")
    assert {"domain": "haunted_house", "preview_feature": "poltergeist"} in stored(
        hass_storage
    )

    await async_call(
        hass,
        "disable_preview_feature",
        hass_admin_user,
        preview_feature="haunted_house.poltergeist",
    )
    assert not async_is_preview_feature_enabled(hass, "haunted_house", "poltergeist")
    assert stored(hass_storage) == []


@pytest.mark.parametrize(
    ("preview_feature", "message"),
    [
        (
            "frontend.summer_mode",
            (
                "Home Assistant Labs has no preview feature frontend.summer_mode. Use "
                "its full name: the integration, a dot, and the feature, like "
                "frontend.winter_mode"
            ),
        ),
        (
            NOT_SET_UP,
            (
                "kitchen_sink.special_repair is a preview feature of kitchen_sink, "
                "which is not loaded. The Labs page only shows it once kitchen_sink "
                "is set up, so it is not switched on before that"
            ),
        ),
    ],
    ids=["unknown", "not set up"],
)
async def test_a_refusal_says_why_in_the_frontend(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    preview_feature: str,
    message: str,
) -> None:
    """Test the frontend shows why a call is refused, not "Unknown error".

    The frontend runs an action through `execute_script`, which only passes
    the message on for a validation error.
    """
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": "execute_script",
            "sequence": [
                {
                    "action": f"labs.{_ACTION}",
                    "metadata": {},
                    "data": {"preview_feature": preview_feature},
                }
            ],
        }
    )
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == "service_validation_error"
    assert response["error"]["message"] == message


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test only an admin switches it, as on the Labs page."""
    with pytest.raises(Unauthorized):
        await async_call(
            hass, _ACTION, hass_read_only_user, preview_feature=WINTER_MODE
        )

    assert not _winter_mode(hass)


def test_not_there_without_labs(hass: HomeAssistant) -> None:
    """Test the actions wait for Labs to be set up."""
    hass.config.components.remove("labs")

    assert not enable_preview_feature.SpookService(hass).async_register()
    assert not disable_preview_feature.SpookService(hass).async_register()

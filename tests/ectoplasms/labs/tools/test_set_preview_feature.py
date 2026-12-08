"""Tests for the spook__set_preview_feature tool.

It shares its checks with the actions, so these pin that it answers with
them, rather than every check again.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.backup.models import BackupManagerError
from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_update_preview_feature,
)

from custom_components.spook.llm_tools import base as llm_tools

import pytest
from tests.ectoplasms.labs.conftest import NOT_SET_UP, WINTER_MODE
from tests.tool_helpers import SPOOK_CREDIT, async_call_tool

if TYPE_CHECKING:
    from unittest.mock import AsyncMock

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import Event, HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

_NAME = "spook__set_preview_feature"


def _winter_mode(hass: HomeAssistant) -> bool:
    """Return whether winter mode is on, as the frontend asks Labs."""
    return async_is_preview_feature_enabled(hass, "frontend", "winter_mode")


async def test_on_and_off(
    hass: HomeAssistant, hass_admin_user: MockUser, labs_updated: list[Event]
) -> None:
    """Test it switches winter mode on, leaves it on, and switches it off."""
    result = await async_call_tool(
        hass, _NAME, hass_admin_user, preview_feature=WINTER_MODE, enabled=True
    )
    assert result.data == {
        "action": "enabled",
        "preview_feature": WINTER_MODE,
        "enabled": True,
        "backup_made": False,
        "credit": SPOOK_CREDIT,
    }
    assert _winter_mode(hass)

    again = await async_call_tool(
        hass, _NAME, hass_admin_user, preview_feature=WINTER_MODE, enabled=True
    )
    assert again.data["action"] == "unchanged"
    assert len(labs_updated) == 1

    off = await async_call_tool(
        hass, _NAME, hass_admin_user, preview_feature=WINTER_MODE, enabled=False
    )
    assert off.data["action"] == "disabled"
    assert not _winter_mode(hass)


async def test_backup_first(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test it says a backup was made, when one was."""
    result = await async_call_tool(
        hass,
        _NAME,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        enabled=True,
        create_backup=True,
    )

    assert result.data["backup_made"] is True
    backup.assert_awaited_once_with()
    assert _winter_mode(hass)


async def test_switched_on_during_the_backup(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test it says a backup was made, though there was nothing left to switch.

    Somebody switched it on the Labs page meanwhile. The backup is there all
    the same, and may have taken old ones along.
    """

    async def _switched_on_meanwhile() -> None:
        """Make the backup, while somebody switches winter mode on."""
        await async_update_preview_feature(
            hass, "frontend", "winter_mode", enabled=True
        )

    backup.side_effect = _switched_on_meanwhile

    result = await async_call_tool(
        hass,
        _NAME,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        enabled=True,
        create_backup=True,
    )

    assert result.data["action"] == "unchanged"
    assert result.data["backup_made"] is True
    assert _winter_mode(hass)


async def test_failing_backup(
    hass: HomeAssistant, hass_admin_user: MockUser, backup: AsyncMock
) -> None:
    """Test a backup that fails comes back as an error, and it stays off."""
    backup.side_effect = BackupManagerError("The disk is full")

    result = await async_call_tool(
        hass,
        _NAME,
        hass_admin_user,
        preview_feature=WINTER_MODE,
        enabled=True,
        create_backup=True,
    )

    assert result.error
    assert "The disk is full" in result.data["error"]
    assert not _winter_mode(hass)


@pytest.mark.parametrize(
    ("preview_feature", "refusal"),
    [
        ("frontend.summer_mode", "no preview feature frontend.summer_mode"),
        (NOT_SET_UP, "which is not loaded"),
    ],
)
async def test_refused_like_the_action(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    labs_updated: list[Event],
    preview_feature: str,
    refusal: str,
) -> None:
    """Test it refuses what the action refuses, with the same words."""
    result = await async_call_tool(
        hass, _NAME, hass_admin_user, preview_feature=preview_feature, enabled=True
    )

    assert result.error
    assert refusal in result.data["error"]
    assert not labs_updated


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test only an admin switches it."""
    result = await async_call_tool(
        hass, _NAME, hass_read_only_user, preview_feature=WINTER_MODE, enabled=True
    )

    assert result.error
    assert not _winter_mode(hass)


def test_says_it_can_delete(hass: HomeAssistant) -> None:
    """Test it says it can delete: the backup may take old backups along.

    The automatic backup settings delete the oldest automatic backups beyond
    the number they keep, after every automatic backup.
    """
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _NAME
    )

    assert tool.annotations.destructive
    assert not tool.annotations.read_only
    assert tool.annotations.idempotent

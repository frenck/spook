"""Tests for the spook__skip_update tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from tests.ectoplasms.update.conftest import make_unavailable

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.update.conftest import CallTool, MockUpdateEntity

_NAME = "spook__skip_update"


def _skipped(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the version the entity has skipped."""
    return hass.states.get(entity_id).attributes["skipped_version"]


@pytest.mark.usefixtures("updates")
async def test_skip(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the waiting version is skipped, and no longer waits."""
    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data["action"] == "skipped"
    assert result.data["changed"] is True
    assert result.data["state"] == "off"
    assert result.data["skipped_version"] == "1.1.0"
    assert "clearing the skip" in result.data["note"]
    assert _skipped(hass, "update.firmware") == "1.1.0"


@pytest.mark.usefixtures("updates")
async def test_skip_twice(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test skipping what is skipped already says so, and changes nothing."""
    await call(_NAME, hass_admin_user, entity_id="update.firmware")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data["action"] == "already_skipped"
    assert result.data["changed"] is False


@pytest.mark.usefixtures("updates")
async def test_clear(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test clearing brings the skipped version back as waiting."""
    await call(_NAME, hass_admin_user, entity_id="update.firmware")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware", clear=True)

    assert not result.error
    assert result.data["action"] == "skip_cleared"
    assert result.data["changed"] is True
    assert result.data["state"] == "on"
    assert result.data["skipped_version"] is None
    assert _skipped(hass, "update.firmware") is None


@pytest.mark.usefixtures("updates")
async def test_clear_nothing(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test clearing without a skip says nothing was skipped."""
    result = await call(_NAME, hass_admin_user, entity_id="update.firmware", clear=True)

    assert not result.error
    assert result.data["action"] == "nothing_skipped"
    assert result.data["changed"] is False


@pytest.mark.usefixtures("updates")
@pytest.mark.parametrize("clear", [False, True])
async def test_auto_update_cannot_skip(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    clear: bool,  # noqa: FBT001
) -> None:
    """Test an entity that installs by itself cannot skip, nor clear a skip."""
    result = await call(_NAME, hass_admin_user, entity_id="update.auto", clear=clear)

    assert result.error
    assert "installs its updates by itself" in result.data["error"]
    assert _skipped(hass, "update.auto") is None


@pytest.mark.usefixtures("updates")
async def test_up_to_date(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test there is no skipping when nothing waits."""
    result = await call(_NAME, hass_admin_user, entity_id="update.current")

    assert result.error
    assert "is up to date" in result.data["error"]
    assert _skipped(hass, "update.current") is None


async def test_no_latest_version(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test there is no skipping a version nobody knows."""
    # pylint: disable-next=protected-access
    updates["firmware"]._attr_latest_version = None  # noqa: SLF001
    updates["firmware"].async_write_ha_state()

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "does not know of a latest version" in result.data["error"]


async def test_unavailable(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an unavailable entity is refused, rather than skipped without a word."""
    make_unavailable(updates["firmware"])

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "update.firmware is unavailable" in result.data["error"]


@pytest.mark.usefixtures("updates")
async def test_not_an_update_entity(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an entity of another domain is told, with where to look."""
    result = await call(_NAME, hass_admin_user, entity_id="switch.kettle")

    assert result.error
    assert "is a switch entity" in result.data["error"]


@pytest.mark.usefixtures("updates")
async def test_skip_is_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator skips nothing."""
    result = await call(_NAME, hass_read_only_user, entity_id="update.firmware")

    assert result.error
    assert "administrators" in result.data["error"]
    assert _skipped(hass, "update.firmware") is None


@pytest.mark.usefixtures("updates")
async def test_skip_needs_a_user(hass: HomeAssistant, call: CallTool) -> None:
    """Test a skip without a user is refused."""
    result = await call(_NAME, None, entity_id="update.firmware")

    assert result.error
    assert "no user" in result.data["error"]
    assert _skipped(hass, "update.firmware") is None

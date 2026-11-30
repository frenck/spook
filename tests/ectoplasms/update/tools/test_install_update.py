"""Tests for the spook__install_update tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING

from homeassistant.exceptions import HomeAssistantError

from custom_components.spook.ectoplasms.update.tools import install_update
import pytest
from tests.ectoplasms.update.conftest import make_unavailable

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.update.conftest import CallTool, MockUpdateEntity

_NAME = "spook__install_update"


@pytest.fixture
def no_waiting(monkeypatch: pytest.MonkeyPatch) -> None:
    """Have the tool stop waiting for an install almost at once."""
    monkeypatch.setattr(install_update, "ANSWER_WITHIN", 0.01)


async def test_install_that_finishes(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a quick install is waited for, and the new version told."""
    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data["action"] == "installed"
    assert result.data["version_before"] == "1.0.0"
    assert result.data["version_after"] == "1.1.0"
    assert "never restarts" in result.data["note"]
    assert updates["firmware"].installs == [(None, False)]
    assert hass.states.get("update.firmware").state == "off"


async def test_install_a_version_with_a_backup_first(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a version and a backup are passed on to the entity."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="update.firmware",
        version="1.0.5",
        backup=True,
    )

    assert not result.error
    assert result.data["version_after"] == "1.0.5"
    assert result.data["backup_first"] is True
    assert updates["firmware"].installs == [("1.0.5", True)]


async def test_install_that_is_only_passed_on_is_not_told_as_done(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test the action being done is not taken for the install being done.

    Some updates only pass the request on to a device, which installs in
    its own time. The entity still says the old version, so it started.
    """
    firmware = updates["firmware"]
    firmware.installs_itself = False

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert firmware.installs == [(None, False)]
    assert result.data["action"] == "install_started"
    assert result.data["version_before"] == "1.0.0"
    assert result.data["version"] == "1.1.0"
    assert "version_after" not in result.data
    assert "spook__list_updates" in result.data["note"]


async def test_install_of_the_version_that_is_installed_is_not_told_as_done(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test installing the same version again cannot be seen to be done.

    The version says nothing then: it was that before, and is that after.
    """
    result = await call(
        _NAME, hass_admin_user, entity_id="update.firmware", version="1.0.0"
    )

    assert not result.error
    assert updates["firmware"].installs == [("1.0.0", False)]
    assert result.data["action"] == "install_started"


@pytest.mark.usefixtures("no_waiting")
async def test_slow_install_runs_on(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a slow install is told as started, and goes on after the answer."""
    firmware = updates["firmware"]
    firmware.hold = asyncio.Event()

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert not result.error
    assert result.data["action"] == "install_started"
    assert result.data["version"] == "1.1.0"
    assert "spook__list_updates" in result.data["note"]
    assert "restarts Home Assistant" in result.data["note"]
    assert hass.states.get("update.firmware").attributes["in_progress"] is True

    firmware.hold.set()
    await hass.async_block_till_done()

    assert hass.states.get("update.firmware").attributes["installed_version"] == (
        "1.1.0"
    )


@pytest.mark.usefixtures("no_waiting")
async def test_slow_install_that_fails_is_logged(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test an install that fails after the answer ends up in the log."""
    firmware = updates["firmware"]
    firmware.hold = asyncio.Event()
    firmware.install_error = HomeAssistantError("the download broke")

    await call(_NAME, hass_admin_user, entity_id="update.firmware")
    firmware.hold.set()
    await hass.async_block_till_done()

    assert [
        record.getMessage()
        for record in caplog.records
        if record.levelno == logging.ERROR
    ] == ["Installing the update of update.firmware failed: the download broke"]


@pytest.mark.usefixtures("no_waiting")
async def test_install_already_running(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a second install is refused while the first one runs.

    The entity does not report its own progress, so the `update.install`
    action would start a second one. The state knows better.
    """
    firmware = updates["firmware"]
    firmware.hold = asyncio.Event()
    await call(_NAME, hass_admin_user, entity_id="update.firmware")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "being installed right now" in result.data["error"]
    assert "spook__list_updates" in result.data["error"]
    assert firmware.installs == [(None, False)]

    firmware.hold.set()
    await hass.async_block_till_done()


async def test_install_that_fails(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an install that fails quickly is an answer, not raised."""
    updates["firmware"].install_error = HomeAssistantError("the download broke")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert result.data["error"] == (
        "Installing the update of update.firmware failed: the download broke"
    )


async def test_install_that_crashes(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test an integration that blows up is an answer, not raised."""
    updates["firmware"].install_error = ValueError("bad JSON")

    result = await call(_NAME, hass_admin_user, entity_id="update.firmware")

    assert result.error
    assert "ran into an error" in result.data["error"]


@pytest.mark.parametrize(
    ("tool_args", "expected"),
    [
        (
            {"entity_id": "update.notify_only"},
            "cannot be installed from Home Assistant",
        ),
        ({"entity_id": "update.current"}, "has no update to install"),
        (
            {"entity_id": "update.app", "version": "2.0.5"},
            "cannot install a specific version",
        ),
        ({"entity_id": "update.app", "backup": True}, "spook__create_backup"),
        ({"entity_id": "light.kitchen"}, "is a light entity"),
        ({"entity_id": "update.nope"}, "There is no update entity"),
    ],
)
async def test_refusals(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
    tool_args: dict[str, str | bool],
    expected: str,
) -> None:
    """Test what an entity cannot do is refused with the reason, and not tried."""
    result = await call(_NAME, hass_admin_user, **tool_args)

    assert result.error
    assert expected in result.data["error"]
    assert not any(entity.installs for entity in updates.values())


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
    assert not updates["firmware"].installs


async def test_reinstall_a_version_of_a_current_entity(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a given version installs on an entity that is up to date, as Core allows."""
    result = await call(
        _NAME, hass_admin_user, entity_id="update.current", version="2.9.0"
    )

    assert not result.error
    assert updates["current"].installs == [("2.9.0", False)]


async def test_install_is_for_administrators(
    hass_read_only_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test a user who is not an administrator installs nothing."""
    result = await call(_NAME, hass_read_only_user, entity_id="update.firmware")

    assert result.error
    assert "administrators" in result.data["error"]
    assert not updates["firmware"].installs


async def test_install_needs_a_user(
    updates: dict[str, MockUpdateEntity], call: CallTool
) -> None:
    """Test an install without a user is refused."""
    result = await call(_NAME, None, entity_id="update.firmware")

    assert result.error
    assert "no user" in result.data["error"]
    assert not updates["firmware"].installs

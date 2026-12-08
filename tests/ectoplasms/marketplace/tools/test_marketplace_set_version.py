"""Tests for the spook__marketplace_set_version tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.marketplace.exceptions import (
    GitHubAnonymousRateLimitError,
)

import pytest
from tests.tool_helpers import SPOOK_CREDIT
from tests.ectoplasms.marketplace.conftest import fake_install

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.repositories.base import Repository

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_set_version"


@pytest.fixture
def outdated(add_repository: AddRepository) -> Repository:
    """Return an installed integration with a newer version out."""
    return add_repository(
        "someone/thing",
        domain="thing",
        installed=True,
        installed_version="0.9.0",
        last_version="1.0.0",
    )


async def test_update_to_the_newest(
    hass_admin_user: MockUser, outdated: Repository, call: CallTool
) -> None:
    """Test leaving the version out updates to the newest one."""
    installs = fake_install(outdated, restart=True)

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert not result.error
    assert result.data == {
        "repository": "someone/thing",
        "action": "updated",
        "version_before": "0.9.0",
        "version_after": "1.0.0",
        "restart_required": True,
        "reload_dashboards": False,
        "credit": SPOOK_CREDIT,
    }
    # The version the update entity and the panel hand on: the newest.
    assert installs == ["1.0.0"]


async def test_go_back_to_an_older_version(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test an older version is installed when asked for."""
    repository = add_repository(
        "someone/thing", domain="thing", installed=True, installed_version="1.0.0"
    )
    installs = fake_install(repository)

    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", version="0.9.0"
    )

    assert result.data["action"] == "version_changed"
    assert result.data["version_before"] == "1.0.0"
    assert result.data["version_after"] == "0.9.0"
    assert installs == ["0.9.0"]


async def test_the_version_that_is_installed(
    hass_admin_user: MockUser, outdated: Repository, call: CallTool
) -> None:
    """Test asking for the installed version changes nothing."""
    installs = fake_install(outdated)

    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", version="0.9.0"
    )

    assert result.error
    assert (
        "Version 0.9.0 of someone/thing is already installed" in (result.data["error"])
    )
    assert not installs


async def test_something_not_installed(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test something not installed points at the tool that installs it."""
    repository = add_repository("someone/thing", domain="thing")
    installs = fake_install(repository)

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "someone/thing is not installed" in result.data["error"]
    assert "spook__marketplace_install" in result.data["error"]
    assert not installs


async def test_rate_limited(
    hass_admin_user: MockUser, outdated: Repository, call: CallTool
) -> None:
    """Test running out of GitHub requests is an answer, and keeps the version."""
    fake_install(outdated, error=GitHubAnonymousRateLimitError())

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "GitHub limits how often" in result.data["error"]
    assert outdated.data.installed_version == "0.9.0"


async def test_set_version_is_for_administrators(
    hass_read_only_user: MockUser, outdated: Repository, call: CallTool
) -> None:
    """Test a user who is not an administrator changes nothing."""
    installs = fake_install(outdated)

    result = await call(_NAME, hass_read_only_user, repository="someone/thing")

    assert result.error
    assert "administrators" in result.data["error"]
    assert not installs
    assert outdated.data.installed_version == "0.9.0"


async def test_set_version_needs_a_user(outdated: Repository, call: CallTool) -> None:
    """Test a change of version without a user is refused."""
    installs = fake_install(outdated)

    result = await call(_NAME, None, repository="someone/thing")

    assert result.error
    assert "no user" in result.data["error"]
    assert not installs
    assert outdated.data.installed_version == "0.9.0"

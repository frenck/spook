"""Tests for the spook__marketplace_uninstall tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.marketplace.enums import RepositoryCategory

import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_uninstall"


def _keep_files(repository: Repository) -> AsyncMock:
    """Leave the disk alone, the Marketplace's uninstall around it still runs."""
    remove = AsyncMock(return_value=True)
    repository.remove_local_directory = remove
    repository.update_repository = AsyncMock()
    return remove


@pytest.fixture
def installed(add_repository: AddRepository) -> Repository:
    """Return an installed integration, which is not set up."""
    return add_repository(
        "someone/thing", domain="thing", installed=True, installed_version="1.0.0"
    )


async def test_uninstall(
    hass_admin_user: MockUser, installed: Repository, call: CallTool
) -> None:
    """Test the files go, and the result says Home Assistant needs a restart.

    An integration only set up from YAML keeps running until a restart, so
    the Marketplace raises its restart repair for it.
    """
    remove = _keep_files(installed)

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert not result.error
    assert result.data == {
        "repository": "someone/thing",
        "action": "uninstalled",
        "version_before": "1.0.0",
        "version_after": None,
        "restart_required": True,
        "reload_dashboards": False,
        "credit": SPOOK_CREDIT,
    }
    remove.assert_awaited_once()
    assert not installed.data.installed


async def test_uninstall_asks_github_only_when_connected(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    installed: Repository,
    call: CallTool,
) -> None:
    """Test what is on disk is enough without a GitHub account connected."""
    marketplace.configuration.token = None
    _keep_files(installed)

    await call(_NAME, hass_admin_user, repository="someone/thing")

    installed.update_repository.assert_not_awaited()


async def test_spook_does_not_remove_itself(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test Spook refuses to uninstall the code that runs the tool."""
    spook = add_repository(
        "frenck/spook", domain="spook", installed=True, installed_version="1.0.0"
    )
    remove = _keep_files(spook)

    result = await call(_NAME, hass_admin_user, repository="frenck/spook")

    assert result.error
    assert "Spook does not uninstall itself" in result.data["error"]
    assert "in the Marketplace itself" in result.data["error"]
    remove.assert_not_awaited()
    assert spook.data.installed


async def test_an_integration_still_set_up(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    installed: Repository,
    call: CallTool,
) -> None:
    """Test an integration with a config entry stays, as its entry needs it."""
    MockConfigEntry(domain="thing").add_to_hass(hass)
    remove = _keep_files(installed)

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "Devices & services" in result.data["error"]
    remove.assert_not_awaited()
    assert installed.data.installed


async def test_something_not_installed(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test uninstalling what is not installed is an answer."""
    add_repository("someone/card", RepositoryCategory.PLUGIN)

    result = await call(_NAME, hass_admin_user, repository="someone/card")

    assert result.error
    assert "someone/card is not installed" in result.data["error"]


async def test_uninstall_that_fails(
    hass_admin_user: MockUser, installed: Repository, call: CallTool
) -> None:
    """Test files that cannot be removed are an answer, and it stays installed."""
    _keep_files(installed).return_value = False

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "Could not uninstall someone/thing" in result.data["error"]
    assert installed.data.installed


async def test_uninstall_is_for_administrators(
    hass_read_only_user: MockUser, installed: Repository, call: CallTool
) -> None:
    """Test a user who is not an administrator removes nothing."""
    remove = _keep_files(installed)

    result = await call(_NAME, hass_read_only_user, repository="someone/thing")

    assert result.error
    assert "administrators" in result.data["error"]
    remove.assert_not_awaited()
    assert installed.data.installed


async def test_uninstall_needs_a_user(installed: Repository, call: CallTool) -> None:
    """Test an uninstall without a user is refused."""
    remove = _keep_files(installed)

    result = await call(_NAME, None, repository="someone/thing")

    assert result.error
    assert "no user" in result.data["error"]
    remove.assert_not_awaited()
    assert installed.data.installed

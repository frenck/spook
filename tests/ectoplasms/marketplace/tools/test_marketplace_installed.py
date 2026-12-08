"""Tests for the spook__marketplace_installed tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.marketplace.enums import RepositoryCategory

import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_installed"


@pytest.fixture
def installed(add_repository: AddRepository) -> None:
    """Install two things, one with an update waiting, and list one more."""
    add_repository(
        "someone/up-to-date-card",
        RepositoryCategory.PLUGIN,
        installed=True,
        installed_version="1.0.0",
    )
    outdated = add_repository(
        "someone/behind", installed=True, installed_version="0.9.0", domain="behind"
    )
    outdated.pending_restart = True
    add_repository("someone/not-installed")


@pytest.mark.usefixtures("installed")
async def test_installed(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test what is installed, by name, with what waits for it."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data == {
        "total": 2,
        "updates_available": 1,
        "repositories": [
            {
                "repository": "someone/behind",
                "name": "Behind",
                "category": "integration",
                "installed": True,
                "installed_version": "0.9.0",
                "available_version": "1.0.0",
                "update_available": True,
                "restart_required": True,
            },
            {
                "repository": "someone/up-to-date-card",
                "name": "Up To Date Card",
                "category": "plugin",
                "installed": True,
                "installed_version": "1.0.0",
                "available_version": "1.0.0",
                "update_available": False,
                "restart_required": False,
            },
        ],
        "credit": SPOOK_CREDIT,
    }


@pytest.mark.usefixtures("installed")
async def test_installed_filters_and_limit(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only updates, only a category, and the limit with its total."""
    result = await call(_NAME, hass_admin_user, updates_only=True)
    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/behind"
    ]

    result = await call(_NAME, hass_admin_user, category="plugin")
    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/up-to-date-card"
    ]

    result = await call(_NAME, hass_admin_user, limit=1)
    assert result.data["total"] == 2  # noqa: PLR2004
    assert len(result.data["repositories"]) == 1


@pytest.mark.usefixtures("marketplace")
async def test_installed_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator gets nothing."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]

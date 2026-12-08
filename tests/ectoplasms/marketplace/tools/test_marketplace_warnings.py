"""Tests for the spook__marketplace_warnings tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.marketplace.const import STORAGE_VERSION

import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.base import MarketplaceManager

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_warnings"


@pytest.fixture
def warnings(
    hass_storage: dict[str, Any],
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
) -> None:
    """Store critical repositories, and remove some from the catalog."""
    hass_storage["marketplace.critical"] = {
        "version": STORAGE_VERSION,
        "key": "marketplace.critical",
        "data": [
            # Removed from this house, nobody confirmed its repair yet.
            {
                "repository": "bad/actor",
                "reason": "Steals tokens",
                "link": "https://example.com/bad",
                "acknowledged": False,
            },
            {
                "repository": "worse/actor",
                "reason": "Mines coins",
                "link": "https://example.com/worse",
                "acknowledged": False,
            },
            # Never installed here.
            {
                "repository": "other/bad",
                "reason": "Also bad",
                "link": "https://example.com/other",
                "acknowledged": True,
            },
        ],
    }

    add_repository("old/abandoned", installed=True, domain="abandoned")
    add_repository("old/ignored", installed=True, domain="ignored")
    add_repository("old/not-installed")
    for full_name in ("old/abandoned", "old/ignored", "old/not-installed"):
        marketplace.repositories.removed_repository(full_name).update_data(
            {"reason": "Not maintained", "removal_type": "remove"}
        )
    marketplace.common.ignored_repositories.add("old/ignored")


@pytest.mark.usefixtures("warnings")
async def test_warnings(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test what concerns this house, and nothing the user chose to ignore."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data == {
        "critical_total": 2,
        "critical": [
            {
                "repository": "bad/actor",
                "reason": "Steals tokens",
                "link": "https://example.com/bad",
                "installed": False,
                "acknowledged": False,
            },
            {
                "repository": "worse/actor",
                "reason": "Mines coins",
                "link": "https://example.com/worse",
                "installed": False,
                "acknowledged": False,
            },
        ],
        "removed_total": 1,
        "removed": [
            {
                "repository": "old/abandoned",
                "name": "Abandoned",
                "category": "integration",
                "reason": "Not maintained",
                "link": None,
                "removal_type": "remove",
            }
        ],
        "credit": SPOOK_CREDIT,
    }


async def test_a_critical_one_it_could_not_remove(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a critical repository still installed is reported.

    When the Marketplace fails to remove one, it does not store it, so it
    tries again. Only the list it fetched has it. One in that list that is
    not installed here is none of this house's business.
    """
    add_repository("bad/stuck", installed=True, domain="stuck")
    marketplace.critical_repositories = [
        {"repository": "bad/stuck", "reason": "Steals tokens", "link": "https://x"},
        {"repository": "bad/elsewhere", "reason": "Also bad", "link": "https://y"},
    ]

    result = await call(_NAME, hass_admin_user)

    assert result.data["critical"] == [
        {
            "repository": "bad/stuck",
            "reason": "Steals tokens",
            "link": "https://x",
            "installed": True,
            "acknowledged": False,
        }
    ]


async def test_a_critical_one_renamed_since(
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a critical repository installed under a new name is reported.

    The warning keeps the name it was given under. Renamed on GitHub since,
    the repository is installed under its new one. One stored and
    acknowledged, one only in the list that was fetched: both are in this
    house, and say what they go by now.
    """
    hass_storage["marketplace.critical"] = {
        "version": STORAGE_VERSION,
        "key": "marketplace.critical",
        "data": [
            {
                "repository": "bad/old-stored",
                "reason": "Steals tokens",
                "link": "https://x",
                "acknowledged": True,
            },
        ],
    }
    add_repository("bad/new-stored", installed=True, domain="stored")
    add_repository("bad/new-fetched", installed=True, domain="fetched")
    marketplace.common.renamed_repositories.update(
        {"bad/old-stored": "bad/new-stored", "bad/old-fetched": "bad/new-fetched"}
    )
    marketplace.critical_repositories = [
        {"repository": "bad/old-fetched", "reason": "Mines coins", "link": "https://y"},
    ]

    result = await call(_NAME, hass_admin_user)

    assert result.data["critical"] == [
        {
            "repository": "bad/old-stored",
            "reason": "Steals tokens",
            "link": "https://x",
            "installed": True,
            "acknowledged": True,
            "installed_as": "bad/new-stored",
        },
        {
            "repository": "bad/old-fetched",
            "reason": "Mines coins",
            "link": "https://y",
            "installed": True,
            "acknowledged": False,
            "installed_as": "bad/new-fetched",
        },
    ]


async def test_a_removed_one_renamed_since(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test a removed repository renamed since is told, unless it is ignored.

    The catalog removed both under their old names. Ignoring one stores the
    name it goes by now.
    """
    add_repository("new/abandoned", installed=True, domain="abandoned")
    add_repository("new/ignored", installed=True, domain="ignored")
    marketplace.common.renamed_repositories.update(
        {"old/abandoned": "new/abandoned", "old/ignored": "new/ignored"}
    )
    for full_name in ("old/abandoned", "old/ignored"):
        marketplace.repositories.removed_repository(full_name).update_data(
            {"reason": "Not maintained", "removal_type": "remove"}
        )
    marketplace.common.ignored_repositories.add("new/ignored")

    result = await call(_NAME, hass_admin_user)

    assert [entry["repository"] for entry in result.data["removed"]] == [
        "new/abandoned"
    ]


@pytest.mark.usefixtures("marketplace")
async def test_no_warnings(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a Marketplace without warnings says so plainly."""
    result = await call(_NAME, hass_admin_user)

    assert result.data == {
        "critical_total": 0,
        "critical": [],
        "removed_total": 0,
        "removed": [],
        "credit": SPOOK_CREDIT,
    }


@pytest.mark.usefixtures("warnings")
async def test_warnings_limit(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the limit caps each list, and the totals still count them."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["critical_total"] == 2  # noqa: PLR2004
    assert [entry["repository"] for entry in result.data["critical"]] == ["bad/actor"]


@pytest.mark.usefixtures("marketplace")
async def test_warnings_are_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator gets nothing."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]

"""Tests for the spook__marketplace_add_repository tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components.marketplace.const import DOMAIN as MARKETPLACE_DOMAIN
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.exceptions import (
    MarketplaceError,
    RepositoryArchivedError,
)
from homeassistant.components.marketplace.repositories import (
    REPOSITORY_CLASSES,
    IntegrationRepository,
)

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_add_repository"


@pytest.fixture
def register(marketplace: MarketplaceManager) -> AsyncMock:
    """Stand in for what reads a repository from GitHub, and register it."""

    async def _register(
        repository_full_name: str, category: RepositoryCategory, **_: Any
    ) -> None:
        repository = REPOSITORY_CLASSES[RepositoryCategory(category)](
            marketplace, repository_full_name
        )
        repository.data.id = "4242"
        marketplace.repositories.register(repository)
        marketplace.common.custom_repositories.add(repository.data.id)

    mock = AsyncMock(side_effect=_register)
    marketplace.async_register_repository = mock
    return mock


async def test_add(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test a repository named by its address is added, in its category."""
    result = await call(
        _NAME,
        hass_admin_user,
        repository="https://github.com/Someone/Thing",
        category="plugin",
    )

    assert not result.error
    assert result.data["repository"] == "someone/thing"
    assert result.data["action"] == "added"
    assert result.data["category"] == "plugin"
    assert result.data["restart_required"] is False
    assert result.data["details"]["installed"] is False
    register.assert_awaited_once_with(
        repository_full_name="someone/thing", category="plugin"
    )
    assert marketplace.repositories.get_by_full_name("someone/thing") is not None


async def test_add_works_out_the_category(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test without a category, the Marketplace is asked what it holds."""
    marketplace.async_detect_categories = AsyncMock(
        return_value=[RepositoryCategory.THEME]
    )

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.data["category"] == "theme"
    register.assert_awaited_once()


async def test_add_asks_when_it_holds_more_than_one_kind(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test a repository with more than one kind in it is left to the user."""
    marketplace.async_detect_categories = AsyncMock(
        return_value=[RepositoryCategory.THEME, RepositoryCategory.PLUGIN]
    )

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "plugin, theme" in result.data["error"]
    register.assert_not_awaited()


async def test_add_of_something_with_nothing_to_install(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test a repository with nothing to install in it is not added."""
    marketplace.async_detect_categories = AsyncMock(return_value=[])

    result = await call(_NAME, hass_admin_user, repository="someone/thing")

    assert result.error
    assert "nothing the Marketplace can install" in result.data["error"]
    register.assert_not_awaited()


@pytest.mark.parametrize(
    ("repository", "message"),
    [
        # Refused by the Marketplace itself, before it asks GitHub anything.
        ("home-assistant/core", "come with Home Assistant"),
        ("hassio-addons/repository", "holds apps"),
    ],
)
@pytest.mark.usefixtures("marketplace")
async def test_add_what_the_marketplace_does_not_manage(
    hass_admin_user: MockUser, call: CallTool, repository: str, message: str
) -> None:
    """Test Home Assistant itself and apps are refused, in its own words."""
    result = await call(_NAME, hass_admin_user, repository=repository)

    assert result.error
    assert message in result.data["error"]


async def test_add_what_is_there_already(
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test a repository the Marketplace has is not added twice."""
    add_repository("someone/thing")

    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", category="integration"
    )

    assert result.error
    assert "already in the Marketplace" in result.data["error"]
    register.assert_not_awaited()


async def test_add_that_fails(
    hass_admin_user: MockUser, register: AsyncMock, call: CallTool
) -> None:
    """Test the first error of the check is what is told."""
    register.side_effect = None
    register.return_value = [
        MarketplaceError(
            translation_domain=MARKETPLACE_DOMAIN,
            translation_key="repository_manifest_not_in_root",
            translation_placeholders={"repository": "someone/thing"},
        )
    ]

    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", category="integration"
    )

    assert result.error
    assert "has no hacs.json in its root" in result.data["error"]


async def test_add_of_an_archived_repository(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    monkeypatch: pytest.MonkeyPatch,
    call: CallTool,
) -> None:
    """Test an archived repository is not reported as added.

    The Marketplace's own register step catches the archived error and
    registers nothing, without a word. It notes the repository as archived.
    """

    async def _archived(repository: Repository) -> None:
        marketplace.common.archived_repositories.add(repository.data.full_name)
        raise RepositoryArchivedError

    monkeypatch.setattr(IntegrationRepository, "async_registration", _archived)

    result = await call(
        _NAME, hass_admin_user, repository="someone/old", category="integration"
    )

    assert result.error
    assert "someone/old is archived" in result.data["error"]
    assert marketplace.repositories.get_by_full_name("someone/old") is None


@pytest.mark.usefixtures("marketplace")
async def test_add_of_something_not_a_repository(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test something that names no repository is an answer."""
    result = await call(_NAME, hass_admin_user, repository="not a repository")

    assert result.error
    assert "Could not read a GitHub repository" in result.data["error"]


async def test_add_to_a_category_that_is_off(
    hass_admin_user: MockUser,
    marketplace: MarketplaceManager,
    register: AsyncMock,
    call: CallTool,
) -> None:
    """Test a category the Marketplace has not turned on is refused."""
    marketplace.common.categories.discard(RepositoryCategory.THEME)

    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", category="theme"
    )

    assert result.error
    assert "theme category" in result.data["error"]
    register.assert_not_awaited()


@pytest.mark.parametrize("github_token", [None])
async def test_add_needs_github(
    hass_admin_user: MockUser, register: AsyncMock, call: CallTool
) -> None:
    """Test adding a repository needs a GitHub account connected."""
    result = await call(
        _NAME, hass_admin_user, repository="someone/thing", category="plugin"
    )

    assert result.error
    assert "Connect a GitHub account" in result.data["error"]
    register.assert_not_awaited()


async def test_add_needs_the_warning_read(
    hass: HomeAssistant, register: AsyncMock, call: CallTool
) -> None:
    """Test an administrator who did not read the warning adds nothing."""
    other_admin = await hass.auth.async_create_user(
        "Other admin", group_ids=[GROUP_ID_ADMIN]
    )

    result = await call(
        _NAME, other_admin, repository="someone/thing", category="plugin"
    )

    assert result.error
    # In Home Assistant's own words, which change between versions.
    assert "warning" in result.data["error"]
    assert "accept" in result.data["error"]
    register.assert_not_awaited()


async def test_add_is_for_administrators(
    hass_read_only_user: MockUser, register: AsyncMock, call: CallTool
) -> None:
    """Test a user who is not an administrator adds nothing."""
    result = await call(
        _NAME, hass_read_only_user, repository="someone/thing", category="plugin"
    )

    assert result.error
    assert "administrators" in result.data["error"]
    register.assert_not_awaited()


async def test_add_needs_a_user(register: AsyncMock, call: CallTool) -> None:
    """Test adding a repository without a user is refused."""
    result = await call(_NAME, None, repository="someone/thing", category="plugin")

    assert result.error
    assert "no user" in result.data["error"]
    register.assert_not_awaited()

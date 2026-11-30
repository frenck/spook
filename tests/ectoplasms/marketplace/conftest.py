"""Fixtures for the tests of Spook's Marketplace tools.

The Marketplace is Home Assistant's own, and so is everything here that is
not GitHub: a real Marketplace, with real repositories of each kind, set up
the way its config entry sets it up, without starting what fetches the
catalog. What would reach GitHub is replaced per test, at the lowest point
that keeps the Marketplace's own checks running.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.marketplace.base import MarketplaceManager
from homeassistant.components.marketplace.const import (
    CONF_WARNING_ACCEPTED,
    DOMAIN as MARKETPLACE_DOMAIN,
)
from homeassistant.components.marketplace.coordinator import (
    MarketplaceUpdateCoordinator,
)
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.repositories import REPOSITORY_CLASSES
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_TOKEN
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook import llm as spook_llm, llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

# How the Marketplace stores that a user read its first-run warning.
WARNING_ACCEPTANCE = {"version": 1, "accepted_at": "2026-09-01T12:00:00+00:00"}

type CallTool = Callable[..., Awaitable[ToolResult]]
type AddRepository = Callable[..., Repository]


def llm_context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


def offered(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools on offer for the admin API."""
    tools = spook_llm.async_get_tools(
        hass, llm_context(None), spook_llm.LLM_API_HOME_ASSISTANT
    )
    return set() if tools is None else {tool.name for tool in tools.tools}


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
def github_token() -> str | None:
    """Return the token of the connected GitHub account, None for none."""
    return "token"


@pytest.fixture
async def marketplace(
    hass: HomeAssistant, hass_admin_user: MockUser, github_token: str | None
) -> MarketplaceManager:
    """Return a Marketplace that is set up and loaded, with nothing in it.

    The administrator of the tests read its warning. Its translations are
    loaded, as setting it up loads them, so its messages read as they do.
    """
    assert await async_setup_component(hass, "lovelace", {})

    data: dict[str, Any] = {
        CONF_WARNING_ACCEPTED: {hass_admin_user.id: WARNING_ACCEPTANCE}
    }
    if github_token:
        data[CONF_TOKEN] = github_token
    entry = MockConfigEntry(
        domain=MARKETPLACE_DOMAIN, data=data, state=ConfigEntryState.LOADED
    )
    entry.add_to_hass(hass)

    manager = MarketplaceManager(hass, entry)
    manager.common.categories = set(RepositoryCategory)
    manager.coordinators = {
        category: MarketplaceUpdateCoordinator() for category in RepositoryCategory
    }
    entry.runtime_data = manager

    await async_get_translations(hass, "en", "exceptions", {MARKETPLACE_DOMAIN})
    hass.config.components.add(MARKETPLACE_DOMAIN)
    return manager


@pytest.fixture
def add_repository(marketplace: MarketplaceManager) -> AddRepository:
    """Return what puts a repository in the catalog, as the catalog does."""
    next_id = iter(range(1000, 100_000))

    def _add(
        full_name: str,
        category: RepositoryCategory = RepositoryCategory.INTEGRATION,
        **data: Any,
    ) -> Repository:
        repository = REPOSITORY_CLASSES[category](marketplace, full_name)
        repository.data.update_data(
            {
                "id": str(next(next_id)),
                "description": f"The {full_name} repository.",
                "last_fetched": dt_util.utcnow(),
                "last_version": "1.0.0",
                "releases": True,
                "published_tags": ["1.0.0", "0.9.0"],
                "default_branch": "main",
                **data,
            }
        )
        # Where the files go follows from the domain, which it has only now.
        repository.content.path.local = repository.localpath
        marketplace.repositories.register(repository, default=True)
        return repository

    return _add


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    async def _call(name: str, user: MockUser | None, **tool_args: Any) -> ToolResult:
        tools = spook_llm.async_get_tools(
            hass, llm_context(user), spook_llm.LLM_API_HOME_ASSISTANT
        )
        assert tools is not None
        tool = next(tool for tool in tools.tools if tool.name == name)
        return await tool.async_call(
            hass, ToolInput(tool_name=name, tool_args=tool_args), llm_context(user)
        )

    return _call


def fake_install(
    repository: Repository, *, restart: bool = False, error: Exception | None = None
) -> list[str | None]:
    """Stand in for the part of an install that downloads, and note each one.

    Only the part that reaches GitHub. The Marketplace's own install around
    it still runs: its lock, the confirmation it asks for, its bookkeeping.
    """
    installs: list[str | None] = []

    async def _async_install_repository(ref: str | None) -> None:
        installs.append(ref)
        if error is not None:
            raise error
        repository.data.installed = True
        repository.data.installed_version = ref or repository.data.last_version
        # What an integration's own post install step says of code the
        # loader already knows.
        repository.pending_restart = restart

    # The method of this one repository, not of every repository of its kind.
    # pylint: disable-next=protected-access
    repository._async_install_repository = _async_install_repository  # noqa: SLF001
    return installs

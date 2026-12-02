"""Fixtures for the tests of Spook's backup tools.

The backup integration is Home Assistant's own, set up the way a start sets
it up, with its manager and the location on this machine. What would read
or write a backup is replaced per test, on the manager itself: listing the
backups, and starting one.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.backup import async_get_manager
from homeassistant.components.backup.manager import AgentBackupStatus, ManagerBackup
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook import llm as spook_llm, llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.components.backup.manager import BackupManager
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

BACKUP_TOOLS = {"spook__create_backup", "spook__list_backups"}

# What the automatic backups are encrypted with, in these tests.
ENCRYPTION_KEY = "hunter2"

# The location on this machine, as the backup integration names its own.
LOCAL = "backup.local"


def backup(backup_id: str, days_ago: float, **fields: object) -> ManagerBackup:
    """Return a backup as the manager lists it, made so many days ago."""
    return ManagerBackup(
        **{
            "agents": {LOCAL: AgentBackupStatus(protected=True, size=50 * 1024 * 1024)},
            "addons": [],
            "backup_id": backup_id,
            "date": (dt_util.utcnow() - timedelta(days=days_ago)).isoformat(),
            "database_included": True,
            "extra_metadata": {},
            "failed_addons": [],
            "failed_agent_ids": [],
            "failed_folders": [],
            "folders": [],
            "homeassistant_included": True,
            "homeassistant_version": "2026.11.3",
            "name": f"Backup {backup_id}",
            "with_automatic_settings": True,
            **fields,
        }
    )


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
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
async def manager(hass: HomeAssistant) -> AsyncIterator[BackupManager]:
    """Return the backup manager, set up the way a start does, and idle."""
    assert await async_setup_component(hass, "backup", {})
    # Its config entry comes from a discovery flow, in a task of its own.
    await hass.async_block_till_done(wait_background_tasks=True)
    backup_manager = async_get_manager(hass)
    assert str(backup_manager.state) == "idle"

    yield backup_manager

    # Nothing left scheduled after the test.
    # pylint: disable-next=protected-access
    backup_manager.config.data.schedule._unschedule_next(backup_manager)  # noqa: SLF001


@pytest.fixture
def automatic_backups(manager: BackupManager) -> BackupManager:
    """Return the manager with automatic backups set up, as the wizard does."""
    manager.config.update(
        automatic_backups_configured=True,
        create_backup={"agent_ids": [LOCAL], "password": ENCRYPTION_KEY},
    )
    return manager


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

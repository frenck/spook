"""Fixtures for the tests of Spook's update tools and actions.

The update integration is Home Assistant's own, with its own actions and
their checks. Only the entities are made up: a platform of update entities
that note what they were asked to install, and install it without going
anywhere.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import setup_test_component_platform

from homeassistant.components.update import (
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntity,
    UpdateEntityFeature,
)
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component

from custom_components.spook import llm as spook_llm, llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    import asyncio
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

UPDATE_TOOLS = {
    "spook__install_update",
    "spook__list_updates",
    "spook__release_notes",
    "spook__skip_update",
}

EVERYTHING = (
    UpdateEntityFeature.INSTALL
    | UpdateEntityFeature.SPECIFIC_VERSION
    | UpdateEntityFeature.BACKUP
    | UpdateEntityFeature.RELEASE_NOTES
)


# What a test sets on it, and what it notes, are all attributes of its own.
# pylint: disable-next=too-many-instance-attributes
class MockUpdateEntity(UpdateEntity):
    """An update entity that installs without going anywhere."""

    _attr_should_poll = False

    def __init__(
        self,
        object_id: str,
        name: str,
        *,
        installed_version: str | None,
        latest_version: str | None,
        supported_features: UpdateEntityFeature = EVERYTHING,
        **attributes: Any,
    ) -> None:
        """Initialize the entity, with any `_attr_` it is handed."""
        self.entity_id = f"{UPDATE_DOMAIN}.{object_id}"
        self._attr_unique_id = object_id
        self._attr_name = name
        self._attr_installed_version = installed_version
        self._attr_latest_version = latest_version
        self._attr_supported_features = supported_features
        for attribute, value in attributes.items():
            setattr(self, f"_attr_{attribute}", value)

        #: Each install asked for, as (version, backup).
        self.installs: list[tuple[str | None, bool]] = []
        #: Holds an install until it is set, like a slow download.
        self.hold: asyncio.Event | None = None
        #: Raised by an install, when set.
        self.install_error: Exception | None = None
        #: Off for an entity that only passes the request on, like one of a
        #: device that installs in its own time and reports back later.
        self.installs_itself = True
        self.notes: str | None = "## What changed\n\nEverything, for the better."
        self.notes_error: Exception | None = None

    async def async_install(
        self,
        version: str | None,
        backup: bool,  # noqa: FBT001
        **kwargs: Any,  # noqa: ARG002
    ) -> None:
        """Install the version, after the hold is let go of."""
        self.installs.append((version, backup))
        if self.hold is not None:
            await self.hold.wait()
        if self.install_error is not None:
            raise self.install_error
        if self.installs_itself:
            self._attr_installed_version = version or self.latest_version

    async def async_release_notes(self) -> str | None:
        """Return the release notes, or fail to."""
        if self.notes_error is not None:
            raise self.notes_error
        return self.notes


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
async def updates(hass: HomeAssistant) -> dict[str, MockUpdateEntity]:
    """Set the update integration up with a few update entities, by object ID.

    Its translations are loaded, as setting it up loads them, so its
    messages read as they do.
    """
    entities = {
        entity.entity_id.removeprefix(f"{UPDATE_DOMAIN}."): entity
        for entity in (
            MockUpdateEntity(
                "firmware",
                "Firmware",
                installed_version="1.0.0",
                latest_version="1.1.0",
                release_summary="Faster, and fewer bugs.",
                release_url="https://example.com/firmware/1.1.0",
                title="Thing OS",
            ),
            MockUpdateEntity(
                "app",
                "App",
                installed_version="2.0.0",
                latest_version="2.1.0",
                supported_features=UpdateEntityFeature.INSTALL,
            ),
            MockUpdateEntity(
                "current",
                "Current",
                installed_version="3.0.0",
                latest_version="3.0.0",
            ),
            MockUpdateEntity(
                "notify_only",
                "Notify only",
                installed_version="1.0.0",
                latest_version="2.0.0",
                supported_features=UpdateEntityFeature(0),
            ),
            MockUpdateEntity(
                "auto",
                "Auto",
                installed_version="1.0.0",
                latest_version="1.1.0",
                auto_update=True,
            ),
        )
    }

    setup_test_component_platform(hass, UPDATE_DOMAIN, entities.values())
    assert await async_setup_component(
        hass, UPDATE_DOMAIN, {UPDATE_DOMAIN: {"platform": "test"}}
    )
    await hass.async_block_till_done()
    await async_get_translations(hass, "en", "exceptions", {UPDATE_DOMAIN})
    return entities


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


def make_unavailable(entity: MockUpdateEntity) -> None:
    """Have the entity go unavailable, as one that lost its device does."""
    # pylint: disable-next=protected-access
    entity._attr_available = False  # noqa: SLF001
    entity.async_write_ha_state()

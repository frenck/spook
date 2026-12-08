"""Fixtures for the tests of Spook's tools about users, people and zones.

A house the way Home Assistant sets one up: its own zones and people
integrations, a zone made in the UI and one from YAML, users that sign in
and one Home Assistant made for itself. Only the device trackers are made
up: states with the attributes their integrations would give them.

The person and zone tools import what they need from here.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.auth.const import GROUP_ID_USER
from homeassistant.auth.models import Credentials
from homeassistant.components.person import async_create_person
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

# What must never come out of a tool about users: a password, as its hash
# would sit in the credentials of a local login.
PASSWORD_HASH = "JDJiJDEyJHNlY3JldGhhc2hvZnBhdWx1cw=="  # noqa: S105

# The zone made in the UI, as the storage collection keeps it.
WORK = {
    "id": "work",
    "name": "Work",
    "latitude": 52.37,
    "longitude": 4.89,
    "radius": 200.0,
    "passive": False,
    "icon": "mdi:briefcase",
}

# The zone from YAML.
BEACH = {"name": "Beach", "latitude": 52.1, "longitude": 4.27, "radius": 500}


def llm_context(
    user: MockUser | User | None,
    device_id: str | None = None,
    language: str = "en",
) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language=language,
        assistant="conversation",
        device_id=device_id,
    )


def offered(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools on offer right now."""
    return {tool.name for tool in llm_tools.async_get_spook_tools(hass)}


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
async def zones(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up the zones: home, Work from the UI, and Beach from YAML."""
    hass_storage["zone"] = {
        "key": "zone",
        "version": 1,
        "data": {"items": [WORK]},
    }
    assert await async_setup_component(hass, "zone", {"zone": [BEACH]})
    await hass.async_block_till_done()


@pytest.fixture
async def paulus(
    hass: HomeAssistant,
    hass_owner_user: MockUser,  # noqa: ARG001 # pylint: disable=unused-argument
) -> User:
    """Return a user with a local login, who is not an administrator.

    Someone owns the house already: the first user made becomes its owner.
    """
    user = await hass.auth.async_create_user("Paulus", group_ids=[GROUP_ID_USER])
    await hass.auth.async_link_user(
        user,
        Credentials(
            auth_provider_type="homeassistant",
            auth_provider_id=None,
            data={"username": "paulus", "password": PASSWORD_HASH},
            is_new=False,
        ),
    )
    return user


async def used_token(hass: HomeAssistant, user: User | MockUser) -> RefreshToken:
    """Return a token of the user, used to sign in just now."""
    token = await hass.auth.async_create_refresh_token(user, "https://example.com/app")
    hass.auth.async_create_access_token(token, "192.168.1.42")
    return token


@pytest.fixture
async def system_user(hass: HomeAssistant) -> User:
    """Return a user Home Assistant made for itself."""
    return await hass.auth.async_create_system_user("Supervisor")


@pytest.fixture
async def people(
    hass: HomeAssistant,
    zones: None,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
) -> None:
    """Set up the people: Frenck at work, a guest at home without a user.

    The zones come first, as people are seen in them. Frenck has a phone
    with GPS, and is linked to the administrator. The guest is from YAML,
    tracked by the router, which only knows home.
    """
    hass.states.async_set(
        "device_tracker.frenck_phone",
        "Work",
        {
            "friendly_name": "Frenck's phone",
            "source_type": "gps",
            "latitude": 52.37,
            "longitude": 4.89,
            "gps_accuracy": 10,
            "in_zones": ["zone.work"],
        },
    )
    hass.states.async_set(
        "device_tracker.guest_laptop",
        "home",
        {"friendly_name": "Guest laptop", "source_type": "router"},
    )

    assert await async_setup_component(
        hass,
        "person",
        {
            "person": [
                {
                    "id": "guest",
                    "name": "Guest",
                    "device_trackers": [
                        "device_tracker.guest_laptop",
                        "device_tracker.gone",
                    ],
                }
            ]
        },
    )
    await async_create_person(
        hass,
        "Frenck",
        user_id=hass_admin_user.id,
        device_trackers=["device_tracker.frenck_phone"],
    )
    await hass.async_block_till_done()


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    # The tool and the user by position, so a tool argument called name
    # cannot be mistaken for the tool's.
    async def _call(
        tool_name: str,
        user: MockUser | User | None,
        /,
        device_id: str | None = None,
        language: str = "en",
        **tool_args: Any,
    ) -> ToolResult:
        context = llm_context(user, device_id, language)
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == tool_name)
        return await tool.async_call(
            hass, ToolInput(tool_name=tool_name, tool_args=tool_args), context
        )

    return _call


def confirming(call: CallTool) -> CallTool:
    """Return a call that confirms the way a model does.

    Asked to confirm, it lists first and confirms with the token of that
    list. A token handed in as text goes as it is.
    """

    async def _call(
        tool_name: str, user: MockUser | User | None, /, **tool_args: Any
    ) -> ToolResult:
        if tool_args.get("confirm") is True:
            listing = {
                key: value for key, value in tool_args.items() if key != "confirm"
            }
            listed = await call(tool_name, user, **listing)
            tool_args["confirm"] = (listed.data or {}).get("confirm", "not listed")
        return await call(tool_name, user, **tool_args)

    return _call

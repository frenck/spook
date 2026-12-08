"""Tests for the spook__update_user tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.frontend.storage import (
    async_setup_frontend_storage,
    async_user_store,
)
from homeassistant.helpers.llm import ToolInput
from tests.ectoplasms.homeassistant.tools.conftest import llm_context

from custom_components.spook.llm_tools import base as llm_tools
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

_NAME = "spook__update_user"

pytestmark = pytest.mark.usefixtures("spook_translations")


@pytest.fixture(autouse=True)
async def frontend_storage(hass: HomeAssistant) -> None:
    """Set up where the frontend keeps what a user picks on their profile."""
    await async_setup_frontend_storage(hass)


async def call(
    hass: HomeAssistant, user: MockUser | User | None, **tool_args: object
) -> ToolResult:
    """Call the tool the way Home Assistant would.

    Not with the shared call fixture: that one takes the conversation's
    language as language, and so does this tool, as the user's.
    """
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _NAME
    )
    return await tool.async_call(
        hass, ToolInput(tool_name=_NAME, tool_args=tool_args), llm_context(user)
    )


async def _language(hass: HomeAssistant, user: User) -> object:
    """Return the language value the frontend of the user reads."""
    return (await async_user_store(hass, user.id)).data.get("language")


async def test_changes_a_user(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User
) -> None:
    """Test every setting lands, and the answer says what changed."""
    store = await async_user_store(hass, paulus.id)
    await store.async_set_item("language", {"language": "en", "time_format": "24"})

    result = await call(
        hass,
        hass_admin_user,
        user_id=paulus.id,
        name="Paulus Schoutsen",
        administrator=True,
        local_only=True,
        language="nl",
    )

    assert not result.error
    assert result.data["changed"] == ["name", "administrator", "local_only", "language"]
    assert result.data["user"]["name"] == "Paulus Schoutsen"
    assert result.data["user"]["administrator"]
    assert result.data["user"]["local_only"]
    assert [group.id for group in paulus.groups] == [GROUP_ID_ADMIN]
    assert await _language(hass, paulus) == {"language": "nl", "time_format": "24"}


async def test_only_the_language(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User
) -> None:
    """Test the language alone leaves the rest of the user alone."""
    result = await call(hass, hass_admin_user, user_id=paulus.id, language="fr")

    assert not result.error
    assert result.data["changed"] == ["language"]
    assert paulus.name == "Paulus"
    assert await _language(hass, paulus) == {"language": "fr"}


async def test_wants_something_to_change(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User
) -> None:
    """Test a call with nothing to change is refused, not done."""
    result = await call(hass, hass_admin_user, user_id=paulus.id)

    assert result.error
    assert "Nothing to change" in result.data["error"]


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"language": "xx"}, "has no language xx"),
        ({"name": " "}, "cannot be empty"),
        ({"user_id": "nobody", "local_only": True}, "Could not find user: nobody"),
    ],
)
async def test_refuses_and_changes_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    paulus: User,
    args: dict[str, object],
    message: str,
) -> None:
    """Test a refused part leaves every other part undone too."""
    result = await call(
        hass,
        hass_admin_user,
        **{"user_id": paulus.id, "local_only": True, **args},
    )

    assert result.error
    assert message in result.data["error"]
    assert "Nothing was changed" in result.data["error"]
    assert not paulus.local_only
    assert await _language(hass, paulus) is None


async def test_refuses_a_system_user(
    hass: HomeAssistant, hass_admin_user: MockUser, system_user: User
) -> None:
    """Test a user Home Assistant made for itself stays as it is."""
    result = await call(hass, hass_admin_user, user_id=system_user.id, name="Mine")

    assert result.error
    assert "system-generated" in result.data["error"]
    assert system_user.name == "Supervisor"


async def test_refuses_the_owners_administrator_flag(
    hass: HomeAssistant, hass_admin_user: MockUser, paulus: User
) -> None:
    """Test the owner stays an administrator."""
    owner = next(user for user in await hass.auth.async_get_users() if user.is_owner)

    result = await call(hass, hass_admin_user, user_id=owner.id, administrator=False)

    assert result.error
    assert "owner" in result.data["error"]
    assert owner.is_admin
    assert not paulus.is_admin


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"administrator": False}, "administrator flag"),
        ({"local_only": True}, "local only"),
    ],
)
@pytest.mark.usefixtures("hass_owner_user")
async def test_refuses_the_person_asking_locking_themselves_out(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, object],
    message: str,
) -> None:
    """Test the person asking keeps what lets them ask, from wherever they are.

    The owner is an administrator too, so this is not about the last one.
    """
    result = await call(hass, hass_admin_user, user_id=hass_admin_user.id, **args)

    assert result.error
    assert "person asking" in result.data["error"]
    assert message in result.data["error"]
    assert hass_admin_user.is_admin
    assert not hass_admin_user.local_only

    # Taking local only away again is fine.
    result = await call(
        hass, hass_admin_user, user_id=hass_admin_user.id, local_only=False
    )
    assert not result.error


async def test_refuses_the_last_administrator(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the same check as the action runs: no administrator left is refused.

    There is no owner here. With another administrator around, one of them
    steps down. The last one is the person asking, and that is refused as
    leaving no administrator before it gets to who is asking.
    """
    other = await hass.auth.async_create_user("Frenck", group_ids=[GROUP_ID_ADMIN])
    assert not other.is_owner

    result = await call(hass, hass_admin_user, user_id=other.id, administrator=False)

    assert not result.error
    assert [group.id for group in other.groups] == [GROUP_ID_USER]

    result = await call(
        hass, hass_admin_user, user_id=hass_admin_user.id, administrator=False
    )

    assert result.error
    assert "without an active administrator" in result.data["error"]
    assert hass_admin_user.is_admin


async def test_only_for_administrators(hass: HomeAssistant, paulus: User) -> None:
    """Test a user who is not an administrator, or nobody, changes nothing."""
    for user in (None, paulus):
        result = await call(hass, user, user_id=paulus.id, local_only=True)
        assert result.error

    assert not paulus.local_only

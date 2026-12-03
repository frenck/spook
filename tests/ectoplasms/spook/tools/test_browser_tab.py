"""Tests for spook__get_browser_tab and spook__set_browser_tab.

On a Spook that is set up, bare: clearing the icon deletes the image it
was, and that is Spook following its settings, not the tool.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.image_upload import DOMAIN as IMAGE_UPLOAD_DOMAIN
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput

from custom_components.spook import llm_tools
from custom_components.spook.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    async_get_settings,
)
import pytest
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from tests.conftest import Upload


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
    upload: Upload,
) -> None:
    """Set Spook up bare, next to Home Assistant's image upload."""
    _ = skip_dependency_setup, upload
    await bare_spook(hass, monkeypatch)()


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    return await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )


@pytest.mark.usefixtures("set_up_spook")
async def test_nothing_set_is_home_assistant_own(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a title and icon that are not set read as nothing."""
    result = await _call(hass, "spook__get_browser_tab", hass_admin_user)

    assert not result.error
    assert result.data == {"title": None, "icon": None}


@pytest.mark.usefixtures("set_up_spook")
async def test_reading_tells_the_title_and_where_the_icon_is(
    hass: HomeAssistant, hass_admin_user: MockUser, upload: Upload
) -> None:
    """Test the icon comes with the address it is served at."""
    image_id = await upload()
    async_get_settings(hass).async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: image_id}
    )

    result = await _call(hass, "spook__get_browser_tab", hass_admin_user)

    assert result.data == {
        "title": "Beach house",
        "icon": {
            "image_id": image_id,
            "url": f"/api/image/serve/{image_id}/512x512",
        },
    }


@pytest.mark.usefixtures("set_up_spook")
async def test_setting_a_title(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a title is set tidied, and an empty one puts Home Assistant's back."""
    result = await _call(
        hass, "spook__set_browser_tab", hass_admin_user, title=" Beach house "
    )

    assert not result.error
    assert result.data == {"title": "Beach house", "icon": None}
    assert async_get_settings(hass).text(BROWSER_TAB_TITLE) == "Beach house"

    result = await _call(hass, "spook__set_browser_tab", hass_admin_user, title="")

    assert result.data == {"title": None, "icon": None}


@pytest.mark.usefixtures("set_up_spook")
async def test_a_title_that_makes_no_sense_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a title Spook cannot use says why, and changes nothing."""
    result = await _call(
        hass,
        "spook__set_browser_tab",
        hass_admin_user,
        title="x" * 65,
        clear_icon=True,
    )

    assert result.error
    assert "64 characters" in result.data["error"]
    assert async_get_settings(hass).text(BROWSER_TAB_TITLE) is None


@pytest.mark.usefixtures("set_up_spook")
async def test_clearing_the_icon_deletes_its_image(
    hass: HomeAssistant, hass_admin_user: MockUser, upload: Upload
) -> None:
    """Test a cleared icon is gone, the uploaded image too, and the title stays."""
    image_id = await upload()
    async_get_settings(hass).async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: image_id}
    )

    result = await _call(
        hass, "spook__set_browser_tab", hass_admin_user, clear_icon=True
    )
    await hass.async_block_till_done()

    assert result.data == {"title": "Beach house", "icon": None}
    assert image_id not in hass.data[IMAGE_UPLOAD_DOMAIN].data


@pytest.mark.usefixtures("set_up_spook")
async def test_nothing_to_change_is_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a call that changes nothing says what it needs."""
    for args in ({}, {"clear_icon": False}):
        result = await _call(hass, "spook__set_browser_tab", hass_admin_user, **args)
        assert result.error
        assert "Nothing to change" in result.data["error"]


@pytest.mark.usefixtures("set_up_spook")
async def test_setting_needs_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test somebody who is not an administrator, or nobody, changes nothing.

    Reading without a user is fine: there is nothing personal in it.
    """
    result = await _call(
        hass, "spook__set_browser_tab", hass_read_only_user, title="Beach house"
    )
    assert result.error
    assert "administrators" in result.data["error"]

    result = await _call(hass, "spook__set_browser_tab", None, title="Beach house")
    assert result.error
    assert "no user" in result.data["error"]

    assert async_get_settings(hass).text(BROWSER_TAB_TITLE) is None
    assert not (await _call(hass, "spook__get_browser_tab", None)).error

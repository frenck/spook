"""Tests for the spook__list_themes tool.

The frontend set up for real, with a theme of the person's own from YAML,
and Spook's themes delivered the way setting Spook up does.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.setup import async_setup_component

from custom_components.spook.themes import async_setup_themes
import pytest
from tests.tool_helpers import (
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_NAME = "spook__list_themes"


async def _async_setup_frontend(hass: HomeAssistant, tmp_path: Path) -> None:
    """Set up the frontend with two themes of the person's own.

    One is called like one of Spook's, and stays theirs. The frontend's
    files are not installed for the tests: an empty checkout stands in.
    """
    (tmp_path / "hass_frontend").mkdir(exist_ok=True)
    assert await async_setup_component(
        hass,
        "frontend",
        {
            "frontend": {
                "development_repo": str(tmp_path),
                "themes": {
                    "Midnight": {"primary-color": "#000033"},
                    "Dracula 👻": {
                        "modes": {"dark": {"primary-color": "#bd93f9"}},
                    },
                },
            }
        },
    )


@pytest.fixture
async def themes(hass: HomeAssistant, tmp_path: Path) -> None:
    """Set up the frontend, Spook's themes and its tools."""
    await _async_setup_frontend(hass, tmp_path)
    await async_set_up_spook_tools(hass)
    await async_setup_themes(hass)


@pytest.mark.usefixtures("themes")
async def test_lists_the_themes_and_the_defaults(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test every theme is listed with its modes, and which are Spook's."""
    await hass.services.async_call(
        "frontend", "set_theme", {"name": "Midnight"}, blocking=True
    )
    await hass.services.async_call(
        "frontend", "set_theme", {"name": "Nord 👻", "mode": "dark"}, blocking=True
    )

    result = await async_call_tool(hass, _NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["default_theme"] == "Midnight"
    assert data["default_theme_is_home_assistants_own"] is False
    assert data["default_dark_theme"] == "Nord 👻"

    rows = {row["name"]: row for row in data["themes"]}
    assert data["count"] == len(rows)
    assert rows["Midnight"] == {"name": "Midnight", "modes": ["light"], "spook": False}
    assert rows["Nord 👻"]["spook"] is True
    assert rows["Nord 👻"]["modes"] == ["light", "dark"]
    assert rows["Cyberpunk 👻"]["modes"] == ["dark"]
    # The person's own theme by the name of one of Spook's won, and is theirs.
    assert rows["Dracula 👻"]["spook"] is False
    assert data["spook_themes"] == len(rows) - 2


@pytest.mark.usefixtures("themes")
async def test_the_frontends_own_look(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a house on Home Assistant's own look says so, without a dark default."""
    result = await async_call_tool(hass, _NAME, hass_admin_user)

    assert result.data["default_theme"] == "default"
    assert result.data["default_theme_is_home_assistants_own"] is True
    assert result.data["default_dark_theme"] is None


async def test_without_spook_themes(
    hass: HomeAssistant, hass_admin_user: MockUser, tmp_path: Path
) -> None:
    """Test themes are listed as nobody's but the person's, before Spook brings its own."""
    await _async_setup_frontend(hass, tmp_path)
    await async_set_up_spook_tools(hass)

    result = await async_call_tool(hass, _NAME, hass_admin_user)

    assert [row["name"] for row in result.data["themes"]] == ["Dracula 👻", "Midnight"]
    assert result.data["spook_themes"] == 0


async def test_only_offered_with_the_frontend(hass: HomeAssistant) -> None:
    """Test there are no themes to list without the frontend."""
    await async_set_up_spook_tools(hass)

    assert _NAME not in offered_tools(hass)

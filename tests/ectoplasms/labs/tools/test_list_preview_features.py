"""Tests for the spook__list_preview_features tool."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.labs import async_update_preview_feature

from tests.tool_helpers import async_call_tool, offered_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_NAME = "spook__list_preview_features"


async def test_lists_what_the_labs_page_shows(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test it lists the preview features of what is set up, and which are on."""
    hass.config.components.add("analytics")
    await async_update_preview_feature(hass, "frontend", "winter_mode", enabled=True)

    result = await async_call_tool(hass, _NAME, hass_admin_user)

    assert not result.error
    features = result.data["preview_features"]
    # Not the kitchen sink's, nor any other of what is not set up.
    assert [feature["preview_feature"] for feature in features] == [
        "analytics.snapshots",
        "frontend.winter_mode",
    ]
    snapshots, winter_mode = features
    assert snapshots["enabled"] is False
    assert snapshots["learn_more_url"].startswith("https://www.home-assistant.io/")
    assert winter_mode["enabled"] is True
    assert winter_mode["integration"] == "frontend"
    assert winter_mode["name"] == "Winter mode"
    assert "snowflakes" in winter_mode["description"]
    # Labs has an empty page to learn more for winter mode: none, then.
    assert "learn_more_url" not in winter_mode


def test_only_offered_with_labs(hass: HomeAssistant) -> None:
    """Test the Labs tools wait for Labs to be set up."""
    assert {_NAME, "spook__set_preview_feature"} <= offered_tools(hass)

    hass.config.components.remove("labs")

    assert not {_NAME, "spook__set_preview_feature"} & offered_tools(hass)

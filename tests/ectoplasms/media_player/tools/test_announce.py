"""Tests for the tool that makes an announcement on media players."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import probatio

from homeassistant.components.media_player import MediaPlayerEntityFeature

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.ectoplasms.media_player.services import announce
from tests.ectoplasms.media_player.services.helpers import (
    Speaker,
    async_setup_media_players,
)
from tests.tool_helpers import (
    SPOOK_CREDIT,
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

TOOL = "spook__announce"
KITCHEN = "media_player.kitchen"
SAY_IT = "media-source://tts/tts.home_assistant_cloud?message=Dinner+is+ready"


async def _async_set_up(hass: HomeAssistant) -> Speaker:
    """Set up a kitchen speaker at 30 percent, the action and the tools."""
    kitchen = Speaker("kitchen", 0.3)
    await async_setup_media_players(hass, kitchen)
    assert announce.SpookService(hass).async_register()
    await async_set_up_spook_tools(hass)
    return kitchen


async def test_the_tool_is_offered_with_media_players(hass: HomeAssistant) -> None:
    """Test the tool comes with media players, and its schema reads plainly."""
    await _async_set_up(hass)

    assert TOOL in offered_tools(hass)

    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == TOOL
    )
    schema = probatio.to_openapi(tool.parameters)
    assert "allOf" not in str(schema)
    assert "format" not in str(schema)


async def test_the_tool_answers_while_it_plays(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the tool answers before the end, and the volume goes back after it."""
    kitchen = await _async_set_up(hass)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_ids=[KITCHEN],
        media_content_id=SAY_IT,
        media_content_type="provider",
        volume=0.4,
    )

    assert not result.error
    assert result.data["sent"] == [KITCHEN]
    assert kitchen.told == [("volume", 0.4), ("play", "provider", SAY_IT, None)]
    state = hass.states.get(KITCHEN)
    assert state is not None
    assert state.context.user_id == hass_admin_user.id

    kitchen.finish()
    for _ in range(10):
        await asyncio.sleep(0)
        await hass.async_block_till_done()

    assert kitchen.told[-1] == ("volume", 0.3)


async def test_the_tool_answers_what_was_done_when_it_is_done_at_once(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a player that ducks is done at once, and the answer says what was done."""
    kitchen = await _async_set_up(hass)
    kitchen._attr_supported_features |= MediaPlayerEntityFeature.MEDIA_ANNOUNCE  # noqa: SLF001  # pylint: disable=protected-access
    kitchen.async_write_ha_state()

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_ids=[KITCHEN], media_content_id=SAY_IT
    )

    assert not result.error
    assert result.data == {
        "players": {
            KITCHEN: {
                "announce": True,
                "volume": None,
                "finished": None,
                "volume_restored": None,
            }
        },
        "credit": SPOOK_CREDIT,
    }


async def test_what_the_action_refuses_comes_back_as_an_error(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a refusal of the action is an answer the model can read."""
    kitchen = await _async_set_up(hass)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_ids=[KITCHEN],
        media_content_id=SAY_IT,
        volume=1.5,
    )

    assert result.error
    assert "could not be made" in result.data["error"]
    assert kitchen.told == []


async def test_no_user_no_announcement(hass: HomeAssistant) -> None:
    """Test a request without a user plays nothing."""
    kitchen = await _async_set_up(hass)

    result = await async_call_tool(
        hass, TOOL, None, entity_ids=[KITCHEN], media_content_id=SAY_IT
    )

    assert result.error
    assert kitchen.told == []

"""Why an automation did not run, asked by the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, WHY_NOT, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_why_not(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Answer with facts about one automation, and what it could not read."""
    assert await async_setup_component(hass, "trace", {})
    async_mock_service(hass, "light", "turn_on")
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    result = (await ask(client, WHY_NOT))["result"]
    assert result["item_id"] == "hall"
    assert result["runs"] is None
    assert result["limits"] == ["no_recorder"]
    (finding,) = result["findings"]
    assert finding["finding"] == "no_runs_seen"
    (trigger,) = finding["triggers"]
    assert trigger["path"] == "trigger/0"

    hass.states.async_set("light.hall", "on")
    await hass.async_block_till_done()
    result = (await ask(client, WHY_NOT))["result"]
    (finding,) = result["findings"]
    assert finding["finding"] == "ran"
    assert finding["run_id"]


@pytest.mark.parametrize(
    "asked",
    [
        {"entity_id": "script.hall"},
        {"hours": 0},
        {"hours": 1_000_000},
        {"at": "yesterday"},
        {"hours": 24, "at": "2026-01-01T12:00:00"},
    ],
)
async def test_what_cannot_be_asked(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, asked: dict[str, Any]
) -> None:
    """Refuse anything but one automation, in one window."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    answer = await ask(client, {**WHY_NOT, **asked})

    assert answer["error"]["code"] == "invalid_format"

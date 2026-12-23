"""Why an entity is what it is, asked by the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import async_mock_service

from homeassistant.setup import async_setup_component

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, WHY, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_why(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Answer with facts, and say what could not be read."""
    assert await async_setup_component(hass, "trace", {})
    async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("light.hall", "on", {"friendly_name": "Hall"})
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    result = (await ask(client, WHY))["result"]

    (change,) = result["chain"]
    assert change["entity_id"] == "light.hall"
    assert change["to"] == "on"
    assert result["end"]["kind"] == "device"
    assert result["entities"] == {"light.hall": {"name": "Hall", "state": "on"}}
    assert result["limits"] == ["no_recorder"]


async def test_why_at_a_moment(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Take a moment with and without an offset, and nothing else."""
    hass.states.async_set("switch.fan", "on")
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    for when in ("2026-01-01T12:00:00", "2026-01-01T12:00:00+01:00"):
        result = (await ask(client, {**WHY, "entity_id": "switch.fan", "when": when}))[
            "result"
        ]
        assert result["problem"] == "only_the_last_change"

    for when in ("yesterday", 12, None):
        answer = await ask(client, {**WHY, "entity_id": "switch.fan", "when": when})
        assert answer["error"]["code"] == "invalid_format"

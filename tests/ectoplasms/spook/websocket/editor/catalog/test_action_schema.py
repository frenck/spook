"""Action input schemas."""

from __future__ import annotations

from typing import TYPE_CHECKING

import probatio
import pytest

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ACTION_SCHEMA, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_action_schema(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Follow action registration and removal without calling the action."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    assert (await ask(client, ACTION_SCHEMA))["result"] == {"schema": None}
    hass.services.async_register(
        "test",
        "hall",
        lambda _call: pytest.fail("Action called"),
        schema=probatio.Schema(
            {probatio.Required("mode"): probatio.In(["day", "night"])}
        ),
    )
    assert (await ask(client, ACTION_SCHEMA))["result"] == {
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["mode"],
            "properties": {"mode": {"enum": ["day", "night"]}},
        }
    }
    hass.services.async_remove("test", "hall")
    assert (await ask(client, ACTION_SCHEMA))["result"] == {"schema": None}
    invalid = await ask(client, {**ACTION_SCHEMA, "action": "test.hall.other"})
    assert not invalid["success"]

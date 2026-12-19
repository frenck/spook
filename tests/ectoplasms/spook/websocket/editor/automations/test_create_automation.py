"""Creating and duplicating managed documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    CREATE_AUTOMATION,
    CREATE_SCRIPT,
    OPEN_AUTOMATION,
    OPEN_SCRIPT,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.mark.parametrize(
    ("command", "opener", "entity_id"),
    [
        (CREATE_AUTOMATION, OPEN_AUTOMATION, "automation.my_copy"),
        (CREATE_SCRIPT, OPEN_SCRIPT, "script.my_copy"),
    ],
)
async def test_create(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    command: dict[str, Any],
    opener: dict[str, Any],
    entity_id: str,
) -> None:
    """A new item opens with the returned identity and revision."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    created = (await ask(client, command))["result"]
    assert created["loaded"]
    assert created["entity_id"] == entity_id
    opened = (await ask(client, {**opener, "entity_id": entity_id}))["result"]
    assert opened["key"] == created["key"]
    assert opened["revision"] == created["revision"]
    assert opened["config"] == command["config"]


async def test_duplicate_automation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Copy the draft with a fresh ID without activating a second trigger."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    source = (await ask(client, OPEN_AUTOMATION))["result"]
    draft = {**source["config"], "alias": "Hallway copy"}
    assert (await ask(client, {**CREATE_AUTOMATION, "config": draft}))["error"][
        "code"
    ] == "invalid_config"
    draft["initial_state"] = False
    result = (await ask(client, {**CREATE_AUTOMATION, "config": draft}))["result"]
    assert result["key"] != source["key"]
    assert hass.states.is_state(result["entity_id"], "off")
    assert (await ask(client, OPEN_AUTOMATION))["result"] == source

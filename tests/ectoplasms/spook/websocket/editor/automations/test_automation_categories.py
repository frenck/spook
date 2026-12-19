"""Category assignments for the automation explorer."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import category_registry as cr, entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import (
    AUTOMATION_CATEGORIES,
    CHECK,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def test_automation_categories(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only return assignments for automations in the automation scope."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    categories = cr.async_get(hass)
    lights = categories.async_create(scope="automation", name="Lighting")
    other = categories.async_create(scope="script", name="Other")
    entities = er.async_get(hass)
    script = entities.async_get_or_create("script", "spook", "other")
    entities.async_update_entity(
        script.entity_id, categories={"automation": lights.category_id}
    )
    assert (await ask(client, AUTOMATION_CATEGORIES))["result"] == []

    entities.async_update_entity(
        "automation.hallway",
        categories={"automation": other.category_id, "script": lights.category_id},
    )
    assert (await ask(client, AUTOMATION_CATEGORIES))["result"] == []

    entities.async_update_entity(
        "automation.hallway",
        categories={"automation": lights.category_id, "script": other.category_id},
    )
    assert (await ask(client, AUTOMATION_CATEGORIES))["result"] == [
        {
            "entity_id": "automation.hallway",
            "category_id": lights.category_id,
            "name": "Lighting",
        }
    ]

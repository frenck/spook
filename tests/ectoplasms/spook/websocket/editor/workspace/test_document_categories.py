"""Category assignments for documents in the Explorer."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import category_registry as cr, entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import DOCUMENT_CATEGORIES, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def test_document_categories(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Each document uses only its own scope, even when category names match."""
    categories = cr.async_get(hass)
    entities = er.async_get(hass)
    scene = entities.async_get_or_create("scene", "spook", "hall")

    def assign(domain: str, entity_id: str) -> dict[str, str]:
        category = categories.async_create(scope=domain, name="Lighting")
        entities.async_update_entity(
            entity_id, categories={domain: category.category_id}
        )
        return {
            "entity_id": entity_id,
            "category_id": category.category_id,
            "name": "Lighting",
        }

    automation = assign("automation", "automation.hallway")
    script = assign("script", "script.hall")
    assign("scene", scene.entity_id)
    result = (await ask(client, DOCUMENT_CATEGORIES))["result"]
    assert sorted(result, key=lambda row: row["entity_id"]) == [automation, script]

    entities.async_update_entity(
        "script.hall", categories={"script": automation["category_id"]}
    )
    assert (await ask(client, DOCUMENT_CATEGORIES))["result"] == [automation]

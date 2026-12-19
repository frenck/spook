"""Category reassignment through the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import category_registry as cr, entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import (
    CATEGORY_OPTIONS,
    CHANGE_CATEGORY,
    CHECK,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


async def _options(client: MockHAClientWebSocket, entity_id: str) -> dict[str, Any]:
    """Get the identity and current category a change must match."""
    result = await ask(client, {**CATEGORY_OPTIONS, "entity_id": entity_id})
    assert result["success"], result
    return result["result"]


def _change(options: dict[str, Any], category: dict[str, str] | None) -> dict[str, Any]:
    return {
        **CHANGE_CATEGORY,
        **{key: value for key, value in options.items() if key != "categories"},
        "category": category,
    }


@pytest.mark.parametrize("entity_id", ["automation.hallway", "script.hall"])
async def test_change_category(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entity_id: str
) -> None:
    """Assign, move and clear a document without touching other scopes or YAML."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = cr.async_get(hass)
    domain = entity_id.split(".", maxsplit=1)[0]
    entities = er.async_get(hass)
    unrelated = registry.async_create(scope="scene", name="Scene")
    other = {"scene": unrelated.category_id}
    entities.async_update_entity(entity_id, categories=other)
    assert (await _options(client, entity_id))["categories"] == []
    for name in ("Kitchen", "Hall"):
        registry.async_create(scope=domain, name=name)
    options = await _options(client, entity_id)
    assert options["current"] is None
    assert [row["name"] for row in options["categories"]] == ["Kitchen", "Hall"]
    for target in (*options["categories"], None):
        result = await ask(client, _change(options, target))
        assert result["result"] == {"entity_id": entity_id, "category": target}
        updated = await _options(client, entity_id)
        assert updated == {**options, "current": target}
        expected = {**other, domain: target["id"]} if target else other
        assert entities.async_get(entity_id).categories == expected
        options = updated


async def test_category_conflicts(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Never overwrite a changed assignment or accept a stale or foreign category."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    entity_id = "automation.hallway"
    registry = cr.async_get(hass)
    first = registry.async_create(scope="automation", name="Hall")
    other = registry.async_create(scope="script", name="Hall")
    options = await _options(client, entity_id)
    change = _change(options, options["categories"][0])
    for field in ("registry_id", "revision", "key"):
        result = await ask(client, {**change, field: "stale"})
        assert result["error"]["code"] == "conflict"
    foreign = {"id": other.category_id, "name": "Hall"}
    assert (await ask(client, _change(options, foreign)))["error"]["code"] == "conflict"
    assert (await _options(client, entity_id))["current"] is None
    assert (await ask(client, change))["success"]
    assert (await ask(client, _change(options, None)))["error"]["code"] == "conflict"
    registry.async_update(
        scope="automation", category_id=first.category_id, name="Renamed"
    )
    assert (
        await ask(client, _change({**options, "current": change["category"]}, None))
    )["error"]["code"] == "conflict"
    assert (await _options(client, entity_id))["current"]["name"] == "Renamed"


@pytest.mark.parametrize(
    "entity_id", ["script.handmade", "scene.hall", "automation.missing"]
)
async def test_unmanaged_documents(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, entity_id: str
) -> None:
    """The picker and write both enforce managed ownership."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    for command in (CATEGORY_OPTIONS, CHANGE_CATEGORY):
        result = await ask(client, {**command, "entity_id": entity_id})
        assert result["error"]["code"] == "not_editable"

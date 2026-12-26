"""Category reassignment through the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import category_registry as cr, entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import (
    CATEGORY_OPTIONS,
    CHANGE_CATEGORY,
    ask,
    refusal,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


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
    hass: HomeAssistant, client: MockHAClientWebSocket, entity_id: str
) -> None:
    """Assign, move and clear a document without touching other scopes or YAML."""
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
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Never overwrite a changed assignment or accept a stale or foreign category."""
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
    assert await refusal(client, _change(options, foreign)) == "conflict"
    assert (await _options(client, entity_id))["current"] is None
    assert (await ask(client, change))["success"]
    assert await refusal(client, _change(options, None)) == "conflict"
    registry.async_update(
        scope="automation", category_id=first.category_id, name="Renamed"
    )
    assert (
        await refusal(client, _change({**options, "current": change["category"]}, None))
        == "conflict"
    )
    assert (await _options(client, entity_id))["current"]["name"] == "Renamed"

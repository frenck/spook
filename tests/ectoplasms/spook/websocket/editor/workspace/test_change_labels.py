"""Label assignment through the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import entity_registry as er, label_registry as lr

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHANGE_LABELS,
    LABEL_OPTIONS,
    ask,
    refusal,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def _options(client: MockHAClientWebSocket, entity_id: str) -> dict[str, Any]:
    """Get the document identity and labels before editing."""
    result = await ask(client, {**LABEL_OPTIONS, "entity_id": entity_id})
    assert result["success"], result
    return result["result"]


@pytest.mark.parametrize("entity_id", ["automation.hallway", "script.hall"])
async def test_change_labels(
    hass: HomeAssistant, client: MockHAClientWebSocket, entity_id: str
) -> None:
    """Assign, remove and clear labels without changing the document."""
    existing = (await _options(client, entity_id))["labels"]
    registry = lr.async_get(hass)
    for name in ("Kitchen", "Hall"):
        registry.async_create(name)
    options = await _options(client, entity_id)
    assert options["current"] == []
    choices = [
        {"id": "hall", "name": "Hall"},
        {"id": "kitchen", "name": "Kitchen"},
    ]
    assert options["labels"] == sorted(existing + choices, key=lambda row: row["id"])
    entities = er.async_get(hass)
    for selected in (choices, choices[1:], []):
        change = {**CHANGE_LABELS, **options, "labels": selected}
        change["current"] = list(reversed(options["current"]))
        result = await ask(client, change)
        assert result["result"] == {"entity_id": entity_id, "labels": selected}
        assert entities.async_get(entity_id).labels == {row["id"] for row in selected}
        updated = await _options(client, entity_id)
        assert updated == {**options, "current": selected}
        options = updated


async def test_label_conflicts(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Reject duplicate, renamed and deleted choices and stale assignments."""
    entity_id = "script.hall"
    registry = lr.async_get(hass)
    label = registry.async_create("Kitchen")
    options = await _options(client, entity_id)
    selected = [{"id": label.label_id, "name": label.name}]
    change = {**CHANGE_LABELS, **options, "labels": selected}
    duplicate = {**change, "labels": selected * 2}
    assert await refusal(client, duplicate) == "conflict"
    assert (await ask(client, change))["success"]
    assert await refusal(client, change) == "conflict"
    clear = {**CHANGE_LABELS, **await _options(client, entity_id), "labels": []}
    registry.async_update(label.label_id, name="Renamed")
    assert await refusal(client, clear) == "conflict"
    assert (await _options(client, entity_id))["current"][0]["name"] == "Renamed"
    clear = {**CHANGE_LABELS, **await _options(client, entity_id), "labels": []}
    assert (await ask(client, clear))["success"]
    assert await refusal(client, change) == "conflict"
    change = {**change, "labels": [{"id": label.label_id, "name": "Renamed"}]}
    registry.async_delete(label.label_id)
    assert await refusal(client, change) == "conflict"
    assert (await _options(client, entity_id))["current"] == []


async def test_stale_document(
    hass: HomeAssistant, client: MockHAClientWebSocket, tmp_path: Path
) -> None:
    """Bind the write to the registry entry and the exact document on disk."""
    entity_id = "automation.hallway"
    lr.async_get(hass).async_create("Kitchen")
    change = {**CHANGE_LABELS, **await _options(client, entity_id)}
    for field in ("registry_id", "revision", "key"):
        result = await ask(client, {**change, field: "stale"})
        assert result["error"]["code"] == "conflict"
    path = tmp_path / "automations.yaml"
    path.write_text(path.read_text().replace("Hallway", "Changed"))
    assert await refusal(client, change) == "conflict"
    assert not er.async_get(hass).async_get(entity_id).labels

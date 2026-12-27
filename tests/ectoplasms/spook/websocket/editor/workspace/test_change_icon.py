"""Registry icon overrides through the editor."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.helpers import entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHANGE_ICON,
    ICON_OPTIONS,
    ask,
    refusal,
)

if TYPE_CHECKING:
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.core import HomeAssistant


async def _options(client: MockHAClientWebSocket, entity_id: str) -> dict[str, Any]:
    """Get the document and registry identity alongside its current override."""
    result = await ask(client, {**ICON_OPTIONS, "entity_id": entity_id})
    assert result["success"], result
    return result["result"]


@pytest.mark.parametrize("entity_id", ["automation.hallway", "script.hall"])
async def test_change_icon(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    entity_id: str,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Changing and clearing the override affects storage and the running entity."""
    options = await _options(client, entity_id)
    assert options["current"] is None
    original = hass.states.get(entity_id).attributes.get("icon")
    for icon in ("mdi:lamp", "spook:ghost", None):
        result = await ask(client, {**CHANGE_ICON, **options, "icon": icon})
        assert result["result"] == {"entity_id": entity_id, "icon": icon}
        freezer.tick(timedelta(minutes=4))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
        assert hass.states.get(entity_id).attributes.get("icon") == (icon or original)
        entries = hass_storage[er.STORAGE_KEY]["data"]["entities"]
        stored = next(row for row in entries if row["entity_id"] == entity_id)
        assert stored["icon"] == icon
        options = {**options, "current": icon}
        assert await _options(client, entity_id) == options


async def test_stale_icon(
    hass: HomeAssistant, client: MockHAClientWebSocket, tmp_path: Path
) -> None:
    """Refuse stale registry entries, document identities, overrides and revisions."""
    entity_id = "automation.hallway"
    change = {**CHANGE_ICON, **await _options(client, entity_id)}
    for field in ("registry_id", "revision", "key"):
        result = await ask(client, {**change, field: "stale"})
        assert result["error"]["code"] == "conflict"
    registry = er.async_get(hass)
    registry.async_update_entity(entity_id, icon="mdi:door")
    assert await refusal(client, change) == "conflict"
    change["current"] = "mdi:door"
    path = tmp_path / "automations.yaml"
    path.write_text(path.read_text().replace("Hallway", "Changed"))
    assert await refusal(client, change) == "conflict"
    assert registry.async_get(entity_id).icon == "mdi:door"


async def test_invalid_icon(client: MockHAClientWebSocket) -> None:
    """Only a literal icon identifier or null may replace the override."""
    options = await _options(client, "script.hall")
    for icon in ("", "lamp", "mdi:", "mdi: lamp", "mdi:lamp\n", {"mdi": "lamp"}):
        result = await ask(client, {**CHANGE_ICON, **options, "icon": icon})
        assert not result["success"]
    assert await _options(client, "script.hall") == options

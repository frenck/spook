"""Tests for spook/inventory/list: the rows of the export in Spook's panel."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.house.inventory import async_get_inventory
from custom_components.spook.base.websocket import async_setup_websocket_commands

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        area_registry as ar,
        device_registry as dr,
        entity_registry as er,
    )

COMMAND = "spook/inventory/list"


@pytest.fixture(autouse=True)
async def commands(hass: HomeAssistant) -> None:
    """Answer Spook's websocket commands, the way a loaded Spook does."""
    assert await async_setup_component(hass, "websocket_api", {})
    await async_setup_websocket_commands(hass)


async def test_it_answers_with_the_rows_the_action_responds_with(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """One builder for both, so the file and the action never disagree."""
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    attic = area_registry.async_create("Attic")
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("zha", "smoke")}, name="Smoke"
    )
    device_registry.async_update_device(device.id, area_id=attic.id)
    entity_registry.async_get_or_create(
        "sensor", "zha", "smoke_battery", config_entry=entry, device_id=device.id
    )
    hass.states.async_set("sensor.zha_smoke_battery", "87")

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"]
    assert response["result"] == async_get_inventory(hass)
    assert response["result"]["entities"][0]["area"] == "Attic"


async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """The panel is for administrators, and so is what it asks."""
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == "unauthorized"

"""Home Assistant target registry."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, TARGET_REGISTRY, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


async def test_target_registry(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """Expose names and links, including disabled and hidden entities, without private fields."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    floor = fr.async_get(hass).async_create(
        "Ground", level=0, icon="mdi:home-floor-0", aliases={"Downstairs"}
    )
    label = lr.async_get(hass).async_create("Reading", description="private")
    area = ar.async_get(hass).async_create(
        "Library",
        icon="mdi:bookshelf",
        aliases={"Study"},
        floor_id=floor.floor_id,
        labels={label.label_id},
    )
    devices = dr.async_get(hass)
    device = devices.async_get_or_create(
        config_entry_id=editor_home.entry_id,
        identifiers={("spook", "private")},
        name="Lamp",
        manufacturer="Example",
        model="Desk lamp",
        model_id="L-01",
        serial_number="private",
    )
    devices.async_update_device(
        device.id, name_by_user="Desk light", area_id=area.id, labels={label.label_id}
    )
    entities = er.async_get(hass)
    entity = entities.async_get_or_create(
        "light",
        "spook",
        "private",
        device_id=device.id,
        config_entry=editor_home,
        original_name="Bulb",
        suggested_object_id="desk",
    )
    entities.async_update_entity(
        entity.entity_id,
        aliases=["Book light"],
        labels={label.label_id},
        disabled_by=er.RegistryEntryDisabler.USER,
        hidden_by=er.RegistryEntryHider.USER,
        entity_category=EntityCategory.DIAGNOSTIC,
    )

    result = (await ask(client, TARGET_REGISTRY))["result"]
    assert "private" not in str(result)
    assert editor_home.entry_id not in str(result)
    assert {
        "id": floor.floor_id,
        "icon": "mdi:home-floor-0",
        "level": 0,
        "name": "Ground",
        "aliases": ["Downstairs"],
    } in result["floors"]
    assert {"id": label.label_id, "name": "Reading"} in result["labels"]
    assert {
        "id": area.id,
        "icon": "mdi:bookshelf",
        "name": "Library",
        "aliases": ["Study"],
        "floor_id": floor.floor_id,
        "labels": [label.label_id],
    } in result["areas"]
    assert {
        "id": device.id,
        "name": "Desk light",
        "manufacturer": "Example",
        "model": "Desk lamp",
        "model_id": "L-01",
        "integrations": ["spook"],
        "area_id": area.id,
        "labels": [label.label_id],
    } in result["devices"]
    assert {
        "id": entity.entity_id,
        "name": "Desk light Bulb",
        "integrations": ["spook"],
        "device_id": device.id,
        "aliases": ["Book light"],
        "labels": [label.label_id],
        "disabled": True,
        "hidden": True,
        "category": "diagnostic",
    } in result["entities"]
    entities.async_update_entity(
        entity.entity_id,
        area_id=area.id,
        disabled_by=None,
        hidden_by=None,
        entity_category=None,
    )
    refreshed = (await ask(client, TARGET_REGISTRY))["result"]["entities"]
    updated = next(item for item in refreshed if item["id"] == entity.entity_id)
    assert updated["area_id"] == area.id
    assert "disabled" not in updated
    assert "hidden" not in updated
    assert "category" not in updated


async def test_device_filters_are_optional(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """Omit missing model information and do not infer it from a parent."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = dr.async_get(hass)
    parent = registry.async_get_or_create(
        config_entry_id=editor_home.entry_id,
        identifiers={("spook", "private-parent")},
        name="Switch",
        manufacturer="Example",
    )
    child = registry.async_get_or_create_child(
        config_entry_id=editor_home.entry_id,
        identifiers={("spook", "private-child")},
        parent_device_id=parent.id,
        name="Channel",
    )
    devices = (await ask(client, TARGET_REGISTRY))["result"]["devices"]
    assert {
        "id": parent.id,
        "name": "Switch",
        "integrations": ["spook"],
        "manufacturer": "Example",
    } in devices
    assert {
        "id": child.id,
        "name": "Channel",
        "integrations": ["spook"],
        "parent_id": parent.id,
    } in devices
    registry.async_update_device(parent.id, disabled_by=dr.DeviceEntryDisabler.USER)
    refreshed = (await ask(client, TARGET_REGISTRY))["result"]["devices"]
    assert next(item for item in refreshed if item["id"] == parent.id)["disabled"]


async def test_entity_renames(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """Expose just confirmed IDs, following a rename chain without guessing."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = er.async_get(hass)
    light = registry.async_get_or_create(
        "light",
        "spook",
        "private",
        config_entry=editor_home,
        suggested_object_id="desk",
    )
    assert "entity_renames" not in (await ask(client, TARGET_REGISTRY))["result"]
    registry.async_update_entity(light.entity_id, new_entity_id="light.reading")
    await hass.async_block_till_done()
    registry.async_update_entity("light.reading", new_entity_id="light.library")
    await hass.async_block_till_done()
    assert (await ask(client, TARGET_REGISTRY))["result"]["entity_renames"] == {
        "light.desk": "light.library",
        "light.reading": "light.library",
    }

    hass.states.async_set("light.desk", "off")
    assert (await ask(client, TARGET_REGISTRY))["result"]["entity_renames"] == {
        "light.reading": "light.library",
    }
    registry.async_remove("light.library")
    registry.async_get_or_create(
        "light",
        "spook",
        "stranger",
        config_entry=editor_home,
        suggested_object_id="library",
    )
    assert "entity_renames" not in (await ask(client, TARGET_REGISTRY))["result"]

"""Home Assistant target registry."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from custom_components.spook.ectoplasms.spook.websocket.editor.catalog import (
    target_registry,
)
from tests.ectoplasms.spook.websocket.editor.requests import TARGET_REGISTRY, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


async def test_target_registry(
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """Expose names and links, including disabled and hidden entities, without private fields."""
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
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """Omit missing model information and do not infer it from a parent."""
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
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """Expose just confirmed IDs, following a rename chain without guessing."""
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


async def test_aliases_are_those_of_home_assistant(
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """Work out a name once, and say what Home Assistant says of the aliases."""
    registry = er.async_get(hass)
    aliases = ([], [er.COMPUTED_NAME], ["Book", er.COMPUTED_NAME, " Lamp ", "Desk"])
    entries = {}
    for name in ("Desk", " Desk "):
        for number, given in enumerate(aliases):
            entry = registry.async_get_or_create(
                "light", "spook", f"{name}{number}", config_entry=editor_home
            )
            entry = registry.async_update_entity(
                entry.entity_id, name=name, aliases=list(given)
            )
            entries[entry.entity_id] = entry

    with patch.object(
        er, "async_get_full_entity_name", wraps=er.async_get_full_entity_name
    ) as full_name:
        result = (await ask(client, TARGET_REGISTRY))["result"]
        assert full_name.call_count == len(registry.entities)

    described_entities = {entity["id"]: entity for entity in result["entities"]}
    for entity_id, entry in entries.items():
        described = described_entities[entity_id]
        name = er.async_get_full_entity_name(hass, entry)
        assert described.get("name", "") == name
        assert described.get("aliases", []) == [
            alias for alias in er.async_get_entity_aliases(hass, entry) if alias != name
        ]


async def test_home_assistant_goes_on_in_between(
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """A large home is described in parts, also when it changes halfway."""
    registry = er.async_get(hass)
    entries = [
        registry.async_get_or_create(
            "light", "spook", f"lamp-{number}", config_entry=editor_home
        )
        for number in range(12)
    ]
    full_name = er.async_get_full_entity_name
    parts = len(registry.entities) // 5 + 1
    order: list[str] = []

    def change() -> None:
        order.append("Home Assistant")
        if order.count("Home Assistant") == 1:
            registry.async_remove(entries[-2].entity_id)

    def described(*args: Any) -> str:
        if not order or order[-1] != "entities":
            order.append("entities")
            hass.loop.call_soon(change)
        return full_name(*args)

    with (
        patch.object(target_registry, "_PER_TURN", 5),
        patch.object(er, "async_get_full_entity_name", described),
    ):
        answer = await ask(client, TARGET_REGISTRY)
    assert answer["success"]
    assert order == ["entities", "Home Assistant"] * parts

    # The next answer is about the home as it is now.
    result = (await ask(client, TARGET_REGISTRY))["result"]
    assert {entity["id"] for entity in result["entities"]} == {
        entry.entity_id for entry in registry.entities.values()
    }


async def test_a_device_goes_halfway(
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """It is in the answer still, and gone from the next."""
    registry = dr.async_get(hass)
    devices = [
        registry.async_get_or_create(
            config_entry_id=editor_home.entry_id, identifiers={("spook", str(number))}
        ).id
        for number in range(4)
    ]
    described: list[str] = []

    def filters(device: dr.DeviceEntry) -> dict[str, str | None]:
        """Remove the last one while the first is described."""
        if described:
            assert registry.async_get(devices[-1]) is None
        else:
            hass.loop.call_soon(registry.async_remove_device, devices[-1])
        described.append(device.id)
        return {}

    with (
        patch.object(target_registry, "_PER_TURN", 2),
        patch.object(target_registry, "_device_filters", filters),
    ):
        result = (await ask(client, TARGET_REGISTRY))["result"]
    assert [device["id"] for device in result["devices"]] == described == devices

    result = (await ask(client, TARGET_REGISTRY))["result"]
    assert [device["id"] for device in result["devices"]] == devices[:-1]

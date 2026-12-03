"""Tests for the homeassistant.list_devices_and_entities action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.homeassistant.services import (
    list_devices_and_entities,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar, floor_registry as fr

pytestmark = pytest.mark.usefixtures("spook_translations", "listing")


@pytest.fixture
async def listing(hass: HomeAssistant) -> None:
    """Register the action, the way Spook does once Home Assistant is up."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert list_devices_and_entities.SpookService(hass).async_register()


@pytest.fixture
def zha(hass: HomeAssistant) -> MockConfigEntry:
    """Return an integration entry for the devices and entities to come from."""
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    return entry


async def async_list(
    hass: HomeAssistant, user: MockUser | None = None
) -> dict[str, list[dict[str, Any]]]:
    """Call the action, as this user when given, and return its response."""
    response = await hass.services.async_call(
        "homeassistant",
        "list_devices_and_entities",
        {},
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    assert list(response) == ["devices", "entities"]
    return response  # type: ignore[return-value]


def by_id(rows: list[dict[str, Any]], key: str) -> dict[str, dict[str, Any]]:
    """Return the rows by their ID."""
    return {row[key]: row for row in rows}


def add_entity(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    entity_id: str,
    *,
    entry: MockConfigEntry,
    device_id: str | None = None,
    area_id: str | None = None,
    state: str | None = "on",
    **registry_fields: Any,
) -> None:
    """Add an entity to the registry, with a state unless told otherwise."""
    domain, object_id = entity_id.split(".")
    entity_registry = er.async_get(hass)
    registry_entry = entity_registry.async_get_or_create(
        domain,
        entry.domain,
        object_id,
        config_entry=entry,
        device_id=device_id,
        # Home Assistant only lets an entity with a name of its own have
        # another area than its device.
        original_name=object_id.replace("_", " ").capitalize(),
        suggested_object_id=object_id,
        **registry_fields,
    )
    assert registry_entry.entity_id == entity_id
    if area_id is not None:
        entity_registry.async_update_entity(entity_id, area_id=area_id)

    if state is not None:
        hass.states.async_set(
            entity_id,
            state,
            {"friendly_name": object_id.replace("_", " ").capitalize()},
        )


async def test_the_rows_hold_what_people_look_for(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """A device and its entity, with every field filled in, by ID and by name."""
    label_registry = lr.async_get(hass)
    upstairs = floor_registry.async_create("Upstairs")
    attic = area_registry.async_create("Attic", floor_id=upstairs.floor_id)
    battery = label_registry.async_create("Battery")
    safety = label_registry.async_create("Safety")
    device = device_registry.async_get_or_create(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "smoke")},
        name="Smoke detector",
        manufacturer="Heiman",
        model="HS1SA",
        sw_version="1.2.3",
    )
    device_registry.async_update_device(
        device.id, area_id=attic.id, labels={safety.label_id}
    )
    add_entity(hass, "sensor.smoke_battery", entry=zha, device_id=device.id, state="87")
    er.async_get(hass).async_update_entity(
        "sensor.smoke_battery", labels={safety.label_id, battery.label_id}
    )

    response = await async_list(hass)

    assert response["devices"] == [
        {
            "device_id": device.id,
            "name": "Smoke detector",
            "manufacturer": "Heiman",
            "model": "HS1SA",
            "sw_version": "1.2.3",
            "integration": "zha",
            "area_id": attic.id,
            "area": "Attic",
            "floor_id": upstairs.floor_id,
            "floor": "Upstairs",
            "labels": ["Safety"],
            "disabled_by": None,
            "entity_count": 1,
        }
    ]
    assert response["entities"] == [
        {
            "entity_id": "sensor.smoke_battery",
            "name": "Smoke battery",
            "domain": "sensor",
            "integration": "zha",
            "device_id": device.id,
            "device": "Smoke detector",
            "area_id": attic.id,
            "area": "Attic",
            "floor_id": upstairs.floor_id,
            "floor": "Upstairs",
            "labels": ["Battery", "Safety"],
            "disabled_by": None,
            "hidden_by": None,
            "state": "87",
        }
    ]


async def test_an_entity_without_an_area_is_where_its_device_is(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """Its own area wins over its device's; without one, it takes the device's."""
    attic = area_registry.async_create("Attic")
    bedroom = area_registry.async_create("Bedroom")
    device = device_registry.async_get_or_create(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "smoke")},
        name="Smoke detector",
    )
    device_registry.async_update_device(device.id, area_id=attic.id)
    add_entity(hass, "sensor.smoke_battery", entry=zha, device_id=device.id)
    add_entity(
        hass,
        "binary_sensor.smoke",
        entry=zha,
        device_id=device.id,
        area_id=bedroom.id,
    )

    entities = by_id((await async_list(hass))["entities"], "entity_id")

    assert entities["sensor.smoke_battery"]["area"] == "Attic"
    assert entities["binary_sensor.smoke"]["area"] == "Bedroom"


async def test_a_part_of_a_device_is_where_that_device_is(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A child device without an area is in its parent's, and so are its entities.

    It has no make or model of its own: those stay empty, without asking
    the child for them, which Home Assistant warns about.
    """
    kitchen = area_registry.async_create("Kitchen")
    fridge = device_registry.async_get_or_create(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "fridge")},
        name="Fridge",
        manufacturer="Haunted Appliances",
    )
    device_registry.async_update_device(fridge.id, area_id=kitchen.id)
    door = device_registry.async_get_or_create_child(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "fridge_door")},
        name="Fridge door",
        parent_device_id=fridge.id,
    )
    add_entity(hass, "binary_sensor.fridge_door", entry=zha, device_id=door.id)

    response = await async_list(hass)
    devices = by_id(response["devices"], "device_id")
    entities = by_id(response["entities"], "entity_id")

    assert devices[door.id]["area"] == "Kitchen"
    assert devices[door.id]["manufacturer"] is None
    assert devices[door.id]["integration"] == "zha"
    assert devices[door.id]["entity_count"] == 1
    assert devices[fridge.id]["entity_count"] == 0
    assert entities["binary_sensor.fridge_door"]["device"] == "Fridge door"
    assert entities["binary_sensor.fridge_door"]["area"] == "Kitchen"
    assert "ChildDeviceEntry" not in caplog.text


async def test_disabled_and_hidden_say_by_whom(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """Disabled and hidden carry who did it; a disabled entity has no state.

    It still has the name Home Assistant gives it, from the registry, and
    still counts for its
    device: the device has it, switched off or not.
    """
    device = device_registry.async_get_or_create(
        config_entry_id=zha.entry_id, identifiers={("zha", "plug")}, name="Plug"
    )
    device_registry.async_update_device(
        device.id, disabled_by=dr.DeviceEntryDisabler.USER
    )
    add_entity(
        hass,
        "sensor.plug_power",
        entry=zha,
        device_id=device.id,
        state=None,
        disabled_by=er.RegistryEntryDisabler.INTEGRATION,
    )
    add_entity(
        hass,
        "switch.plug",
        entry=zha,
        state="unavailable",
        hidden_by=er.RegistryEntryHider.USER,
    )

    response = await async_list(hass)
    entities = by_id(response["entities"], "entity_id")

    assert entities["sensor.plug_power"]["disabled_by"] == "integration"
    assert entities["sensor.plug_power"]["state"] is None
    assert entities["sensor.plug_power"]["name"] == "Plug Power"
    assert entities["switch.plug"]["hidden_by"] == "user"
    assert entities["switch.plug"]["disabled_by"] is None
    assert entities["switch.plug"]["state"] == "unavailable"
    assert response["devices"][0]["disabled_by"] == "user"
    assert response["devices"][0]["entity_count"] == 1


async def test_an_entity_without_a_registry_entry_is_listed_too(
    hass: HomeAssistant,
) -> None:
    """One made in YAML without a unique ID has a state, and nothing more."""
    hass.states.async_set("sensor.yaml_only", "12", {"friendly_name": "From YAML"})

    entities = by_id((await async_list(hass))["entities"], "entity_id")

    assert entities["sensor.yaml_only"] == {
        "entity_id": "sensor.yaml_only",
        "name": "From YAML",
        "domain": "sensor",
        "integration": None,
        "device_id": None,
        "device": None,
        "area_id": None,
        "area": None,
        "floor_id": None,
        "floor": None,
        "labels": [],
        "disabled_by": None,
        "hidden_by": None,
        "state": "12",
    }


async def test_devices_by_name_entities_by_id(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """The order holds still between two calls, and reads like a list."""
    for name in ("toaster", "Attic fan", "boiler"):
        device_registry.async_get_or_create(
            config_entry_id=zha.entry_id, identifiers={("zha", name)}, name=name
        )
    add_entity(hass, "switch.toaster", entry=zha)
    add_entity(hass, "fan.attic", entry=zha)

    response = await async_list(hass)

    assert [row["name"] for row in response["devices"]] == [
        "Attic fan",
        "boiler",
        "toaster",
    ]
    assert [row["entity_id"] for row in response["entities"]] == [
        "fan.attic",
        "switch.toaster",
    ]


async def test_every_user_may_list(
    hass: HomeAssistant, hass_read_only_user: MockUser, zha: MockConfigEntry
) -> None:
    """Not only administrators: templates show every user the same."""
    add_entity(hass, "switch.toaster", entry=zha)

    response = await async_list(hass, hass_read_only_user)

    assert [row["entity_id"] for row in response["entities"]] == ["switch.toaster"]

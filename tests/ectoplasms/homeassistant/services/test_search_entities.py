"""Tests for the homeassistant.search_entities action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import EntityCategory
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.homeassistant.services import (
    search_entities,
)

from ....device_registry_helpers import OLD_DEVICE_ID, split_device

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        area_registry as ar,
        device_registry as dr,
        floor_registry as fr,
        label_registry as lr,
    )

pytestmark = pytest.mark.usefixtures("spook_translations", "search")


@pytest.fixture
async def search(hass: HomeAssistant) -> None:
    """Register the action, the way Spook does once Home Assistant is up."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert search_entities.SpookService(hass).async_register()


@pytest.fixture
def zha(hass: HomeAssistant) -> MockConfigEntry:
    """Return an integration entry for the devices and entities to come from."""
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    return entry


async def async_search(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> list[str]:
    """Call the action, as this user when given, and return the entities found."""
    response = await hass.services.async_call(
        "homeassistant",
        "search_entities",
        data,
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    assert list(response) == ["entities"]
    return response["entities"]


def add_device(
    device_registry: dr.DeviceRegistry,
    entry: MockConfigEntry,
    name: str,
    *,
    area_id: str | None = None,
    labels: set[str] | None = None,
) -> dr.DeviceEntry:
    """Add a device of the integration, in an area and with labels when given."""
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(entry.domain, name)},
        name=name,
    )
    return device_registry.async_update_device(
        device.id, area_id=area_id, labels=labels or set()
    )


def add_entity(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    entity_id: str,
    *,
    entry: MockConfigEntry | None = None,
    device_id: str | None = None,
    area_id: str | None = None,
    labels: set[str] | None = None,
    device_class: str | None = None,
    **registry_fields: Any,
) -> None:
    """Add an entity to the registry, and give it the state Home Assistant would.

    A disabled entity gets no state, as it has none in Home Assistant.
    """
    domain, object_id = entity_id.split(".")
    entity_registry = er.async_get(hass)
    registry_entry = entity_registry.async_get_or_create(
        domain,
        entry.domain if entry else "demo",
        object_id,
        config_entry=entry,
        device_id=device_id,
        original_device_class=device_class,
        # Home Assistant only lets an entity with a name of its own have
        # another area than its device.
        original_name=object_id.replace("_", " ").capitalize(),
        suggested_object_id=object_id,
        **registry_fields,
    )
    assert registry_entry.entity_id == entity_id
    entity_registry.async_update_entity(
        entity_id, area_id=area_id, labels=labels or set()
    )

    if registry_entry.disabled_by is None:
        hass.states.async_set(
            entity_id,
            "on",
            {"device_class": device_class} if device_class else {},
        )


async def test_area_finds_the_entities_in_it(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """An entity in the area is found, one in another area is not."""
    attic = area_registry.async_create("Attic")
    garage = area_registry.async_create("Garage")
    add_entity(hass, "sensor.attic_battery", area_id=attic.id)
    add_entity(hass, "sensor.garage_battery", area_id=garage.id)

    assert await async_search(hass, area_id=attic.id) == ["sensor.attic_battery"]


async def test_an_entity_without_an_area_is_where_its_device_is(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """Its own area wins over its device's; without one, it takes the device's.

    The way a target does it: an entity moved to another room than its
    device is not in the device's room anymore.
    """
    attic = area_registry.async_create("Attic")
    bedroom = area_registry.async_create("Bedroom")
    smoke_detector = add_device(
        device_registry, zha, "smoke_detector", area_id=attic.id
    )
    add_entity(hass, "sensor.smoke_battery", entry=zha, device_id=smoke_detector.id)
    add_entity(
        hass,
        "binary_sensor.smoke",
        entry=zha,
        device_id=smoke_detector.id,
        area_id=bedroom.id,
    )

    assert await async_search(hass, area_id=attic.id) == ["sensor.smoke_battery"]
    assert await async_search(hass, area_id=bedroom.id) == ["binary_sensor.smoke"]


async def test_floor_finds_the_entities_in_its_areas(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """On a floor is in an area on it, the entity's own area or its device's."""
    ground_floor = floor_registry.async_create("Ground floor")
    upstairs = floor_registry.async_create("Upstairs")
    kitchen = area_registry.async_create("Kitchen", floor_id=ground_floor.floor_id)
    bedroom = area_registry.async_create("Bedroom", floor_id=upstairs.floor_id)
    fridge = add_device(device_registry, zha, "fridge", area_id=kitchen.id)
    add_entity(hass, "light.kitchen", area_id=kitchen.id)
    add_entity(hass, "sensor.fridge_temperature", entry=zha, device_id=fridge.id)
    add_entity(hass, "light.bedroom", area_id=bedroom.id)

    assert await async_search(hass, floor_id=ground_floor.floor_id) == [
        "light.kitchen",
        "sensor.fridge_temperature",
    ]


async def test_label_reaches_what_a_target_with_it_reaches(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    label_registry: lr.LabelRegistry,
    zha: MockConfigEntry,
) -> None:
    """On the entity, on its device, on its area, or on the area of its device.

    A label on a device reaches all of its entities, also one moved to
    another room. A label on an area does not reach an entity of a device in
    it that was moved out, like the area itself does not.
    """
    night = label_registry.async_create("Night")
    hallway = area_registry.async_create("Hallway", labels={night.label_id})
    porch = area_registry.async_create("Porch")
    nightstand = add_device(device_registry, zha, "nightstand", labels={night.label_id})
    hallway_switch = add_device(device_registry, zha, "switch", area_id=hallway.id)

    add_entity(hass, "light.labeled_itself", labels={night.label_id})
    add_entity(
        hass,
        "light.reading_lamp",
        entry=zha,
        device_id=nightstand.id,
        area_id=porch.id,
    )
    add_entity(hass, "light.hallway", area_id=hallway.id)
    add_entity(hass, "light.hallway_switch", entry=zha, device_id=hallway_switch.id)
    add_entity(
        hass,
        "light.moved_to_the_porch",
        entry=zha,
        device_id=hallway_switch.id,
        area_id=porch.id,
    )
    add_entity(hass, "light.porch", area_id=porch.id)

    assert await async_search(hass, label_id=night.label_id) == [
        "light.hallway",
        "light.hallway_switch",
        "light.labeled_itself",
        "light.reading_lamp",
    ]


async def test_device_finds_its_entities(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """Its entities, wherever they are, and those of its child devices."""
    porch = area_registry.async_create("Porch")
    thermostat = add_device(device_registry, zha, "thermostat")
    other = add_device(device_registry, zha, "other")
    zone = device_registry.async_get_or_create_child(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "zone")},
        parent_device_id=thermostat.id,
    )
    add_entity(hass, "climate.thermostat", entry=zha, device_id=thermostat.id)
    add_entity(
        hass,
        "sensor.thermostat_outside",
        entry=zha,
        device_id=thermostat.id,
        area_id=porch.id,
    )
    add_entity(hass, "climate.zone", entry=zha, device_id=zone.id)
    add_entity(hass, "climate.other", entry=zha, device_id=other.id)

    assert await async_search(hass, device_id=thermostat.id) == [
        "climate.thermostat",
        "climate.zone",
        "sensor.thermostat_outside",
    ]


async def test_device_by_the_id_it_had_before_it_was_split(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry
) -> None:
    """An automation from before Home Assistant split a device still finds it."""
    lamp = split_device(hass, device_registry)
    add_entity(hass, "light.kitchen_lamp", device_id=lamp.id)

    assert await async_search(hass, device_id=OLD_DEVICE_ID) == ["light.kitchen_lamp"]


async def test_domain_is_the_start_of_the_entity_id(hass: HomeAssistant) -> None:
    """Of the domain, not one that only starts the same."""
    add_entity(hass, "light.kitchen")
    add_entity(hass, "sensor.kitchen")
    add_entity(hass, "light_group.kitchen")

    assert await async_search(hass, domain="light") == ["light.kitchen"]


async def test_device_class_is_the_one_the_state_reports(hass: HomeAssistant) -> None:
    """The one changed in the entity's settings, which the state reports, counts.

    Not the one the integration gave it, which the registry also keeps.
    """
    add_entity(hass, "sensor.attic_battery", device_class="battery")
    add_entity(hass, "sensor.attic_temperature", device_class="temperature")
    add_entity(hass, "binary_sensor.attic_hatch", device_class="opening")
    er.async_get(hass).async_update_entity(
        "binary_sensor.attic_hatch", device_class="door"
    )
    hass.states.async_set("binary_sensor.attic_hatch", "off", {"device_class": "door"})

    assert await async_search(hass, device_class="battery") == ["sensor.attic_battery"]
    assert await async_search(hass, device_class="door") == [
        "binary_sensor.attic_hatch"
    ]
    assert await async_search(hass, device_class="opening") == []


async def test_integration_is_the_one_providing_the_entity(
    hass: HomeAssistant, zha: MockConfigEntry
) -> None:
    """The integration of the entity, not the one of a lookalike entity ID."""
    hue = MockConfigEntry(domain="hue")
    hue.add_to_hass(hass)
    add_entity(hass, "light.zha_bulb", entry=zha)
    add_entity(hass, "light.hue_bulb", entry=hue)

    assert await async_search(hass, integration="zha") == ["light.zha_bulb"]


async def test_all_fields_must_match_any_value_of_a_field(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    zha: MockConfigEntry,
) -> None:
    """Every field narrows the search down; more values in one field widen it."""
    attic = area_registry.async_create("Attic")
    garage = area_registry.async_create("Garage")
    kitchen = area_registry.async_create("Kitchen")
    add_entity(hass, "sensor.attic_battery", area_id=attic.id, device_class="battery")
    add_entity(hass, "sensor.garage_battery", area_id=garage.id, device_class="battery")
    add_entity(
        hass, "sensor.kitchen_battery", area_id=kitchen.id, device_class="battery"
    )
    add_entity(
        hass, "sensor.attic_temperature", area_id=attic.id, device_class="temperature"
    )
    add_entity(
        hass, "binary_sensor.attic_battery", area_id=attic.id, device_class="battery"
    )
    smoke_detector = add_device(
        device_registry, zha, "smoke_detector", area_id=attic.id
    )
    add_entity(
        hass,
        "sensor.smoke_battery",
        entry=zha,
        device_id=smoke_detector.id,
        device_class="battery",
    )

    assert await async_search(
        hass,
        area_id=[attic.id, garage.id],
        domain="sensor",
        device_class="battery",
    ) == ["sensor.attic_battery", "sensor.garage_battery", "sensor.smoke_battery"]
    assert await async_search(
        hass,
        area_id=[attic.id, garage.id],
        domain="sensor",
        device_class="battery",
        integration="zha",
    ) == ["sensor.smoke_battery"]
    assert (
        await async_search(
            hass, area_id=attic.id, device_id=smoke_detector.id, domain="binary_sensor"
        )
        == []
    )


async def test_hidden_config_and_diagnostic_entities_are_found(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """A target leaves them out, this does not: most battery sensors are diagnostic."""
    attic = area_registry.async_create("Attic")
    add_entity(
        hass,
        "sensor.smoke_battery",
        area_id=attic.id,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    add_entity(
        hass,
        "number.smoke_sensitivity",
        area_id=attic.id,
        entity_category=EntityCategory.CONFIG,
    )
    add_entity(
        hass,
        "light.attic",
        area_id=attic.id,
        hidden_by=er.RegistryEntryHider.USER,
    )

    assert await async_search(hass, area_id=attic.id) == [
        "light.attic",
        "number.smoke_sensitivity",
        "sensor.smoke_battery",
    ]


async def test_a_disabled_entity_is_not_found(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """Disabled, it has no state, so there is nothing to find."""
    attic = area_registry.async_create("Attic")
    add_entity(hass, "sensor.attic_battery", area_id=attic.id)
    add_entity(
        hass,
        "sensor.attic_humidity",
        area_id=attic.id,
        disabled_by=er.RegistryEntryDisabler.USER,
    )

    assert await async_search(hass, area_id=attic.id) == ["sensor.attic_battery"]


async def test_an_entity_without_a_registry_entry(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Found by its domain and device class, never by an area, label or integration."""
    night = label_registry.async_create("Night")
    attic = area_registry.async_create("Attic", labels={night.label_id})
    hass.states.async_set("sensor.yaml_battery", "12", {"device_class": "battery"})

    assert await async_search(hass, domain="sensor", device_class="battery") == [
        "sensor.yaml_battery"
    ]
    assert await async_search(hass, area_id=attic.id) == []
    assert await async_search(hass, label_id=night.label_id) == []
    assert await async_search(hass, domain="sensor", integration="template") == []


async def test_unknown_ids_find_nothing(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """A removed area or a typo finds nothing, without failing the automation."""
    attic = area_registry.async_create("Attic")
    add_entity(hass, "sensor.attic_battery", area_id=attic.id)

    assert await async_search(hass, area_id="nope") == []
    assert await async_search(hass, floor_id="nope") == []
    assert await async_search(hass, label_id="nope") == []
    assert await async_search(hass, device_id="nope") == []
    assert await async_search(hass, integration="nope") == []
    assert await async_search(hass, domain="nope") == []
    assert await async_search(hass, area_id=[attic.id, "nope"]) == [
        "sensor.attic_battery"
    ]


async def test_an_empty_field_is_a_field_left_out(hass: HomeAssistant) -> None:
    """The way a blueprint passes an input nobody filled in."""
    add_entity(hass, "sensor.attic_battery")

    assert await async_search(hass, area_id=[], domain="sensor") == [
        "sensor.attic_battery"
    ]


@pytest.mark.parametrize(
    "data", [{}, {"area_id": [], "label_id": []}], ids=["nothing", "only empty"]
)
async def test_searching_by_nothing_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Every entity is not a search, and too easily a mistake."""
    add_entity(hass, "sensor.attic_battery")

    with pytest.raises(ServiceValidationError, match="Search by at least one thing"):
        await async_search(hass, **data)


async def test_the_entity_ids_come_sorted(hass: HomeAssistant) -> None:
    """Plain entity IDs, sorted, so they go straight into a target."""
    for entity_id in ("sensor.b", "light.z", "sensor.a", "light.a"):
        add_entity(hass, entity_id)

    response = await hass.services.async_call(
        "homeassistant",
        "search_entities",
        {"domain": ["sensor", "light"]},
        blocking=True,
        return_response=True,
    )

    assert response == {"entities": ["light.a", "light.z", "sensor.a", "sensor.b"]}


async def test_allowed_for_a_non_admin(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    hass_admin_user: MockUser,
    hass_read_only_user: MockUser,
) -> None:
    """Templates show every user the same, so this does not need an admin."""
    attic = area_registry.async_create("Attic")
    add_entity(hass, "sensor.attic_battery", area_id=attic.id)

    for user in (hass_admin_user, hass_read_only_user):
        assert await async_search(hass, user, area_id=attic.id) == [
            "sensor.attic_battery"
        ]


async def test_reaches_what_a_target_reaches(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments,too-many-locals
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    device_registry: dr.DeviceRegistry,
    label_registry: lr.LabelRegistry,
    zha: MockConfigEntry,
) -> None:
    """Area, floor, label and device each find what Home Assistant's target finds.

    Asked of Home Assistant itself, with the config and diagnostic entities
    in, so this notices when Home Assistant changes how a target reaches
    them. Only the hidden entities, which a target always leaves out, are
    not in this house.
    """
    night = label_registry.async_create("Night")
    upstairs = floor_registry.async_create("Upstairs")
    attic = area_registry.async_create(
        "Attic", floor_id=upstairs.floor_id, labels={night.label_id}
    )
    bedroom = area_registry.async_create("Bedroom", floor_id=upstairs.floor_id)
    porch = area_registry.async_create("Porch")
    hub = add_device(device_registry, zha, "hub", area_id=attic.id)
    lamp = add_device(device_registry, zha, "lamp", labels={night.label_id})
    zone = device_registry.async_get_or_create_child(
        config_entry_id=zha.entry_id,
        identifiers={("zha", "zone")},
        parent_device_id=hub.id,
    )
    add_entity(hass, "sensor.hub_battery", entry=zha, device_id=hub.id)
    add_entity(
        hass,
        "sensor.hub_signal",
        entry=zha,
        device_id=hub.id,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    add_entity(
        hass, "sensor.hub_outside", entry=zha, device_id=hub.id, area_id=porch.id
    )
    add_entity(hass, "climate.zone", entry=zha, device_id=zone.id)
    add_entity(
        hass, "light.reading_light", entry=zha, device_id=lamp.id, area_id=bedroom.id
    )
    add_entity(hass, "light.bedroom", area_id=bedroom.id, labels={night.label_id})
    add_entity(hass, "light.porch", area_id=porch.id)

    for field, value in (
        ("area_id", attic.id),
        ("area_id", bedroom.id),
        ("area_id", porch.id),
        ("floor_id", upstairs.floor_id),
        ("label_id", night.label_id),
        ("device_id", hub.id),
        ("device_id", lamp.id),
    ):
        targeted = async_extract_referenced_entity_ids(
            hass,
            TargetSelection({field: value}),
            expand_group=False,
            primary_entities_only=False,
        ).indirectly_referenced

        assert await async_search(hass, **{field: value}) == sorted(targeted), field

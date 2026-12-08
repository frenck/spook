"""Sample homes for the tests of Spook's search of the home.

The medium home is a fixture: a house of 15 areas on three floors, with the
Dutch and German names a house in the Netherlands near the border has. The
large one is made up here, the same every time: 3,000 entities, for timing.

Both load into a real Home Assistant, through its registries and states, so
the search reads them the way it reads a real home.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import random
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import ATTR_DEVICE_CLASS, ATTR_FRIENDLY_NAME
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

MEDIUM_HOME = Path(__file__).parents[1] / "fixtures" / "home_search_medium.json"

type Home = dict[str, list[dict[str, Any]]]


def medium_home() -> Home:
    """Return the medium home, as the fixture has it."""
    return json.loads(MEDIUM_HOME.read_text(encoding="utf-8"))


async def async_load_home(hass: HomeAssistant, home: Home) -> None:
    """Put a sample home in Home Assistant's registries and states.

    The IDs of the floors, areas and labels in the fixture only tie it
    together. Home Assistant makes its own of their names.
    """
    ids = _load_places(hass, home)
    entries: dict[str, MockConfigEntry] = {}

    def config_entry(integration: str) -> MockConfigEntry:
        if (entry := entries.get(integration)) is None:
            entry = entries[integration] = MockConfigEntry(domain=integration)
            entry.add_to_hass(hass)
        return entry

    device_registry = dr.async_get(hass)
    for device in home["devices"]:
        created = device_registry.async_get_or_create(
            config_entry_id=config_entry(device["integration"]).entry_id,
            identifiers={(device["integration"], device["id"])},
            name=device["name"],
            manufacturer=device["manufacturer"],
            model=device["model"],
        )
        device_registry.async_update_device(
            created.id,
            area_id=ids.areas[device["area"]] if device.get("area") else None,
            labels={ids.labels[label] for label in device.get("labels", ())},
            name_by_user=device.get("name_by_user"),
            disabled_by=(
                dr.DeviceEntryDisabler.USER if device.get("disabled") else None
            ),
        )
        ids.devices[device["id"]] = created.id

    for entity in home["entities"]:
        _load_entity(hass, entity, ids, config_entry)


def _load_places(hass: HomeAssistant, home: Home) -> _Ids:
    """Put the labels, floors and areas of a sample home in their registries."""
    label_registry = lr.async_get(hass)
    labels = {
        label["id"]: label_registry.async_create(
            label["name"], description=label.get("description")
        ).label_id
        for label in home["labels"]
    }
    floor_registry = fr.async_get(hass)
    floors = {
        floor["id"]: floor_registry.async_create(
            floor["name"], aliases=set(floor["aliases"]), level=floor["level"]
        ).floor_id
        for floor in home["floors"]
    }
    area_registry = ar.async_get(hass)
    areas = {
        area["id"]: area_registry.async_create(
            area["name"],
            aliases=set(area["aliases"]),
            floor_id=floors[area["floor"]],
            labels={labels[label] for label in area["labels"]},
        ).id
        for area in home["areas"]
    }
    return _Ids(areas=areas, labels=labels, devices={})


@dataclass(frozen=True, slots=True, kw_only=True)
class _Ids:
    """The IDs Home Assistant gave what the fixture names by its own IDs."""

    areas: dict[str, str]
    labels: dict[str, str]
    devices: dict[str, str]


def _load_entity(
    hass: HomeAssistant,
    entity: dict[str, Any],
    ids: _Ids,
    config_entry: Callable[[str], MockConfigEntry],
) -> None:
    """Put one entity of a sample home in the registry, and set its state."""
    domain, _, object_id = entity["entity_id"].partition(".")
    attributes: dict[str, Any] = {ATTR_FRIENDLY_NAME: entity["name"]}
    if device_class := entity.get("device_class"):
        attributes[ATTR_DEVICE_CLASS] = device_class
    if unit := entity.get("unit"):
        attributes["unit_of_measurement"] = unit

    if entity.get("registry", True):
        entity_registry = er.async_get(hass)
        device_id = ids.devices.get(entity.get("device", ""))
        entry = entity_registry.async_get_or_create(
            domain,
            entity["platform"],
            entity["entity_id"],
            suggested_object_id=object_id,
            config_entry=config_entry(entity["platform"]) if device_id else None,
            device_id=device_id,
            original_name=entity["name"],
            original_device_class=device_class,
            unit_of_measurement=unit,
        )
        assert entry.entity_id == entity["entity_id"]
        entity_registry.async_update_entity(
            entry.entity_id,
            area_id=ids.areas[entity["area"]] if entity.get("area") else None,
            labels={ids.labels[label] for label in entity.get("labels", ())},
            aliases=list(entity.get("aliases", ())),
            hidden_by=er.RegistryEntryHider.USER if entity.get("hidden") else None,
            disabled_by=(
                er.RegistryEntryDisabler.USER if entity.get("disabled") else None
            ),
        )

    if not entity.get("disabled"):
        hass.states.async_set(entity["entity_id"], entity["state"], attributes)


# What the large home is made of: floors, the rooms on each, and the
# devices a room gets a few of.
_LARGE_FLOORS = (
    "Basement",
    "Ground Floor",
    "First Floor",
    "Second Floor",
    "Third Floor",
    "Attic",
)
_LARGE_ROOMS = (
    "Kitchen",
    "Living Room",
    "Bedroom",
    "Bathroom",
    "Office",
    "Hallway",
    "Storage",
    "Laundry",
    "Studio",
    "Library",
)
_LARGE_LABELS = ("Energy", "Security", "Critical", "Outdoor", "Night", "Kids")
_LARGE_INTEGRATIONS = ("hue", "zha", "shelly", "tplink", "esphome", "zwave_js")


def _large_device(
    random_: random.Random, room: str, area: str, number: int
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return a made-up device in a room of the large home, and its entities."""
    kind = random_.choice(("light", "motion", "plug", "climate", "cover", "contact"))
    integration = random_.choice(_LARGE_INTEGRATIONS)
    name = f"{room} {kind.title()} {number}"
    slug = f"{area}_{kind}_{number}"
    device = {
        "id": slug,
        "name": name,
        "integration": integration,
        "manufacturer": integration.title(),
        "model": f"Model {random_.randint(1, 40)}",
        "area": area,
    }
    labels = [label.lower() for label in random_.sample(_LARGE_LABELS, k=1)]
    base = {"platform": integration, "device": slug}

    def sensor(suffix: str, device_class: str, unit: str) -> dict[str, Any]:
        return {
            "entity_id": f"sensor.{slug}_{suffix}",
            "name": f"{name} {suffix.title()}",
            "state": str(random_.randint(1, 99)),
            "device_class": device_class,
            "unit": unit,
            **base,
        }

    entities: list[dict[str, Any]] = {
        "light": [{"entity_id": f"light.{slug}", "name": name, "state": "on", **base}],
        "motion": [
            {
                "entity_id": f"binary_sensor.{slug}",
                "name": name,
                "state": "off",
                "device_class": "motion",
                **base,
            },
            sensor("temperature", "temperature", "°C"),
            sensor("illuminance", "illuminance", "lx"),
        ],
        "plug": [
            {
                "entity_id": f"switch.{slug}",
                "name": name,
                "state": "on",
                "device_class": "outlet",
                "labels": labels,
                **base,
            },
            sensor("power", "power", "W"),
            sensor("energy", "energy", "kWh"),
        ],
        "climate": [
            {"entity_id": f"climate.{slug}", "name": name, "state": "heat", **base},
            sensor("temperature", "temperature", "°C"),
            sensor("humidity", "humidity", "%"),
        ],
        "cover": [
            {
                "entity_id": f"cover.{slug}",
                "name": name,
                "state": "open",
                "device_class": "blind",
                **base,
            }
        ],
        "contact": [
            {
                "entity_id": f"binary_sensor.{slug}",
                "name": name,
                "state": "off",
                "device_class": random_.choice(("door", "window")),
                **base,
            },
            sensor("battery", "battery", "%"),
        ],
    }[kind]
    return device, entities


def large_home(entities_wanted: int = 3000) -> Home:
    """Return the large home: the same 3,000 or so entities every time."""
    random_ = random.Random(2026)  # noqa: S311
    home: Home = {
        "floors": [],
        "areas": [],
        "labels": [
            {"id": label.lower(), "name": label, "description": None}
            for label in _LARGE_LABELS
        ],
        "devices": [],
        "entities": [],
    }
    for level, floor in enumerate(_LARGE_FLOORS):
        floor_id = floor.lower().replace(" ", "_")
        home["floors"].append(
            {"id": floor_id, "name": floor, "aliases": [], "level": level}
        )
        for room in _LARGE_ROOMS:
            area_name = f"{floor} {room}"
            home["areas"].append(
                {
                    "id": area_name.lower().replace(" ", "_"),
                    "name": area_name,
                    "aliases": [],
                    "floor": floor_id,
                    "labels": [],
                }
            )

    number = 0
    while len(home["entities"]) < entities_wanted:
        area = home["areas"][number % len(home["areas"])]
        room = area["name"]
        device, entities = _large_device(random_, room, area["id"], number)
        home["devices"].append(device)
        home["entities"].extend(entities)
        number += 1

    for index in range(150):
        home["entities"].append(
            {
                "entity_id": f"automation.routine_{index}",
                "name": f"Routine {index} {random_.choice(_LARGE_ROOMS)}",
                "state": "on",
                "platform": "automation",
            }
        )
    return home

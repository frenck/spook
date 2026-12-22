"""Spook - Your homie. Whether an entity belongs to the building, or to a machine in it.

A door sensor says "door", whatever the door is in. The door of a
dishwasher opens itself after every run, the door of a car opens on every
trip, and the door of an oven or a fridge is no way into the house. An idea
about the doors and windows of the house wants the ones of the building.

Home Assistant does not say what a device is. What it does say: the
integration that made it, its name, model and maker, and the other
entities on it. A device of an integration for appliances or cars is one;
a device called the dishwasher is one; a device with a device tracker on
it moves around, so it is no part of a building.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Final

from homeassistant.components.device_tracker import (
    DOMAIN as TRACKER_DOMAIN,
    DeviceTrackerEntityStateAttribute,
    SourceType,
)
from homeassistant.helpers import device_registry as dr, entity_registry as er

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Integrations whose devices are household appliances: an oven, a washing
# machine, a fridge. SmartThings is not one: it makes door sensors too.
_APPLIANCE_INTEGRATIONS: Final = frozenset(
    {"electrolux", "home_connect", "lg_thinq", "miele", "whirlpool"}
)

# Integrations whose devices are cars.
_VEHICLE_INTEGRATIONS: Final = frozenset(
    {
        "bmw_connected_drive",
        "dacia",
        "mazda",
        "nissan_leaf",
        "renault",
        "skoda",
        "subaru",
        "tesla_fleet",
        "teslemetry",
        "tessie",
        "volvo",
    }
)

# What the name, model or maker of a device calls an appliance or a car, in
# whole words. In English, Dutch and German, like the rest of the ideas.
_WORDS: Final = (
    "dishwasher",
    "vaatwasser",
    "vaatwasmachine",
    "geschirrspüler",
    "spülmaschine",
    "oven",
    "ofen",
    "backofen",
    "microwave",
    "magnetron",
    "mikrowelle",
    "washer",
    "washing machine",
    "wasmachine",
    "waschmaschine",
    "dryer",
    "droger",
    "wasdroger",
    "trockner",
    "fridge",
    "refrigerator",
    "koelkast",
    "kühlschrank",
    "freezer",
    "vriezer",
    "diepvries",
    "gefrierschrank",
    "car",
    "auto",
    "vehicle",
)


def _named_as_one(text: str) -> bool:
    """Return whether a text calls something an appliance or a car, in whole words."""
    text = text.casefold().replace("_", " ")
    return any(re.search(rf"\b{re.escape(word)}\b", text) for word in _WORDS)


def is_not_of_the_building(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an entity sits on an appliance or a vehicle.

    An entity without a device is judged by its own name and ID only: there
    is nothing else to tell it by.
    """
    entity_registry = er.async_get(hass)
    entry = entity_registry.async_get(entity_id)
    state = hass.states.get(entity_id)
    own = " ".join(
        part for part in (entity_id, state.name if state else None) if part is not None
    )
    if _named_as_one(own):
        return True

    if entry is None or entry.device_id is None:
        return False
    if (device := dr.async_get(hass).async_get(entry.device_id)) is None:
        return False

    # A composite device from before the split of Core 2026.8 still spans
    # entries; any other device belongs to one.
    config_entry_ids = (
        device.config_entries
        if device.is_composite_device
        else {device.config_entry_id}
    )
    integrations = {
        config_entry.domain
        for config_entry_id in config_entry_ids
        if (config_entry := hass.config_entries.async_get_entry(config_entry_id))
    }
    if integrations & (_APPLIANCE_INTEGRATIONS | _VEHICLE_INTEGRATIONS):
        return True

    # A child device, like the freezer of a fridge, has no model or maker
    # of its own: those are its parent's.
    product = (
        dr.async_get(hass).async_get(
            device.parent_device_id, include_child_devices=False
        )
        if isinstance(device, dr.ChildDeviceEntry)
        else device
    )
    described = " ".join(
        part
        for part in (
            device.name_by_user,
            device.name,
            product.model if product else None,
            product.manufacturer if product else None,
        )
        if part
    )
    if _named_as_one(described):
        return True

    return _followed_by_gps(hass, entity_registry, device.id)


def _followed_by_gps(
    hass: HomeAssistant, entity_registry: er.EntityRegistry, device_id: str
) -> bool:
    """Return whether a device has a tracker that follows it by GPS.

    Something followed by GPS moves around: a car, or a phone. Neither is
    a part of the building. A router tracks a door sensor on the wifi as
    well, and that one stays where it is.
    """
    for other in er.async_entries_for_device(entity_registry, device_id):
        if other.domain != TRACKER_DOMAIN or other.disabled_by is not None:
            continue
        tracker = hass.states.get(other.entity_id)
        if (
            tracker is not None
            and tracker.attributes.get(DeviceTrackerEntityStateAttribute.SOURCE_TYPE)
            == SourceType.GPS
        ):
            return True
    return False

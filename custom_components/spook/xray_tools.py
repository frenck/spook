"""Spook - Your homie. What X-ray's tools share.

A tool answer is read by a model, not drawn. So a device is its ID, its
name, its integration and its area by name, and nothing else: a model that
wants more asks for that one device.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.core import callback

from .thing_tools import NothingFoundError, ThingNotFoundError, async_find_thing

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .xray import Model

THING_DESCRIPTION = (
    "The device: its device ID, its name, or the ID of one of its entities."
)


@dataclass(frozen=True, slots=True)
class Found:
    """A device X-ray knows, found by what a model asked with."""

    device_id: str
    #: What was asked for, the way the answer says it.
    thing: JsonObjectType


def device_row(model: Model, device_id: str) -> JsonObjectType:
    """Return a device the short way."""
    device = model.devices[device_id]
    area = model.areas.get(device.area_id) if device.area_id else None
    return {
        "id": device.id,
        "name": device.name,
        "integration_name": device.integration_name,
        "area": area.name if area is not None else None,
    }


@callback
def async_find_device(hass: HomeAssistant, model: Model, reference: str) -> Found | str:
    """Return the device a reference points at, or why there is none.

    A device by its ID or its name first, then an entity by its ID, which
    stands for its device. An entity without a device hangs together with
    nothing.
    """
    reference = reference.strip()
    try:
        found = async_find_thing(hass, reference, "device")
    except NothingFoundError:
        try:
            found = async_find_thing(hass, reference, "entity")
        except ThingNotFoundError:
            return (
                f"There is no device or entity {reference!r}. Use spook__search "
                "to find one by name."
            )
    except ThingNotFoundError as err:
        return str(err)

    if found.kind == "device":
        if found.id not in model.devices:
            return f"X-ray does not know the device {reference!r} yet. Ask again."
        return Found(found.id, device_row(model, found.id))

    entity = model.entities.get(found.id)
    if entity is None or entity.device_id is None:
        return (
            f"The entity {found.id} has no device, so it hangs together with "
            "no other device."
        )
    return Found(
        entity.device_id,
        {"entity_id": entity.entity_id, "device": device_row(model, entity.device_id)},
    )

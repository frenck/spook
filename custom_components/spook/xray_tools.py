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
    from .xray_links.link import Link, Signal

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


#: How a tool says a node Home Assistant has no device for, for a model.
NODE_DESCRIPTION = (
    "An end of a link with only `node` and `protocol` is a node of that "
    "network Home Assistant has no device for, by its address in the network."
)

#: What a model needs to know about how a network knows a route.
KNOWN_DESCRIPTION = (
    "`known_from` says how the network knows: `route_table` from the "
    "device's own routing table, `child` from the parent that names it as "
    "its child, `hearing` worked out from who hears whom. A route worked "
    "out from hearing is the likely one: say 'probably', like 'probably "
    "straight to the coordinator'."
)

#: What a model needs to know about how old a link is.
MEASURED_DESCRIPTION = (
    "`heard_by` says which end measured the strength: `to` heard `from`, "
    "the way a message goes. `from` means only the other way round was "
    "measured: a hint for this way, not a measurement of it. "
    "`measured` says when: `at`, and whether that is `exact`. When not "
    "exact, it was measured at that moment or before: say 'at least' that "
    "old. `at` null means nobody knows when. A link that rests on more "
    "than one reading, like a route from one table and its strength from "
    "another, is as old as the oldest of them. Always tell the age with the "
    "strength: Zigbee networks read their tables every few hours, and a "
    "device that sleeps is as old as its last word."
)


def _end_row(
    model: Model, device_id: str | None, node: str, protocol: str
) -> JsonObjectType:
    """Return one end of a link: its device, or the node when there is none."""
    if device_id is not None and device_id in model.devices:
        return device_row(model, device_id)
    return {"node": node, "protocol": protocol}


def link_row(model: Model, link: Link) -> JsonObjectType:
    """Return a real link the short way, with its two ends named."""
    return {
        "from": _end_row(model, link.from_device, link.from_node, link.protocol),
        "to": _end_row(model, link.to_device, link.to_node, link.protocol),
        "protocol": link.protocol,
        "uses": link.uses,
        "known_from": link.known_from,
        "heard_by": link.heard_by,
        "strength": link.strength,
        "value": link.value,
        "unit": link.unit,
        "measured": link.measured.as_dict(),
        "to_home": link.to_home,
        "sleeps": link.sleeps,
    }


def signal_row(model: Model, signal: Signal) -> JsonObjectType:
    """Return how well a device's last message arrived, the short way."""
    return {
        "device": _end_row(model, signal.device, signal.node, signal.protocol),
        "protocol": signal.protocol,
        "strength": signal.strength,
        "value": signal.value,
        "unit": signal.unit,
        "rssi": signal.rssi,
        "measured": signal.measured.as_dict(),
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

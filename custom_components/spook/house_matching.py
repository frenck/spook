"""Spook - Your homie. Finding what in this house fits a need.

What the energy dashboard could still take, and what an idea for this house
needs, are the same question: which entities of a domain are there right
now, of these device classes, in these units, and what does the user know
them by. One reader for both, so the two never disagree about the house.

Only what Home Assistant says about an entity counts: its domain, device
class, unit, name, device and area. Nothing says a plug sits on a washing
machine. Whoever asks for more than that is guessing, and says so.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_UNAVAILABLE,
)
from homeassistant.core import split_entity_id
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.util.json import JsonObjectType


@dataclass(frozen=True, slots=True)
class Wanted:
    """What an entity has to be: its domain, and maybe its kind and unit.

    An empty set of device classes or units takes any, none included.
    """

    domain: str
    device_classes: frozenset[str] = frozenset()
    units: frozenset[str] = frozenset()

    def matches(self, state: State) -> bool:
        """Return whether the entity is what is wanted."""
        if split_entity_id(state.entity_id)[0] != self.domain:
            return False

        if self.device_classes and (
            state.attributes.get(ATTR_DEVICE_CLASS) not in self.device_classes
        ):
            return False

        return not self.units or (
            state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) in self.units
        )


def available_states(hass: HomeAssistant, domain: str) -> list[State]:
    """Return the entities of a domain that are there right now.

    One that is unavailable says nothing about what it is: its device class
    and unit can be gone with it.
    """
    return [
        state
        for state in hass.states.async_all(domain)
        if state.state != STATE_UNAVAILABLE
    ]


def wanted_states(
    hass: HomeAssistant, wanted: Wanted, *, also_unavailable: bool = False
) -> list[State]:
    """Return the entities that are there right now, and are what is wanted.

    With `also_unavailable`, also those that are not there right now, but
    still say what they are. A draft that names its entities wants those
    too: a sensor that is down while the draft is made comes back.
    """
    states = (
        hass.states.async_all(wanted.domain)
        if also_unavailable
        else available_states(hass, wanted.domain)
    )
    return [state for state in states if wanted.matches(state)]


def area_id_of(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the area of an entity: its own, or else that of its device."""
    entity_entry = er.async_get(hass).async_get(entity_id)
    if entity_entry is None:
        return None
    if entity_entry.area_id:
        return entity_entry.area_id
    if entity_entry.device_id is None:
        return None

    device = dr.async_get(hass).async_get(entity_entry.device_id)
    return device.area_id if device else None


def device_name_of(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the name the user knows the device of an entity by."""
    entity_entry = er.async_get(hass).async_get(entity_id)
    if entity_entry is None or entity_entry.device_id is None:
        return None

    device = dr.async_get(hass).async_get(entity_entry.device_id)
    return (device.name_by_user or device.name) if device else None


def plain_name(state: State) -> str:
    """Return the name of an entity without a trailing "power".

    A power sensor is named after what it measures: 'Washing machine power'
    is about the washing machine.
    """
    name = state.name.strip()
    if name.casefold().endswith(" power"):
        name = name[: -len(" power")].rstrip()
    return name


def describe(hass: HomeAssistant, state: State) -> JsonObjectType:
    """Return what the user knows the entity by: its name, device and area."""
    area_id = area_id_of(hass, state.entity_id)
    area = ar.async_get(hass).async_get_area(area_id) if area_id else None

    return {
        "entity_id": state.entity_id,
        "name": state.name,
        "device": device_name_of(hass, state.entity_id),
        "area": area.name if area else None,
    }

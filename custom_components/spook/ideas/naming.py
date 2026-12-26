"""Spook - Your homie. What a house calls its entities, read for an idea.

Home Assistant knows a sensor measures power. It does not know the plug it
sits on powers a washing machine: only the name the person gave it, or its
device, or the name it has on the energy dashboard, says so. An idea that
needs a washing machine lists the words it goes by, and an entity named
with one of them counts as one.

The other way around too: a moisture sensor in the garden tells rain, not
a leak. Its name, device, area or floor say so, in whole words.
"""

from __future__ import annotations

from collections import defaultdict
import re
from typing import TYPE_CHECKING

from homeassistant.components.energy.data import async_get_manager
from homeassistant.const import ATTR_ICON
from homeassistant.helpers import area_registry as ar, floor_registry as fr

from ..energy_dashboard.core_format import preferences_of
from ..energy_dashboard.tools import ENERGY_DOMAIN
from ..house.matching import area_id_of, device_name_of

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant, State


def has_a_word(text: str, words: Iterable[str]) -> bool:
    """Return whether a text holds one of the words, as a whole word."""
    text = text.casefold().replace("_", " ")
    return any(re.search(rf"\b{re.escape(word.casefold())}\b", text) for word in words)


def named_as(
    hass: HomeAssistant,
    state: State,
    words: Iterable[str],
    also_called: Mapping[str, list[str]],
) -> bool:
    """Return whether what the person calls an entity says it is one of the words.

    Its name, its device, its entity ID, its icon, and the name it has on
    the energy dashboard: that is all there is. Not its area: a lamp in the
    laundry room is no washing machine.
    """
    said = " ".join(
        part
        for part in (
            state.name,
            device_name_of(hass, state.entity_id),
            state.entity_id,
            str(state.attributes.get(ATTR_ICON, "")).replace("-", " "),
            *also_called.get(state.entity_id, []),
        )
        if part
    )
    return has_a_word(said, words)


def named_as_not(hass: HomeAssistant, state: State, words: Iterable[str]) -> bool:
    """Return whether what an entity is called, or where it is, says it is not it.

    Its name, device, entity ID, area and floor. Unlike `named_as`, the area
    counts: a sensor in the garden is outdoors, whatever it is called.
    """
    parts = [state.name, device_name_of(hass, state.entity_id), state.entity_id]
    if (area_id := area_id_of(hass, state.entity_id)) and (
        area := ar.async_get(hass).async_get_area(area_id)
    ):
        parts.append(area.name)
        if area.floor_id and (
            floor := fr.async_get(hass).async_get_floor(area.floor_id)
        ):
            parts.append(floor.name)

    return has_a_word(" ".join(part for part in parts if part), words)


async def async_energy_names(hass: HomeAssistant) -> dict[str, list[str]]:
    """Return what the energy dashboard calls the entities of each device on it.

    A device on the energy dashboard can have a name of its own, like
    "Washing machine", for a plug that is called anything. It names the
    meters it counts, and nothing else: another entity on the same device
    can be another channel, with another appliance on it.
    """
    if ENERGY_DOMAIN not in hass.config.components:
        return {}

    preferences = preferences_of(await async_get_manager(hass))
    names: dict[str, list[str]] = defaultdict(list)
    for device in preferences.get("device_consumption") or []:
        if not (name := device.get("name")):
            continue
        for key, entity_id in device.items():
            if not key.startswith("stat_") or not isinstance(entity_id, str):
                continue
            names[entity_id].append(name)

    return dict(names)

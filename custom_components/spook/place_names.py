"""Spook - Your homie. Areas, floors and labels, by what a model calls them.

A model names a place the way the person it talks to does: "Kitchen",
"kitchen", or an alias like "Keuken". The tools that filter by a place
take any of those, and the ID too.

An ID goes first. Home Assistant lets a name or an alias be the ID of
another place, and the place with that ID is the one a filter means.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _matches(value: str, *names: str) -> bool:
    """Return whether a filter value is one of the names, case aside."""
    folded = value.strip().casefold()
    return any(folded == name.casefold() for name in names)


@callback
def async_find_area_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the area a filter names: by ID, name or alias."""
    areas = list(ar.async_get(hass).async_list_areas())
    for area in areas:
        if _matches(value, area.id):
            return area.id

    for area in areas:
        if _matches(value, area.name, *area.aliases):
            return area.id
    return None


@callback
def async_find_floor_id(hass: HomeAssistant, value: str) -> str | None:
    """Return the ID of the floor a filter names: by ID, name or alias."""
    floors = list(fr.async_get(hass).async_list_floors())
    for floor in floors:
        if _matches(value, floor.floor_id):
            return floor.floor_id

    for floor in floors:
        if _matches(value, floor.name, *floor.aliases):
            return floor.floor_id
    return None


@callback
def async_find_label(hass: HomeAssistant, value: str) -> lr.LabelEntry | None:
    """Return the label a filter names: by ID or name. Labels have no aliases."""
    labels = list(lr.async_get(hass).async_list_labels())
    for label in labels:
        if _matches(value, label.label_id):
            return label

    for label in labels:
        if _matches(value, label.name):
            return label
    return None
